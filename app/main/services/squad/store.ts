import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { activitySql, questionSql, revisionSql, runSql, SquadLedger, squadSchema } from "./ledger";
import { squadCommand, type SquadChange, type SquadFilter, type SquadMessage, type SquadPage, type SquadProject,
  type SquadReceipt, type SquadRevision, type SquadSource, type SquadTask } from "../../../shared/squad";

export interface SquadBranch {
  label: string;
  prompts: Map<string, string>;
  lastId?: string;
}

const batchSize = 30;
const extra = `${revisionSql} AS revision, ${activitySql} AS activity, ${runSql} AS runId, ${questionSql} AS question,
  (SELECT json_array_length(roles)=1 FROM runs WHERE id=${runSql}) AS solo`;
const summary = `id, source, origin, status, ${extra}, substr(brief,1,180) AS brief,
  substr(result,1,320) AS result, updated_at AS updatedAt`;
const projectMatch = "json_extract(source,'$.projectId')=? AND json_extract(source,'$.sessionId')=?";
const attention = `status='open' AND ${activitySql}='paused' AND detached=0`;
const filters: Record<SquadFilter, string> = {
  all: "1", open: `status='open' AND ${activitySql} IS NULL`,
  running: `status='open' AND ${activitySql}='running'`,
  attention, delivered: "status='delivered'", closed: "status IN ('cancelled','accepted')",
  mlin: `detached=0 AND (status='delivered' OR (${attention})) AND EXISTS(
    SELECT 1 FROM run_choices WHERE run_id=${runSql} AND mlin=1)`,
};
function receipt(row: Record<string, unknown>): SquadReceipt {
  const question = row.question && row.status === "open" ? JSON.parse(String(row.question)) as { id: string; text: string } : null;
  return {
    id: String(row.id), source: JSON.parse(String(row.source)) as SquadSource,
    origin: String(row.origin), brief: String(row.brief), status: row.status as SquadReceipt["status"],
    updatedAt: Number(row.updatedAt), result: typeof row.result === "string" ? row.result : null,
    revision: Number(row.revision), activity: row.activity ? row.activity as SquadReceipt["activity"] : undefined,
    runId: row.runId ? String(row.runId) : null, solo: !!row.solo, question: question ? { id: question.id, text: question.text } : undefined,
  };
}

// 同一条任务记录同时供团队详情和来源卡片读取，不往 Pi 会话写第二份消息。
export class SquadStore {
  private db?: DatabaseSync;
  private closed = false;
  private recovering = false;
  readonly ledger = new SquadLedger(() => this.open(), () => this.exists);
  constructor(private readonly file: string,
    private readonly branch: (source: SquadProject) => Promise<SquadBranch | null>,
    private readonly notify: (event: SquadChange) => void) {}

  private get exists() { return !!this.db || existsSync(this.file); }
  // 启动只登记一次恢复。首次打开数据库时再处理，损坏的 Squad 库不会阻塞其他桌面功能的注册。
  recoverOnOpen() {
    if (this.db) this.ledger.recover();
    else this.recovering = true;
  }
  private open() {
    if (this.closed) throw Error("SQUAD_CONFLICT");
    if (this.db) return this.db;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.file);
    try {
      db.exec(`
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS assignments(
          id TEXT PRIMARY KEY, source TEXT NOT NULL, origin TEXT NOT NULL, brief TEXT NOT NULL,
          criteria TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('open','delivered','accepted','cancelled')),
          result TEXT, updated_at INTEGER NOT NULL, detached INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS by_session ON assignments(json_extract(source,'$.projectId'),json_extract(source,'$.sessionId'));
        CREATE INDEX IF NOT EXISTS by_message ON assignments(json_extract(source,'$.messageId'));
        CREATE INDEX IF NOT EXISTS by_status ON assignments(status,updated_at DESC);
        CREATE INDEX IF NOT EXISTS by_update ON assignments(updated_at DESC);
        ${squadSchema}
        COMMIT;
      `);
    } catch (error) { db.close(); throw error; }
    this.db = db;
    if (this.recovering) {
      try { this.ledger.recover(); this.recovering = false; }
      catch (reason) { db.close(); this.db = undefined; throw reason; }
    }
    return db;
  }

  close() { this.closed = true; this.db?.close(); this.db = undefined; }

  async prepare(project: SquadProject) {
    const branch = await this.branch(project);
    if (!branch) return null;
    const last = branch.lastId ?? Array.from(branch.prompts.keys()).at(-1);
    return last ? { entryId: last, prompt: branch.prompts.get(last)! } : null;
  }

  pending(): number {
    return this.exists ? Number(this.open().prepare(`SELECT count(*) AS n FROM assignments WHERE status='delivered'
      OR (${attention})`).get()!.n) : 0;
  }

  linkedCount(projectId: string, sessionId?: string) {
    if (!this.exists) return 0;
    const filter = sessionId ? projectMatch : "json_extract(source,'$.projectId')=?";
    return Number(this.open().prepare(`SELECT count(*) AS n FROM assignments WHERE ${filter} AND detached=0`)
      .get(...(sessionId ? [projectId, sessionId] : [projectId]))!.n);
  }

  // 历史抽屉只取用户提问的短预览。正文、执行记录和其他成员的回复按跳转页读取。
  questions(query: string, page: number) {
    if (!this.exists) return { items: [], more: false };
    const search = query.trim();
    const rows = this.open().prepare(`SELECT m.rowid AS seq, m.created_at AS ts,
      substr(m.text, max(1, instr(lower(m.text),lower(?))-48), 240) AS preview
      FROM messages m WHERE NOT EXISTS(SELECT 1 FROM calls c WHERE c.id=m.id)
      AND NOT EXISTS(SELECT 1 FROM group_message_data d WHERE d.id=m.id AND d.local_run IS NOT NULL)
      AND instr(lower(m.text),lower(?))>0 ORDER BY m.rowid DESC LIMIT ? OFFSET ?`)
      .all(search, search, batchSize + 1, page * batchSize);
    return { more: rows.length > batchSize, items: rows.slice(0, batchSize).map(row => ({
      id: Number(row.seq), timestamp: Number(row.ts), text: String(row.preview),
    })) };
  }

  questionPage(sequence: number) {
    if (!this.exists) return 0;
    const count = this.open().prepare("SELECT count(*) AS n FROM messages WHERE rowid>?").get(sequence);
    return Math.floor(Number(count?.n ?? 0) / batchSize);
  }

  room(page: number): SquadPage<SquadMessage> {
    if (!this.exists) return { items: [], more: false };
    const db = this.open();
    const rows = db.prepare("SELECT rowid AS seq, * FROM messages ORDER BY rowid DESC LIMIT ? OFFSET ?").all(batchSize + 1, page * batchSize);
    const items: SquadMessage[] = rows.slice(0, batchSize).reverse().map(row => ({
      id: String(row.id), sequence: Number(row.seq), text: String(row.text), createdAt: Number(row.created_at), receipts: [],
    }));
    if (items.length) {
      this.ledger.annotate(items);
      const byId = new Map(items.map(item => [item.id, item]));
      const results = db.prepare(`SELECT ${summary} FROM assignments WHERE json_extract(source,'$.messageId')
        IN (${items.map(() => "?").join(",")}) ORDER BY rowid`).all(...byId.keys());
      for (const row of results) {
        const item = receipt(row);
        if (item.source.kind === "group") byId.get(item.source.messageId)?.receipts.push(item);
      }
    }
    const activeTurn = page === 0 && !items.some(item => item.turn?.status === "running") ? this.ledger.activeTurn() : undefined;
    return { items, more: rows.length > batchSize, ...(activeTurn ? { activeTurn } : {}) };
  }

  tasks(page: number, filter: SquadFilter | boolean, search = ""): SquadPage<SquadReceipt> {
    if (!this.exists) return { items: [], more: false };
    const condition = typeof filter === "boolean" ? filter ? `status='delivered' OR (${attention})` : "1" : filters[filter];
    const needle = search.trim();
    const match = needle ? "AND (instr(lower(brief),lower(?))>0 OR instr(lower(origin),lower(?))>0)" : "";
    const rows = this.open().prepare(`SELECT ${summary} FROM assignments WHERE (${condition}) ${match}
      ORDER BY updated_at DESC, rowid DESC LIMIT ? OFFSET ?`).all(...(needle ? [needle, needle] : []), batchSize + 1, page * batchSize);
    return { items: rows.slice(0, batchSize).map(receipt), more: rows.length > batchSize };
  }

  async receipts(project: SquadProject): Promise<SquadReceipt[]> {
    if (!this.exists) return [];
    const rows = this.open().prepare(`SELECT ${summary} FROM assignments WHERE ${projectMatch} AND detached=0 ORDER BY rowid`)
      .all(project.projectId, project.sessionId);
    if (!rows.length) return [];
    const branch = await this.branch(project);
    if (!branch) return [];
    return rows.map(receipt).filter(item => item.source.kind === "project" && branch.prompts.has(item.source.entryId));
  }

  private read(id: string) {
    return this.exists ? this.open().prepare(`SELECT *,updated_at AS updatedAt, ${extra} FROM assignments WHERE id=?`).get(id) : undefined;
  }

  async detail(id: string): Promise<SquadTask | null> {
    const row = this.read(id);
    if (!row) return null;
    const item = receipt(row);
    const linked = item.source.kind !== "project" || !row.detached &&
      !!(await this.branch(item.source))?.prompts.has(item.source.entryId);
    const groupPage = item.source.kind === "group" ? Math.floor(Number(this.open().prepare(
      "SELECT count(*) AS n FROM messages WHERE rowid > (SELECT rowid FROM messages WHERE id=?)"
    ).get(item.source.messageId)!.n) / batchSize) : undefined;
    const changes = this.changes(id);
    return { ...item, linked, groupPage, criteria: String(row.criteria), changes, reusable: this.reusable(item, changes) };
  }

  private changes(id: string): SquadTask["changes"] {
    return this.open().prepare(`SELECT json_remove(data,'$.previous') AS change FROM revision_data
      WHERE task_id=? ORDER BY version`).all(id).map(item => JSON.parse(String(item.change)) as SquadTask["changes"][number]);
  }
  private reusable(item: SquadReceipt, changes: SquadTask["changes"]) {
    const prior = changes.at(-1);
    const current = this.ledger.reusable(item.id, item.runId);
    const parts = { ...(!current.plan ? prior?.kept : undefined), ...current.parts };
    const plan = current.plan ?? prior?.planId;
    const workers = current.roles.slice(1);
    return {
      plan, parts, roles: current.roles, members: Object.fromEntries(current.members.map(member => [member.role, member.name])),
      draft: plan && workers[0] && workers.every(role => parts[role]) ? parts[workers[0]] : undefined,
    };
  }
  revisions(id: string, page: number): SquadPage<SquadRevision> {
    const rows = this.exists ? this.open().prepare(`SELECT data FROM revision_data
      WHERE task_id=? ORDER BY version DESC LIMIT 6 OFFSET ?`).all(id, page * 5) : [];
    return { items: rows.slice(0, 5).map(row => JSON.parse(String(row.data)) as SquadRevision), more: rows.length > 5 };
  }

  // 删除不会把交付改投给同名会话。即使日后重新导入同一份会话，原委派也保持断开。
  detach(projectId: string, sessionId?: string) {
    if (!this.exists) return;
    const filter = sessionId ? projectMatch : "json_extract(source,'$.projectId')=?";
    const changed = this.ledger.transaction(db => {
      const changed = db.prepare(`UPDATE assignments SET detached=1 WHERE ${filter} AND detached=0`)
        .run(...(sessionId ? [projectId, sessionId] : [projectId])).changes;
      if (changed) db.prepare(`UPDATE runs SET status='paused',problem='source',ended=? WHERE status='running'
        AND task_id IN (SELECT id FROM assignments WHERE detached=1)`).run(Date.now());
      return changed;
    });
    if (changed) this.notify({ kind: "source", projectId, sessionId });
  }

  async commit(input: unknown) {
    const command = squadCommand.parse(input);
    const { id } = command;
    if (command.kind === "message") {
      const db = this.open();
      const added = db.prepare("INSERT OR IGNORE INTO messages VALUES(?,?,?)").run(id, command.text, Date.now()).changes;
      if (added) this.notify({ kind: "message" });
      else if (db.prepare("SELECT text FROM messages WHERE id=?").get(id)?.text !== command.text) throw Error("SQUAD_CONFLICT");
      return;
    }
    if (command.kind === "create") {
      const { source, brief, criteria } = command;
      let origin = "";
      if (source.kind === "project") {
        const branch = await this.branch(source);
        if (!branch?.prompts.has(source.entryId)) throw Error("SQUAD_SOURCE");
        origin = branch.label;
      } else if (source.kind === "group" && (!this.exists ||
        !this.open().prepare("SELECT 1 FROM messages WHERE id=?").get(source.messageId))) throw Error("SQUAD_SOURCE");
      const encoded = JSON.stringify(source);
      const added = this.open().prepare(`INSERT OR IGNORE INTO assignments
        (id,source,origin,brief,criteria,status,updated_at) VALUES (?,?,?,?,?,'open',?)`)
        .run(id, encoded, origin, brief, criteria, Date.now()).changes;
      if (added) this.notify({ kind: "task", id, source });
      else {
        const saved = this.read(id);
        if (saved?.source !== encoded || saved.brief !== brief || saved.criteria !== criteria) throw Error("SQUAD_CONFLICT");
      }
      return;
    }

    const row = this.read(id);
    if (!row) throw Error("SQUAD_CONFLICT");
    const source = JSON.parse(String(row.source)) as SquadSource;
    if (command.kind === "revise") {
      const existing = this.open().prepare("SELECT task_id,version,data FROM revision_data WHERE request_id=?").get(command.requestId);
      if (existing) {
        const saved = JSON.parse(String(existing.data)) as SquadRevision;
        if (existing.task_id === id && existing.version === command.revision + 1 &&
          saved.note === command.note && saved.scope === command.scope && saved.from === command.from &&
          !!saved.reference === !!command.reference && saved.question?.id === command.questionId &&
          (saved.scope !== "output" || JSON.stringify(Object.keys(saved.kept ?? {}).sort()) === JSON.stringify([...(command.preserve ?? [])].sort()))) return;
        throw Error("SQUAD_CONFLICT");
      }
      if (row.detached || source.kind === "project" && !(await this.branch(source))?.prompts.has(source.entryId)) {
        throw Error("SQUAD_SOURCE");
      }
      this.ledger.transaction(db => {
        const latest = this.read(id)!;
        const item = receipt(latest);
        if (item.status !== command.status || item.revision !== command.revision || item.runId !== command.runId ||
          item.question?.id !== command.questionId || latest.detached) throw Error("SQUAD_CONFLICT");
        const changes = this.changes(id);
        const usable = this.reusable(item, changes);
        const keepPlan = command.scope !== "all", keepOutput = command.scope === "review";
        if (keepPlan && !usable.plan || keepOutput && !usable.draft || command.reference && !item.result) throw Error("SQUAD_CONFLICT");
        const preserved = command.preserve ?? [];
        if (preserved.length && (command.scope !== "output" || preserved.some(role => !usable.parts[role]) ||
          preserved.length >= usable.roles.length - 1 || new Set(preserved).size !== preserved.length)) throw Error("SQUAD_CONFLICT");
        const snapshot: SquadRevision = {
          revision: item.revision + 1, createdAt: Date.now(), note: command.note, scope: command.scope,
          previous: item.result, previousStatus: item.status, from: command.from, question: item.question,
          reference: command.reference,
          planId: keepPlan ? usable.plan : undefined, draftId: keepOutput ? usable.draft : undefined,
          kept: keepOutput ? usable.parts : Object.fromEntries(preserved.map(role => [role, usable.parts[role]])),
        };
        if (item.runId) this.ledger.finish(item.runId, "superseded");
        db.prepare("INSERT INTO revisions VALUES(?,?,?,?,?)").run(id, snapshot.revision, snapshot.note, snapshot.scope, snapshot.createdAt);
        db.prepare("INSERT INTO revision_data VALUES(?,?,?,?)").run(id, snapshot.revision, command.requestId, JSON.stringify(snapshot));
        db.prepare("UPDATE assignments SET status='open',result=NULL,updated_at=? WHERE id=?").run(snapshot.createdAt, id);
      });
      this.notify({ kind: "task", id, source });
      return;
    }
    if (row.revision !== (command.revision ?? 1)) throw Error("SQUAD_CONFLICT");
    const status = command.kind === "accept" ? "accepted" : command.kind === "cancel" ? "cancelled" : "delivered";
    const result = command.kind === "deliver" ? command.result : null;
    const applied = (current: Record<string, unknown> | undefined) => !!current &&
      (current.status === status || status === "delivered" && current.status === "accepted") &&
      (result === null || current.result === result);
    if (applied(row)) return;
    if (command.kind === "deliver" && source.kind === "project" &&
      (row.detached || !(await this.branch(source))?.prompts.has(source.entryId))) throw Error("SQUAD_SOURCE");

    // 核对来源期间，另一窗口可能已经取消或交付。状态和结果须在同一条语句内更新。
    const changed = this.ledger.transaction(db => {
      const changed = db.prepare(`UPDATE assignments SET status=?,result=COALESCE(?,result),updated_at=?
        WHERE id=? AND status=? AND (detached=0 OR ?!='delivered') AND ${revisionSql}=?
        AND (?!='delivered' OR NOT EXISTS(SELECT 1 FROM runs WHERE task_id=? AND status='running'))`)
        .run(status, result, Date.now(), id, command.kind === "accept" ? "delivered" : "open",
          status, Number(row.revision), status, id).changes;
      if (changed && status === "cancelled") db.prepare(`UPDATE runs SET status='paused',problem='stopped',ended=?
        WHERE task_id=? AND status='running'`).run(Date.now(), id);
      return changed;
    });
    if (changed) this.notify({ kind: "task", id, source });
    else if (!applied(this.read(id))) throw Error("SQUAD_CONFLICT");
  }
}
