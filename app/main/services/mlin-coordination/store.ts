/**
 * Mlin 协调层私有版本化 SQLite 存储（Schema v2，兼容 v1 自动升级）。
 *
 * - 默认路径遵循 `MOMENTUM_HOME` 覆盖（`path.join(emHome(), "mlin-coordination.sqlite")`）。
 * - 保存授权代次、分层只读授权规则、脱敏审批状态、撤销记录与最小审计日志。
 * - 严禁落盘正文、命令、凭据、路径或原始异常；任何审计写入失败均按 fail-closed 拒绝敏感操作。
 * - 在进程内维护撤销水位与集合，确保撤销立即生效。
 */

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { emHome } from "../../utils/paths";
import {
  mlinApprovalDecisionSchema,
  mlinApprovalRequestSchema,
  mlinAuditActionSchema,
  mlinAuditEntrySchema,
  mlinAuditOutcomeSchema,
  mlinAuditReasonCodeSchema,
  mlinCoordinationToolSchema,
  mlinCreateGrantInputSchema,
  mlinPrincipalKindSchema,
  mlinReadCapabilitySchema,
  mlinReadGrantSchema,
  mlinTargetRefSchema,
  mlinScopeKindSchema,
  type MlinApprovalDecision,
  type MlinApprovalRequest,
  type MlinApprovalStatus,
  type MlinAuditAction,
  type MlinAuditEntry,
  type MlinAuditOutcome,
  type MlinAuditReasonCode,
  type MlinCoordinationSnapshot,
  type MlinCoordinationSummary,
  type MlinCoordinationToolName,
  type MlinCreateGrantInput,
  type MlinPrincipal,
  type MlinPrincipalKind,
  type MlinReadCapability,
  type MlinReadGrant,
  type MlinRevocationRecord,
  type MlinScopeKind,
} from "../../../shared/mlin-coordination";

const SCHEMA_VERSION = 2;
const MAX_AUDIT_LIMIT = 200;
const MAX_LIST_LIMIT = 100;

export const MLIN_COORDINATION_DB_FILENAME = "mlin-coordination.sqlite";

export function defaultMlinCoordinationDbPath(): string {
  return join(emHome(), MLIN_COORDINATION_DB_FILENAME);
}

export interface MlinCoordinationStoreOptions {
  /** 测试或隔离环境可显式传入文件或 `:memory:`。 */
  dbFile?: string;
  /** 时钟注入（便于测试过期与代次行为）。 */
  now?: () => number;
  /** 仅用于测试验证「审计不可写时拒绝敏感操作」的故障注入钩子。 */
  canWriteAudit?: () => boolean;
}

export interface CreateApprovalInput {
  id?: string;
  tool: MlinCoordinationToolName;
  scopeKind: MlinScopeKind;
  targetRef: string;
  requestedBy: MlinPrincipalKind;
  ttlMs?: number;
}

export interface RecordAuditInput {
  action: MlinAuditAction;
  outcome: MlinAuditOutcome;
  principalKind: MlinPrincipalKind;
  tool?: MlinCoordinationToolName;
  targetRef?: string;
  reasonCode: MlinAuditReasonCode;
}

const AUDIT_FIELDS = new Set(["action", "outcome", "principalKind", "reasonCode", "tool", "targetRef"]);

function assertSafeRef(value: string, label: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.:-]{1,64}$/.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function assertSafeProjectRef(value: string): string {
  if (value === "*") return value;
  if (!value.startsWith("prj_")) throw new Error("Invalid projectRef");
  return mlinTargetRefSchema.parse(value);
}

/** 运行时兜底防御：防止调用方绕过类型将敏感字段塞进最小审计记录。 */
function validateStrictAuditInput(input: RecordAuditInput): RecordAuditInput {
  const raw = input as unknown as Record<string, unknown>;
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== "string" || !AUDIT_FIELDS.has(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(raw, key)!, "value")) {
      throw new Error("Audit payload rejected forbidden field");
    }
  }
  return {
    action: mlinAuditActionSchema.parse(raw.action),
    outcome: mlinAuditOutcomeSchema.parse(raw.outcome),
    principalKind: mlinPrincipalKindSchema.parse(raw.principalKind),
    reasonCode: mlinAuditReasonCodeSchema.parse(raw.reasonCode),
    ...(raw.tool !== undefined ? { tool: mlinCoordinationToolSchema.parse(raw.tool) } : {}),
    ...(raw.targetRef !== undefined ? { targetRef: mlinTargetRefSchema.parse(raw.targetRef) } : {}),
  };
}

export class MlinAuditUnavailableError extends Error {
  constructor() {
    super("Audit log unavailable");
    this.name = "MlinAuditUnavailableError";
  }
}

export interface FindGrantParams {
  principal: MlinPrincipal;
  capability: MlinReadCapability;
  projectRef?: string;
  sessionRef?: string;
}

export type FindGrantResult =
  | { found: true; grant: MlinReadGrant }
  | { found: false; reason: "none" | "expired" | "revoked" };

export class MlinCoordinationStore {
  private readonly dbFile: string;
  private readonly now: () => number;
  private readonly canWriteAudit?: () => boolean;
  private db?: DatabaseSync;
  private closed = false;

  // 进程内撤销快照：撤销发生时同步更新，避免并发读取或重启窗口漏拦。
  private generation = 1;
  private revokedApprovals = new Set<string>();
  private revokedGrants = new Set<string>();
  private revokedTools = new Map<MlinCoordinationToolName, number>();
  private globalRevokedGeneration = 0;
  // 撤销先封锁，持久化失败也不能让在途请求复活。仅一次成功的全部撤销解除全局封锁。
  private blockAll = false;
  private readonly blockedGrantIds = new Set<string>();
  private readonly blockedApprovals = new Set<string>();
  private readonly blockedTools = new Set<MlinCoordinationToolName>();

  constructor(options: MlinCoordinationStoreOptions = {}) {
    this.dbFile = options.dbFile ?? defaultMlinCoordinationDbPath();
    this.now = options.now ?? Date.now;
    this.canWriteAudit = options.canWriteAudit;
  }

  private open(): DatabaseSync {
    if (this.closed) throw new Error("Coordination store is closed");
    if (this.db) return this.db;
    if (this.dbFile !== ":memory:") mkdirSync(dirname(this.dbFile), { recursive: true });
    const db = new DatabaseSync(this.dbFile);
    try {
      db.exec(`
        PRAGMA busy_timeout=1500;
        PRAGMA foreign_keys=ON;
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS mlin_coord_meta (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS mlin_coord_approvals (
          id TEXT PRIMARY KEY NOT NULL,
          revision INTEGER NOT NULL CHECK(revision >= 1),
          tool TEXT NOT NULL,
          scope_kind TEXT NOT NULL,
          target_ref TEXT NOT NULL,
          requested_by TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('pending','approved','denied','revoked','expired')),
          generation INTEGER NOT NULL CHECK(generation >= 1),
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          decided_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_mlin_coord_approvals_status
          ON mlin_coord_approvals(status, created_at DESC);
        CREATE TABLE IF NOT EXISTS mlin_coord_grants (
          id TEXT PRIMARY KEY NOT NULL,
          revision INTEGER NOT NULL CHECK(revision >= 1),
          capability TEXT NOT NULL CHECK(capability IN ('catalog','sessions','progress','excerpt')),
          principal_kind TEXT NOT NULL CHECK(principal_kind IN ('desktop-tab','desktop-window','mobile-app')),
          device_id TEXT,
          project_ref TEXT NOT NULL,
          session_ref TEXT,
          include_archived INTEGER NOT NULL CHECK(include_archived IN (0,1)),
          include_titles INTEGER NOT NULL CHECK(include_titles IN (0,1)),
          max_messages INTEGER NOT NULL CHECK(max_messages BETWEEN 1 AND 8),
          max_chars INTEGER NOT NULL CHECK(max_chars BETWEEN 100 AND 4000),
          generation INTEGER NOT NULL CHECK(generation >= 1),
          status TEXT NOT NULL CHECK(status IN ('active','revoked','expired')),
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          revoked_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_mlin_coord_grants_lookup
          ON mlin_coord_grants(status, capability, principal_kind, project_ref);
        CREATE TABLE IF NOT EXISTS mlin_coord_revocations (
          id TEXT PRIMARY KEY NOT NULL,
          generation INTEGER NOT NULL CHECK(generation >= 1),
          scope TEXT NOT NULL CHECK(scope IN ('all','tool','approval','grant')),
          target_ref TEXT,
          revoked_at INTEGER NOT NULL,
          reason_code TEXT NOT NULL CHECK(reason_code IN ('manual_revoke','revoke_all','policy_reset','expired'))
        );
        CREATE INDEX IF NOT EXISTS idx_mlin_coord_revocations_gen
          ON mlin_coord_revocations(generation DESC, revoked_at DESC);
        CREATE TABLE IF NOT EXISTS mlin_coord_audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          action TEXT NOT NULL,
          outcome TEXT NOT NULL CHECK(outcome IN ('allowed','denied','revoked','unavailable')),
          principal_kind TEXT NOT NULL,
          tool TEXT,
          target_ref TEXT,
          reason_code TEXT NOT NULL,
          generation INTEGER NOT NULL CHECK(generation >= 1)
        );
        INSERT OR IGNORE INTO mlin_coord_meta(key, value) VALUES('schema_version', '${SCHEMA_VERSION}');
        INSERT OR IGNORE INTO mlin_coord_meta(key, value) VALUES('grant_generation', '1');
        COMMIT;
      `);
      this.migrateIfNeeded(db);
      this.syncVersionAndRevocations(db);
    } catch (error) {
      if (db.isTransaction) {
        try { db.exec("ROLLBACK"); } catch { /* 保留原始初始化错误 */ }
      }
      db.close();
      throw error;
    }
    this.db = db;
    return db;
  }

  /** 将 v1 协调库平滑升级到 v2（重建 revocations CHECK 约束以允许 `grant` 作用域）。 */
  private migrateIfNeeded(db: DatabaseSync): void {
    const versionRow = db.prepare("SELECT value FROM mlin_coord_meta WHERE key='schema_version'").get();
    const version = Number(versionRow?.value ?? 0);
    if (version === SCHEMA_VERSION) return;
    if (version === 1) {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE mlin_coord_revocations_v2 (
          id TEXT PRIMARY KEY NOT NULL,
          generation INTEGER NOT NULL CHECK(generation >= 1),
          scope TEXT NOT NULL CHECK(scope IN ('all','tool','approval','grant')),
          target_ref TEXT,
          revoked_at INTEGER NOT NULL,
          reason_code TEXT NOT NULL CHECK(reason_code IN ('manual_revoke','revoke_all','policy_reset','expired'))
        );
        INSERT INTO mlin_coord_revocations_v2 SELECT * FROM mlin_coord_revocations;
        DROP TABLE mlin_coord_revocations;
        ALTER TABLE mlin_coord_revocations_v2 RENAME TO mlin_coord_revocations;
        CREATE INDEX IF NOT EXISTS idx_mlin_coord_revocations_gen
          ON mlin_coord_revocations(generation DESC, revoked_at DESC);
        UPDATE mlin_coord_meta SET value='${SCHEMA_VERSION}' WHERE key='schema_version';
        COMMIT;
      `);
      return;
    }
    throw new Error("Unsupported coordination schema version");
  }

  private syncVersionAndRevocations(db: DatabaseSync): void {
    const versionRow = db.prepare("SELECT value FROM mlin_coord_meta WHERE key='schema_version'").get();
    const version = Number(versionRow?.value ?? 0);
    if (!Number.isSafeInteger(version) || version !== SCHEMA_VERSION) {
      throw new Error("Unsupported coordination schema version");
    }
    const genRow = db.prepare("SELECT value FROM mlin_coord_meta WHERE key='grant_generation'").get();
    const gen = Number(genRow?.value ?? 1);
    if (!Number.isSafeInteger(gen) || gen < 1) throw new Error("Invalid grant generation");
    this.generation = gen;

    this.revokedApprovals.clear();
    this.revokedGrants.clear();
    this.revokedTools.clear();
    this.globalRevokedGeneration = 0;
    const revocations = db.prepare("SELECT scope, target_ref, generation FROM mlin_coord_revocations").all();
    for (const row of revocations) {
      const scope = String(row.scope);
      const revGen = Number(row.generation);
      const target = typeof row.target_ref === "string" ? row.target_ref : undefined;
      if (scope === "all" && Number.isSafeInteger(revGen)) {
        this.globalRevokedGeneration = Math.max(this.globalRevokedGeneration, revGen);
      } else if (scope === "approval" && target) {
        this.revokedApprovals.add(target);
      } else if (scope === "grant" && target) {
        this.revokedGrants.add(target);
      } else if (scope === "tool" && target && mlinCoordinationToolSchema.safeParse(target).success) {
        const tool = target as MlinCoordinationToolName;
        this.revokedTools.set(tool, Math.max(this.revokedTools.get(tool) ?? 0, revGen));
      }
    }
  }

  private transact<T>(fn: (db: DatabaseSync) => T): T {
    const db = this.open();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  // 授权扩张须与审计一起提交。撤销是单向收紧，审计失败时仍保存撤销记录，并向用户报告审计失败。
  private revokeTransaction<T>(fn: (db: DatabaseSync, audit: (entry: RecordAuditInput, gen: number) => void) => T): T {
    let auditFailed = false;
    const value = this.transact(db => fn(db, (entry, generation) => {
      try { this.insertAudit(db, entry, generation); }
      catch (error) {
        if (!(error instanceof MlinAuditUnavailableError)) throw error;
        auditFailed = true;
      }
    }));
    if (auditFailed) {
      this.syncVersionAndRevocations(this.open());
      throw new MlinAuditUnavailableError();
    }
    return value;
  }

  private decodeApproval(row: Record<string, unknown>): MlinApprovalRequest {
    return mlinApprovalRequestSchema.parse({
      id: String(row.id),
      revision: Number(row.revision),
      tool: String(row.tool),
      scopeKind: String(row.scope_kind),
      targetRef: String(row.target_ref),
      requestedBy: String(row.requested_by),
      status: String(row.status),
      generation: Number(row.generation),
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      ...(row.decided_at !== null && row.decided_at !== undefined ? { decidedAt: Number(row.decided_at) } : {}),
    });
  }

  private decodeGrant(row: Record<string, unknown>): MlinReadGrant {
    const now = this.now();
    const rawStatus = String(row.status) as MlinReadGrant["status"];
    const expiresAt = Number(row.expires_at);
    const effectiveStatus: MlinReadGrant["status"] = rawStatus === "active" && expiresAt <= now
      ? "expired"
      : rawStatus;
    return mlinReadGrantSchema.parse({
      id: String(row.id),
      revision: Number(row.revision),
      capability: String(row.capability),
      principalKind: String(row.principal_kind),
      ...(typeof row.device_id === "string" && row.device_id ? { deviceId: row.device_id } : {}),
      projectRef: String(row.project_ref),
      ...(typeof row.session_ref === "string" && row.session_ref ? { sessionRef: row.session_ref } : {}),
      includeArchived: Number(row.include_archived) === 1,
      includeTitles: Number(row.include_titles) === 1,
      maxMessages: Number(row.max_messages),
      maxChars: Number(row.max_chars),
      generation: Number(row.generation),
      status: effectiveStatus,
      createdAt: Number(row.created_at),
      expiresAt,
      ...(row.revoked_at !== null && row.revoked_at !== undefined ? { revokedAt: Number(row.revoked_at) } : {}),
    });
  }

  private decodeRevocation(row: Record<string, unknown>): MlinRevocationRecord {
    return {
      id: String(row.id),
      generation: Number(row.generation),
      scope: row.scope as MlinRevocationRecord["scope"],
      ...(typeof row.target_ref === "string" ? { targetRef: row.target_ref } : {}),
      revokedAt: Number(row.revoked_at),
      reasonCode: row.reason_code as MlinRevocationRecord["reasonCode"],
    };
  }

  private decodeAudit(row: Record<string, unknown>): MlinAuditEntry {
    return mlinAuditEntrySchema.parse({
      id: Number(row.id),
      at: Number(row.at),
      action: String(row.action),
      outcome: String(row.outcome),
      principalKind: String(row.principal_kind),
      ...(typeof row.tool === "string" ? { tool: row.tool } : {}),
      ...(typeof row.target_ref === "string" ? { targetRef: row.target_ref } : {}),
      reasonCode: String(row.reason_code),
      generation: Number(row.generation),
    });
  }

  private assertAuditWriteAllowed(): void {
    if (this.closed) throw new MlinAuditUnavailableError();
    if (this.canWriteAudit) {
      let ok = false;
      try { ok = this.canWriteAudit() === true; } catch { ok = false; }
      if (!ok) throw new MlinAuditUnavailableError();
    }
  }

  private insertAudit(db: DatabaseSync, input: RecordAuditInput, generation: number): MlinAuditEntry {
    this.assertAuditWriteAllowed();
    const safe = validateStrictAuditInput(input);
    const at = this.now();
    try {
      const info = db.prepare(`
        INSERT INTO mlin_coord_audit(at, action, outcome, principal_kind, tool, target_ref, reason_code, generation)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?)
      `).run(at, safe.action, safe.outcome, safe.principalKind, safe.tool ?? null, safe.targetRef ?? null, safe.reasonCode, generation);
      return mlinAuditEntrySchema.parse({
        id: Number(info.lastInsertRowid),
        at,
        action: safe.action,
        outcome: safe.outcome,
        principalKind: safe.principalKind,
        ...(safe.tool ? { tool: safe.tool } : {}),
        ...(safe.targetRef ? { targetRef: safe.targetRef } : {}),
        reasonCode: safe.reasonCode,
        generation,
      });
    } catch {
      throw new MlinAuditUnavailableError();
    }
  }

  /** 判断当前审计库是否可写（供摘要展示与策略提前阻断）。 */
  isAuditWritable(): boolean {
    if (this.closed || this.blockAll) return false;
    if (this.canWriteAudit) {
      try { if (this.canWriteAudit() !== true) return false; } catch { return false; }
    }
    try {
      const db = this.open();
      // 仅 SELECT 不能证明审计可写。用可回滚的真实写入探针检查只读、配额和写入约束。
      db.exec("SAVEPOINT mlin_audit_probe");
      try {
        this.insertAudit(db, { action: "policy_check", outcome: "allowed", principalKind: "desktop-window", reasonCode: "ok" }, this.generation);
      } finally {
        db.exec("ROLLBACK TO mlin_audit_probe; RELEASE mlin_audit_probe");
      }
      return true;
    } catch {
      return false;
    }
  }

  /** 写入一条严格脱敏的最小审计记录；不可写时抛出 `MlinAuditUnavailableError`。 */
  recordAudit(input: RecordAuditInput): MlinAuditEntry {
    this.assertAuditWriteAllowed();
    return this.transact(db => this.insertAudit(db, input, this.generation));
  }

  getGeneration(): number {
    this.open();
    return this.generation;
  }

  /** 判断指定授权/工具在当前进程内代次下是否已被撤销。 */
  isRevoked(params: { tool?: MlinCoordinationToolName; approvalId?: string; grantId?: string; generation?: number }): boolean {
    if (this.closed || this.blockAll) return true;
    this.open();
    if (params.approvalId && (this.blockedApprovals.has(params.approvalId) || this.revokedApprovals.has(params.approvalId))) return true;
    if (params.grantId && this.blockedGrantIds.has(params.grantId)) return true;
    if (params.tool && this.blockedTools.has(params.tool)) return true;
    if (params.grantId && this.revokedGrants.has(params.grantId)) return true;
    if (params.generation !== undefined && params.generation < this.globalRevokedGeneration) return true;
    if (params.generation !== undefined && params.generation < this.generation) return true;
    if (params.tool && this.revokedTools.has(params.tool)) {
      const revokedAtGen = this.revokedTools.get(params.tool)!;
      if (params.generation === undefined || params.generation <= revokedAtGen) return true;
    }
    return false;
  }

  /** 创建一条受控只读授权规则（严禁创建写/设置/shell 类权限）。 */
  createGrant(input: MlinCreateGrantInput, actor: MlinPrincipalKind): MlinReadGrant {
    if (this.blockAll) throw new MlinAuditUnavailableError();
    const parsed = mlinCreateGrantInputSchema.parse(input);
    const safeActor = mlinPrincipalKindSchema.parse(actor);
    if (safeActor !== "desktop-window") throw new Error("Private Mlin window required");
    const safeProjectRef = assertSafeProjectRef(parsed.projectRef);
    if (parsed.principalKind === "mobile-app" && !parsed.deviceId) {
      throw new Error("Mobile grant requires deviceId binding");
    }
    if (parsed.capability !== "catalog" && safeProjectRef === "*") {
      throw new Error("Only catalog capability may grant wildcard project scope");
    }
    if (parsed.capability === "excerpt" && !parsed.sessionRef) {
      throw new Error("Excerpt grant requires explicit sessionRef");
    }
    const safeSessionRef = parsed.sessionRef ? mlinTargetRefSchema.parse(parsed.sessionRef) : undefined;
    if (safeSessionRef && (!safeSessionRef.startsWith("ses_") || parsed.capability === "catalog")) throw new Error("Invalid session scope");

    return this.transact(db => {
      this.assertAuditWriteAllowed();
      const id = `grt-${randomUUID()}`;
      const now = this.now();
      const expiresAt = now + parsed.ttlMinutes * 60_000;
      db.prepare(`
        INSERT INTO mlin_coord_grants(
          id, revision, capability, principal_kind, device_id, project_ref, session_ref,
          include_archived, include_titles, max_messages, max_chars, generation,
          status, created_at, expires_at
        ) VALUES(?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(
        id,
        parsed.capability,
        parsed.principalKind,
        parsed.deviceId ?? null,
        safeProjectRef,
        safeSessionRef ?? null,
        parsed.includeArchived ? 1 : 0,
        parsed.includeTitles ? 1 : 0,
        parsed.maxMessages,
        parsed.maxChars,
        this.generation,
        now,
        expiresAt,
      );
      this.insertAudit(db, {
        action: "grant_create",
        outcome: "allowed",
        principalKind: safeActor,
        ...(safeProjectRef !== "*" ? { targetRef: safeProjectRef } : {}),
        reasonCode: "grant_created",
      }, this.generation);
      const row = db.prepare("SELECT * FROM mlin_coord_grants WHERE id=?").get(id);
      if (!row) throw new Error("Grant missing after insert");
      return this.decodeGrant(row);
    });
  }

  /** 撤销单条只读授权并即时推进进程内代次水位。 */
  revokeGrant(id: string, actor: MlinPrincipalKind): MlinReadGrant {
    const safeId = assertSafeRef(id, "grant id");
    const safeActor = mlinPrincipalKindSchema.parse(actor);
    if (safeActor !== "desktop-window") throw new Error("Private Mlin window required");
    this.blockedGrantIds.add(safeId);
    const updated = this.revokeTransaction((db, audit) => {
      const row = db.prepare("SELECT * FROM mlin_coord_grants WHERE id=?").get(safeId);
      if (!row) throw new Error("Grant not found");
      const current = this.decodeGrant(row);
      const now = this.now();
      const nextGen = this.generation + 1;
      db.prepare("UPDATE mlin_coord_meta SET value=? WHERE key='grant_generation'").run(String(nextGen));
      db.prepare(`
        UPDATE mlin_coord_grants
        SET status='revoked', revision=revision+1, revoked_at=?
        WHERE id=?
      `).run(now, safeId);
      db.prepare(`
        INSERT INTO mlin_coord_revocations(id, generation, scope, target_ref, revoked_at, reason_code)
        VALUES(?, ?, 'grant', ?, ?, 'manual_revoke')
      `).run(`rev-${randomUUID()}`, nextGen, safeId, now);
      audit({
        action: "grant_revoke",
        outcome: "revoked",
        principalKind: safeActor,
        ...(current.projectRef !== "*" ? { targetRef: current.projectRef } : {}),
        reasonCode: "grant_revoked_manual",
      }, nextGen);
      const saved = db.prepare("SELECT * FROM mlin_coord_grants WHERE id=?").get(safeId);
      if (!saved) throw new Error("Grant missing after revoke");
      return { grant: this.decodeGrant(saved), nextGeneration: nextGen };
    });

    this.generation = updated.nextGeneration;
    this.revokedGrants.add(safeId);
    return updated.grant;
  }

  /** 按主体、设备、能力与作用域严格匹配当前有效的只读授权规则。 */
  findMatchingGrant(params: FindGrantParams): FindGrantResult {
    const capability = mlinReadCapabilitySchema.parse(params.capability);
    const now = this.now();
    const rows = this.open().prepare(`
      SELECT * FROM mlin_coord_grants
      WHERE capability=? AND principal_kind=?
      ORDER BY created_at DESC
    `).all(capability, params.principal.kind);

    let sawExpired = false;
    let sawRevoked = false;
    for (const raw of rows) {
      const grant = this.decodeGrant(raw);
      // 严禁跨设备复用：mobile-app 必须精确匹配 deviceId；桌面授权不得用于手机。
      if (params.principal.kind === "mobile-app") {
        if (!params.principal.deviceId || grant.deviceId !== params.principal.deviceId) continue;
      } else if (grant.deviceId && grant.deviceId !== params.principal.deviceId) {
        continue;
      }
      if (params.projectRef !== undefined) {
        if (grant.projectRef !== "*" && grant.projectRef !== params.projectRef) continue;
      }
      if (params.sessionRef !== undefined) {
        if (grant.sessionRef && grant.sessionRef !== params.sessionRef) continue;
      } else if (grant.sessionRef && capability !== "excerpt") {
        continue;
      }

      if (this.blockAll || this.blockedGrantIds.has(grant.id) || grant.status === "revoked" || this.revokedGrants.has(grant.id) || grant.generation < this.globalRevokedGeneration) {
        sawRevoked = true;
        continue;
      }
      if (grant.status === "expired" || grant.expiresAt <= now) {
        sawExpired = true;
        continue;
      }
      return { found: true, grant };
    }
    if (sawRevoked) return { found: false, reason: "revoked" };
    if (sawExpired) return { found: false, reason: "expired" };
    return { found: false, reason: "none" };
  }

  /** 返回当前主体有效的所有只读授权（用于 `mlin_projects` 范围过滤）。 */
  listActiveGrantsForPrincipal(principal: MlinPrincipal, capability?: MlinReadCapability): MlinReadGrant[] {
    const now = this.now();
    const rows = capability
      ? this.open().prepare("SELECT * FROM mlin_coord_grants WHERE status='active' AND capability=? AND principal_kind=? ORDER BY created_at DESC").all(capability, principal.kind)
      : this.open().prepare("SELECT * FROM mlin_coord_grants WHERE status='active' AND principal_kind=? ORDER BY created_at DESC").all(principal.kind);

    return rows.map(row => this.decodeGrant(row)).filter(grant => {
      if (grant.status !== "active" || grant.expiresAt <= now) return false;
      if (this.blockAll || this.blockedGrantIds.has(grant.id) || this.revokedGrants.has(grant.id) || grant.generation < this.globalRevokedGeneration) return false;
      if (principal.kind === "mobile-app") {
        return !!principal.deviceId && grant.deviceId === principal.deviceId;
      }
      return !grant.deviceId || grant.deviceId === principal.deviceId;
    });
  }

  /** 复核指定授权 ID 当前是否依然有效且未撤销、未过期（异步结果返回前再次核验）。 */
  isGrantStillValid(grantId: string): boolean {
    if (this.blockAll || this.blockedGrantIds.has(grantId) || this.closed || this.revokedGrants.has(grantId)) return false;
    try {
      const row = this.open().prepare("SELECT * FROM mlin_coord_grants WHERE id=?").get(grantId);
      if (!row) return false;
      const grant = this.decodeGrant(row);
      if (grant.status !== "active" || grant.expiresAt <= this.now()) return false;
      if (grant.generation < this.globalRevokedGeneration) return false;
      return true;
    } catch {
      return false;
    }
  }

  listGrants(): MlinReadGrant[] {
    return this.open().prepare(`
      SELECT * FROM mlin_coord_grants
      ORDER BY CASE WHEN status='active' THEN 0 ELSE 1 END, created_at DESC
      LIMIT ?
    `).all(MAX_LIST_LIMIT).map(row => this.decodeGrant(row));
  }

  /** 创建一条脱敏审批请求。 */
  createApproval(input: CreateApprovalInput): MlinApprovalRequest {
    const id = assertSafeRef(input.id ?? `apr-${randomUUID()}`, "approval id");
    const tool = mlinCoordinationToolSchema.parse(input.tool);
    const scopeKind = mlinScopeKindSchema.parse(input.scopeKind);
    const targetRef = mlinTargetRefSchema.parse(input.targetRef);
    const requestedBy = mlinPrincipalKindSchema.parse(input.requestedBy);
    const ttlMs = input.ttlMs ?? 15 * 60_000;
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 24 * 60 * 60_000) {
      throw new Error("Invalid approval ttl");
    }
    return this.transact(db => {
      this.assertAuditWriteAllowed();
      const createdAt = this.now();
      const expiresAt = createdAt + ttlMs;
      db.prepare(`
        INSERT INTO mlin_coord_approvals(id, revision, tool, scope_kind, target_ref, requested_by, status, generation, created_at, expires_at)
        VALUES(?, 1, ?, ?, ?, ?, 'pending', ?, ?, ?)
      `).run(id, tool, scopeKind, targetRef, requestedBy, this.generation, createdAt, expiresAt);
      this.insertAudit(db, {
        action: "approval_request",
        outcome: "unavailable",
        principalKind: requestedBy,
        tool,
        targetRef,
        reasonCode: "p1_not_enabled",
      }, this.generation);
      const row = db.prepare("SELECT * FROM mlin_coord_approvals WHERE id=?").get(id);
      if (!row) throw new Error("Approval missing after insert");
      return this.decodeApproval(row);
    });
  }

  /** 独立窗管理员对审批请求做乐观并发决策（同步写审计；审计不可写时拒绝修改）。 */
  decideApproval(id: string, revision: number, decision: MlinApprovalDecision, actor: MlinPrincipalKind): MlinApprovalRequest {
    const safeId = assertSafeRef(id, "approval id");
    const safeDecision = mlinApprovalDecisionSchema.parse(decision);
    const safeActor = mlinPrincipalKindSchema.parse(actor);
    if (!Number.isSafeInteger(revision) || revision < 1) throw new Error("Invalid approval revision");
    if (safeActor !== "desktop-window") throw new Error("Private Mlin window required");
    if (safeDecision === "revoke") this.blockedApprovals.add(safeId);
    if (safeDecision === "approve" && this.isRevoked({ approvalId: safeId })) throw new Error("Approval revoked");

    const updated = this.transact(db => {
      this.assertAuditWriteAllowed();
      const row = db.prepare("SELECT * FROM mlin_coord_approvals WHERE id=?").get(safeId);
      if (!row) throw new Error("Approval not found");
      const current = this.decodeApproval(row);
      if (current.revision !== revision) throw new Error("Stale approval revision");
      if (current.requestedBy === safeActor && safeDecision === "approve") {
        throw new Error("Self-approval denied");
      }
      const now = this.now();
      if (current.expiresAt <= now && current.status === "pending") {
        db.prepare("UPDATE mlin_coord_approvals SET status='expired', revision=revision+1, decided_at=? WHERE id=? AND revision=?")
          .run(now, safeId, revision);
        this.insertAudit(db, {
          action: "approval_decide",
          outcome: "denied",
          principalKind: safeActor,
          tool: current.tool,
          targetRef: current.targetRef,
          reasonCode: "invalid_state",
        }, this.generation);
        return null;
      }
      const nextStatus: MlinApprovalStatus = safeDecision === "approve"
        ? "approved"
        : safeDecision === "deny"
          ? "denied"
          : "revoked";
      const canTransition = (safeDecision === "approve" && current.status === "pending")
        || (safeDecision === "deny" && current.status === "pending")
        || (safeDecision === "revoke" && (current.status === "pending" || current.status === "approved"));
      if (!canTransition) throw new Error("Invalid approval state transition");

      const result = db.prepare(`
        UPDATE mlin_coord_approvals
        SET status=?, revision=revision+1, decided_at=?
        WHERE id=? AND revision=? AND status=?
      `).run(nextStatus, now, safeId, revision, current.status);
      if (Number(result.changes) !== 1) throw new Error("Stale approval revision");

      let auditGen = this.generation;
      if (safeDecision === "revoke") {
        auditGen = this.generation + 1;
        db.prepare("UPDATE mlin_coord_meta SET value=? WHERE key='grant_generation'").run(String(auditGen));
        db.prepare(`
          INSERT INTO mlin_coord_revocations(id, generation, scope, target_ref, revoked_at, reason_code)
          VALUES(?, ?, 'approval', ?, ?, 'manual_revoke')
        `).run(`rev-${randomUUID()}`, auditGen, safeId, now);
      }
      this.insertAudit(db, {
        action: safeDecision === "revoke" ? "revoke" : "approval_decide",
        outcome: safeDecision === "revoke" ? "revoked" : safeDecision === "deny" ? "denied" : "unavailable",
        principalKind: safeActor,
        tool: current.tool,
        targetRef: current.targetRef,
        reasonCode: safeDecision === "revoke" ? "manual_revoke" : safeDecision === "deny" ? "denied_by_user" : "approved_skeleton",
      }, auditGen);

      const saved = db.prepare("SELECT * FROM mlin_coord_approvals WHERE id=?").get(safeId);
      if (!saved) throw new Error("Approval missing after update");
      return { approval: this.decodeApproval(saved), nextGeneration: auditGen };
    });

    if (!updated) throw new Error("Approval expired");
    if (safeDecision === "revoke") {
      this.generation = updated.nextGeneration;
      this.revokedApprovals.add(safeId);
    }
    return updated.approval;
  }

  /** 按工具维度撤销授权并即时推进进程内代次（用于工具级紧急熔断）。 */
  revokeTool(tool: MlinCoordinationToolName, actor: MlinPrincipalKind): MlinRevocationRecord {
    const safeTool = mlinCoordinationToolSchema.parse(tool);
    const safeActor = mlinPrincipalKindSchema.parse(actor);
    if (safeActor !== "desktop-window") throw new Error("Private Mlin window required");
    this.blockedTools.add(safeTool);
    const record = this.revokeTransaction((db, audit) => {
      const now = this.now();
      const nextGen = this.generation + 1;
      const id = `rev-${randomUUID()}`;
      db.prepare("UPDATE mlin_coord_meta SET value=? WHERE key='grant_generation'").run(String(nextGen));
      db.prepare(`
        INSERT INTO mlin_coord_revocations(id, generation, scope, target_ref, revoked_at, reason_code)
        VALUES(?, ?, 'tool', ?, ?, 'manual_revoke')
      `).run(id, nextGen, safeTool, now);
      db.prepare(`
        UPDATE mlin_coord_approvals
        SET status='revoked', revision=revision+1, decided_at=?
        WHERE tool=? AND status IN ('pending','approved')
      `).run(now, safeTool);
      audit({
        action: "revoke",
        outcome: "revoked",
        principalKind: safeActor,
        tool: safeTool,
        reasonCode: "manual_revoke",
      }, nextGen);
      return { id, generation: nextGen, scope: "tool" as const, targetRef: safeTool, revokedAt: now, reasonCode: "manual_revoke" as const };
    });
    this.generation = record.generation;
    this.revokedTools.set(safeTool, record.generation);
    return record;
  }

  /** 一键撤销全部协调授权与审批，立即使所有既有授权代次失效。 */
  revokeAll(actor: MlinPrincipalKind): MlinRevocationRecord {
    const safeActor = mlinPrincipalKindSchema.parse(actor);
    if (safeActor !== "desktop-window") throw new Error("Private Mlin window required");
    this.blockAll = true;
    const result = this.revokeTransaction((db, audit) => {
      const now = this.now();
      const nextGen = this.generation + 1;
      const id = `rev-${randomUUID()}`;
      const affectedApprovals = db.prepare("SELECT id FROM mlin_coord_approvals WHERE status IN ('pending','approved')").all()
        .map(row => String(row.id));
      const affectedGrants = db.prepare("SELECT id FROM mlin_coord_grants WHERE status='active'").all()
        .map(row => String(row.id));
      db.prepare("UPDATE mlin_coord_meta SET value=? WHERE key='grant_generation'").run(String(nextGen));
      db.prepare(`
        INSERT INTO mlin_coord_revocations(id, generation, scope, target_ref, revoked_at, reason_code)
        VALUES(?, ?, 'all', NULL, ?, 'revoke_all')
      `).run(id, nextGen, now);
      db.prepare(`
        UPDATE mlin_coord_approvals
        SET status='revoked', revision=revision+1, decided_at=?
        WHERE status IN ('pending','approved')
      `).run(now);
      db.prepare(`
        UPDATE mlin_coord_grants
        SET status='revoked', revision=revision+1, revoked_at=?
        WHERE status='active'
      `).run(now);
      audit({
        action: "revoke_all",
        outcome: "revoked",
        principalKind: safeActor,
        reasonCode: "revoke_all",
      }, nextGen);
      return {
        record: { id, generation: nextGen, scope: "all" as const, revokedAt: now, reasonCode: "revoke_all" as const },
        affectedApprovals,
        affectedGrants,
      };
    });
    this.generation = result.record.generation;
    this.globalRevokedGeneration = result.record.generation;
    this.blockAll = false;
    for (const approvalId of result.affectedApprovals) this.revokedApprovals.add(approvalId);
    for (const grantId of result.affectedGrants) this.revokedGrants.add(grantId);
    return result.record;
  }

  getSummary(): MlinCoordinationSummary {
    const db = this.open();
    const now = this.now();
    const pendingRow = db.prepare("SELECT count(*) AS count FROM mlin_coord_approvals WHERE status='pending' AND expires_at>?").get(now);
    const activeGrantRow = db.prepare("SELECT count(*) AS count FROM mlin_coord_grants WHERE status='active' AND expires_at>?").get(now);
    return {
      phase: "p2-readonly",
      available: true,
      readonlyAvailable: this.isAuditWritable(),
      writeAvailable: false,
      generation: this.generation,
      pendingCount: Number(pendingRow?.count ?? 0),
      activeGrantCount: Number(activeGrantRow?.count ?? 0),
      auditWritable: this.isAuditWritable(),
    };
  }

  getSnapshot(): MlinCoordinationSnapshot {
    const db = this.open();
    const now = this.now();
    const pendingRow = db.prepare("SELECT count(*) AS count FROM mlin_coord_approvals WHERE status='pending' AND expires_at>?").get(now);
    const activeGrantRow = db.prepare("SELECT count(*) AS count FROM mlin_coord_grants WHERE status='active' AND expires_at>?").get(now);
    const auditRow = db.prepare("SELECT count(*) AS count FROM mlin_coord_audit").get();
    const grants = this.listGrants();
    const approvals = db.prepare(`
      SELECT * FROM mlin_coord_approvals
      ORDER BY CASE WHEN status='pending' THEN 0 WHEN status='approved' THEN 1 ELSE 2 END, created_at DESC
      LIMIT ?
    `).all(MAX_LIST_LIMIT).map(row => this.decodeApproval(row));
    const revocations = db.prepare(`
      SELECT * FROM mlin_coord_revocations
      ORDER BY generation DESC, revoked_at DESC
      LIMIT ?
    `).all(MAX_LIST_LIMIT).map(row => this.decodeRevocation(row));
    return {
      phase: "p2-readonly",
      available: true,
      readonlyAvailable: this.isAuditWritable(),
      writeAvailable: false,
      generation: this.generation,
      pendingCount: Number(pendingRow?.count ?? 0),
      activeGrantCount: Number(activeGrantRow?.count ?? 0),
      auditWritable: this.isAuditWritable(),
      auditCount: Number(auditRow?.count ?? 0),
      grants,
      approvals,
      revocations,
    };
  }

  listRecentAudit(limit = 50): MlinAuditEntry[] {
    const safeLimit = Math.max(1, Math.min(MAX_AUDIT_LIMIT, Math.floor(limit)));
    return this.open().prepare("SELECT * FROM mlin_coord_audit ORDER BY id DESC LIMIT ?")
      .all(safeLimit).map(row => this.decodeAudit(row));
  }

  close(): void {
    this.closed = true;
    this.db?.close();
    this.db = undefined;
  }
}
