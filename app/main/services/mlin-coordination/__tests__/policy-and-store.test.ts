import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MlinAuditUnavailableError,
  MlinCoordinationStore,
  createMlinGrantWithPolicy,
  decideMlinApprovalWithPolicy,
  defaultMlinCoordinationDbPath,
  evaluateMlinToolAccess,
  makeProjectRef,
  makeSessionRef,
  revokeAllMlinGrantsWithPolicy,
  revokeMlinGrantWithPolicy,
} from "../index";

const tempDirs: string[] = [];

function createTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mlin-coord-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("MlinCoordinationStore 与 P2 策略边界", () => {
  it("遵循 MOMENTUM_HOME 覆盖落盘私有协调数据库并暴露 P2 只读摘要", () => {
    const home = createTempHome();
    vi.stubEnv("MOMENTUM_HOME", home);
    const dbPath = defaultMlinCoordinationDbPath();
    expect(dbPath).toBe(path.join(home, "mlin-coordination.sqlite"));

    const store = new MlinCoordinationStore();
    try {
      const summary = store.getSummary();
      expect(summary).toEqual({
        phase: "p2-readonly",
        available: true,
        readonlyAvailable: true,
        writeAvailable: false,
        generation: 1,
        pendingCount: 0,
        activeGrantCount: 0,
        auditWritable: true,
      });
      expect(fs.existsSync(dbPath)).toBe(true);
    } finally {
      store.close();
    }
  });

  it("支持从 Schema v1 平滑迁移至 v2 并允许按 grant 维度撤销", () => {
    const home = createTempHome();
    const dbFile = path.join(home, "mlin-coordination.sqlite");
    const legacyDb = new DatabaseSync(dbFile);
    legacyDb.exec(`
      CREATE TABLE mlin_coord_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
      CREATE TABLE mlin_coord_approvals (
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
      CREATE TABLE mlin_coord_revocations (
        id TEXT PRIMARY KEY NOT NULL,
        generation INTEGER NOT NULL CHECK(generation >= 1),
        scope TEXT NOT NULL CHECK(scope IN ('all','tool','approval')),
        target_ref TEXT,
        revoked_at INTEGER NOT NULL,
        reason_code TEXT NOT NULL CHECK(reason_code IN ('manual_revoke','revoke_all','policy_reset','expired'))
      );
      CREATE TABLE mlin_coord_audit (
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
      INSERT INTO mlin_coord_meta(key, value) VALUES('schema_version', '1');
      INSERT INTO mlin_coord_meta(key, value) VALUES('grant_generation', '3');
      INSERT INTO mlin_coord_revocations(id, generation, scope, target_ref, revoked_at, reason_code)
        VALUES('rev-old', 3, 'approval', 'apr-old', 1000, 'manual_revoke');
    `);
    legacyDb.close();

    const store = new MlinCoordinationStore({ dbFile });
    try {
      expect(store.getGeneration()).toBe(3);
      expect(store.isRevoked({ approvalId: "apr-old" })).toBe(true);
      const grant = createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "catalog",
          principalKind: "desktop-tab",
          projectRef: "*",
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 10,
        },
      });
      const revoked = revokeMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        id: grant.id,
      });
      expect(revoked.status).toBe("revoked");
      expect(store.getGeneration()).toBe(4);
      expect(store.isRevoked({ grantId: grant.id })).toBe(true);
    } finally {
      store.close();
    }
  });

  it("禁止非独立窗审批、创建/撤销授权，且禁止请求发起主体自批", () => {
    const home = createTempHome();
    const store = new MlinCoordinationStore({ dbFile: path.join(home, "mlin-coordination.sqlite") });
    try {
      const request = store.createApproval({
        id: "apr-1",
        tool: "mlin_excerpt",
        scopeKind: "excerpt",
        targetRef: "ses_0123456789ab",
        requestedBy: "desktop-tab",
      });

      const grantInput = {
        capability: "sessions" as const,
        principalKind: "desktop-tab" as const,
        projectRef: makeProjectRef("proj-alpha"),
        includeArchived: false,
        includeTitles: false,
        maxMessages: 4,
        maxChars: 2000,
        ttlMinutes: 30,
      };

      // 主窗标签与手机均不能审批、创建授权或撤销
      for (const principal of [{ kind: "desktop-tab" as const }, { kind: "mobile-app" as const, deviceId: "phone-1" }]) {
        expect(() => decideMlinApprovalWithPolicy({
          store, principal, id: request.id, revision: request.revision, decision: "approve",
        })).toThrow("Private Mlin window required");
        expect(() => createMlinGrantWithPolicy({
          store, principal, input: grantInput,
        })).toThrow("Private Mlin window required");
        expect(() => revokeAllMlinGrantsWithPolicy({ store, principal })).toThrow("Private Mlin window required");
      }

      const grant = createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: grantInput,
      });
      expect(() => revokeMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-tab" },
        id: grant.id,
      })).toThrow("Private Mlin window required");

      // 独立窗自发起的请求也不得自批
      const selfReq = store.createApproval({
        id: "apr-self",
        tool: "mlin_sessions",
        scopeKind: "sessions",
        targetRef: "prj_0123456789ab",
        requestedBy: "desktop-window",
      });
      expect(() => decideMlinApprovalWithPolicy({
        store, principal: { kind: "desktop-window" }, id: selfReq.id, revision: selfReq.revision, decision: "approve",
      })).toThrow("Self-approval denied");

      // 独立窗可对外部发起请求执行审批，但乐观并发 revision 失配必须拒绝
      const approved = decideMlinApprovalWithPolicy({
        store, principal: { kind: "desktop-window" }, id: request.id, revision: 1, decision: "approve",
      });
      expect(approved.status).toBe("approved");
      expect(approved.revision).toBe(2);
      expect(() => decideMlinApprovalWithPolicy({
        store, principal: { kind: "desktop-window" }, id: request.id, revision: 1, decision: "revoke",
      })).toThrow("Stale approval revision");
    } finally {
      store.close();
    }
  });

  it("移动端授权强制绑定 deviceId 且禁止跨设备/跨主体复用", () => {
    const home = createTempHome();
    const store = new MlinCoordinationStore({ dbFile: path.join(home, "mlin-coordination.sqlite") });
    const projectRef = makeProjectRef("proj-mobile");
    try {
      expect(() => createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "sessions",
          principalKind: "mobile-app",
          projectRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 15,
        },
      })).toThrow("Mobile grant requires deviceId binding");

      createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "sessions",
          principalKind: "mobile-app",
          deviceId: "android-a",
          projectRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 15,
        },
      });

      expect(evaluateMlinToolAccess({
        principal: { kind: "mobile-app", deviceId: "android-a" },
        toolName: "mlin_sessions",
        params: { projectRef },
        store,
      }).allowed).toBe(true);

      expect(evaluateMlinToolAccess({
        principal: { kind: "mobile-app", deviceId: "android-b" },
        toolName: "mlin_sessions",
        params: { projectRef },
        store,
      })).toMatchObject({ allowed: false, outcome: "denied", reasonCode: "scope_denied" });

      expect(evaluateMlinToolAccess({
        principal: { kind: "desktop-tab" },
        toolName: "mlin_sessions",
        params: { projectRef },
        store,
      })).toMatchObject({ allowed: false, outcome: "denied", reasonCode: "scope_denied" });
    } finally {
      store.close();
    }
  });

  it("撤销后在进程内立即推进代次并阻断旧授权与审批", () => {
    const home = createTempHome();
    const store = new MlinCoordinationStore({ dbFile: path.join(home, "mlin-coordination.sqlite") });
    const projectRef = makeProjectRef("proj-rev");
    try {
      const req = store.createApproval({
        id: "apr-revoke-1",
        tool: "mlin_progress",
        scopeKind: "progress",
        targetRef: projectRef,
        requestedBy: "mobile-app",
      });
      const grant = createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "sessions",
          principalKind: "desktop-tab",
          projectRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 15,
        },
      });
      expect(store.getGeneration()).toBe(1);

      const rev = revokeAllMlinGrantsWithPolicy({
        store,
        principal: { kind: "desktop-window" },
      });
      expect(rev.generation).toBe(2);
      expect(store.isRevoked({ approvalId: req.id, generation: 1 })).toBe(true);
      expect(store.isGrantStillValid(grant.id)).toBe(false);

      const decision = evaluateMlinToolAccess({
        principal: { kind: "desktop-tab" },
        toolName: "mlin_sessions",
        params: { projectRef },
        store,
      });
      expect(decision).toMatchObject({
        allowed: false,
        outcome: "revoked",
        reasonCode: "grant_revoked",
      });
    } finally {
      store.close();
    }
  });

  it("审计不可写时按 fail-closed 拒绝工具调用与所有授权/审批变更", () => {
    let writable = true;
    const home = createTempHome();
    const store = new MlinCoordinationStore({
      dbFile: path.join(home, "mlin-coordination.sqlite"),
      canWriteAudit: () => writable,
    });
    const projectRef = makeProjectRef("proj-safe");
    try {
      const req = store.createApproval({
        id: "apr-audit-1",
        tool: "mlin_projects",
        scopeKind: "projects",
        targetRef: projectRef,
        requestedBy: "desktop-tab",
      });
      const grant = createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "catalog",
          principalKind: "desktop-tab",
          projectRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 15,
        },
      });

      writable = false;
      expect(store.isAuditWritable()).toBe(false);
      expect(() => decideMlinApprovalWithPolicy({
        store, principal: { kind: "desktop-window" }, id: req.id, revision: 1, decision: "approve",
      })).toThrow(MlinAuditUnavailableError);
      expect(() => createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "sessions",
          principalKind: "desktop-tab",
          projectRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 15,
        },
      })).toThrow(MlinAuditUnavailableError);
      expect(() => revokeMlinGrantWithPolicy({
        store, principal: { kind: "desktop-window" }, id: grant.id,
      })).toThrow(MlinAuditUnavailableError);
      expect(() => revokeAllMlinGrantsWithPolicy({
        store, principal: { kind: "desktop-window" },
      })).toThrow(MlinAuditUnavailableError);

      expect(evaluateMlinToolAccess({
        principal: { kind: "desktop-tab" },
        toolName: "mlin_projects",
        store,
      })).toMatchObject({
        allowed: false,
        outcome: "denied",
        reasonCode: "audit_unavailable",
      });
    } finally {
      store.close();
    }
  });

  it("严禁将正文、命令、凭据、路径或原始异常写入最小审计表", () => {
    const home = createTempHome();
    const store = new MlinCoordinationStore({ dbFile: path.join(home, "mlin-coordination.sqlite") });
    try {
      const sensitiveInputs = [
        { text: "secret body" },
        { command: "cat ~/.ssh/id_rsa" },
        { token: "sk-1234567890" },
        { filePath: "/etc/passwd" },
        { stack: "Error: boom\n at foo.ts:1:1" },
      ];
      for (const extra of sensitiveInputs) {
        expect(() => store.recordAudit({
          action: "tool_call",
          outcome: "denied",
          principalKind: "desktop-tab",
          reasonCode: "forged_param",
          ...(extra as Record<string, unknown>),
        })).toThrow("Audit payload rejected forbidden field");
      }

      store.recordAudit({
        action: "policy_check",
        outcome: "unavailable",
        principalKind: "desktop-tab",
        tool: "mlin_model_options",
        reasonCode: "p3_not_enabled",
      });
      const rows = store.listRecentAudit(5);
      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0]!).sort()).toEqual([
        "action", "at", "generation", "id", "outcome", "principalKind", "reasonCode", "tool",
      ]);
    } finally {
      store.close();
    }
  });

  it("P2 阶段 P3 写工具硬关闭，未授权只读工具拒绝访问", () => {
    const home = createTempHome();
    const store = new MlinCoordinationStore({ dbFile: path.join(home, "mlin-coordination.sqlite") });
    const projectRef = makeProjectRef("proj-x");
    const sessionRef = makeSessionRef("proj-x", "sess-1");
    try {
      for (const toolName of ["mlin_model_options", "mlin_propose_settings"] as const) {
        expect(evaluateMlinToolAccess({
          principal: { kind: "desktop-window" },
          toolName,
          params: toolName === "mlin_propose_settings" ? { sessionRef } : {},
          store,
        })).toMatchObject({
          allowed: false,
          outcome: "unavailable",
          reasonCode: "p3_not_enabled",
        });
      }

      expect(evaluateMlinToolAccess({
        principal: { kind: "desktop-window" },
        toolName: "mlin_excerpt",
        params: { projectRef, sessionRef },
        store,
      })).toMatchObject({
        allowed: false,
        outcome: "denied",
        reasonCode: "scope_denied",
      });

      // excerpt 授权必须显式绑定 sessionRef；非 catalog 能力禁止通配项目 `*`。
      expect(() => createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "excerpt",
          principalKind: "desktop-tab",
          projectRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 10,
        },
      })).toThrow("Excerpt grant requires explicit sessionRef");
      expect(() => createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "sessions",
          principalKind: "desktop-tab",
          projectRef: "*",
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 10,
        },
      })).toThrow("Only catalog capability may grant wildcard project scope");
    } finally {
      store.close();
    }
  });
});

describe("Mlin 撤权与最小审计", () => {
  const actor = "desktop-window" as const;
  const projectRef = makeProjectRef("revoke-project");
  const input = { projectRef, capability: "sessions" as const, principalKind: "desktop-tab" as const,
    includeArchived: false, includeTitles: false, ttlMinutes: 10, maxMessages: 2, maxChars: 500 };
  it("全部撤销后只允许新授权，重启后不复活旧授权", () => {
    const dbFile = path.join(createTempHome(), "coord.sqlite");
    const store = new MlinCoordinationStore({ dbFile });
    const old = store.createGrant(input, actor);
    store.revokeAll(actor);
    const fresh = store.createGrant(input, actor);
    store.close();
    const again = new MlinCoordinationStore({ dbFile });
    try {
      expect(again.isGrantStillValid(old.id)).toBe(false);
      expect(again.isGrantStillValid(fresh.id)).toBe(true);
      expect(again.listActiveGrantsForPrincipal({ kind: "desktop-tab" }).map(g => g.id)).toEqual([fresh.id]);
    } finally { again.close(); }
  });

  it("审计故障不允许扩权，也不能阻止持久撤销", () => {
    const dbFile = path.join(createTempHome(), "coord.sqlite");
    let writable = true;
    const store = new MlinCoordinationStore({ dbFile, canWriteAudit: () => writable });
    const grant = store.createGrant(input, actor);
    writable = false;
    expect(() => revokeMlinGrantWithPolicy({ store, id: grant.id, principal: { kind: actor } })).toThrow(MlinAuditUnavailableError);
    expect(store.isGrantStillValid(grant.id)).toBe(false);
    store.close();
    const again = new MlinCoordinationStore({ dbFile });
    try { expect(again.isGrantStillValid(grant.id)).toBe(false); } finally { again.close(); }
  });

  it("拒绝伪装成引用的自由文本并保留到期决定", () => {
    let now = 1000;
    const store = new MlinCoordinationStore({ dbFile: ":memory:", now: () => now });
    try {
      expect(() => store.recordAudit({ action: "read_query", principalKind: actor, reasonCode: "ok", outcome: "allowed", targetRef: "private-title" })).toThrow();
      expect(store.listRecentAudit()).toEqual([]);
      const request = store.createApproval({ requestedBy: "desktop-tab", tool: "mlin_sessions", targetRef: projectRef, scopeKind: "sessions", ttlMs: 1000 });
      now += 1000;
      expect(() => store.decideApproval(request.id, request.revision, "approve", actor)).toThrow("Approval expired");
      expect(store.getSnapshot().approvals[0]?.status).toBe("expired");
      expect(store.listRecentAudit(1)[0]?.outcome).toBe("denied");
    } finally { store.close(); }
  });
});
