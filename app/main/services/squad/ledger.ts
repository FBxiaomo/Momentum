import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { GroupFile, SquadMessage } from "../../../shared/squad";
import { groupFailures, recentGroup, recentOperations } from "./group-history";
import type { SquadOptions, SquadProfile } from "../../../shared/squad-routing";
import { recentMetrics } from "./metrics";
import { outputFiles } from "./artifacts";
import {
  squadSpend, squadTeam, type SquadBudget, type SquadCall, type SquadEvidence, type SquadHistory,
  type SquadMember, type SquadProblem, type SquadRole, type SquadRun, type SquadSettings,
  type SquadTeam, type SquadUsage, type GroupAction, type GroupExecution, type GroupInterjection, type GroupPhase, type GroupTask,
  type GroupStrategy,
} from "../../../shared/squad-team";

export const squadSchema = `
  CREATE TABLE IF NOT EXISTS team(version TEXT PRIMARY KEY, config TEXT);
  CREATE TABLE IF NOT EXISTS revisions(
    task_id TEXT NOT NULL, version INTEGER NOT NULL, note TEXT NOT NULL, scope TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(task_id,version)
  );
  CREATE TABLE IF NOT EXISTS revision_data(
    task_id TEXT NOT NULL, version INTEGER NOT NULL, request_id TEXT UNIQUE NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY(task_id,version)
  );
  CREATE TABLE IF NOT EXISTS runs(
    id TEXT PRIMARY KEY, task_id TEXT, revision INTEGER NOT NULL, version TEXT NOT NULL, team TEXT NOT NULL,
    roles TEXT NOT NULL, quote TEXT, status TEXT NOT NULL, problem TEXT, started INTEGER NOT NULL, ended INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS single_active ON runs(COALESCE(task_id,'')) WHERE status='running';
  CREATE INDEX IF NOT EXISTS by_task ON runs(task_id,started DESC);
  CREATE TABLE IF NOT EXISTS group_execution(
    run_id TEXT PRIMARY KEY, workspace TEXT NOT NULL, mode TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS group_topics(
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, strategy TEXT, problem TEXT
  );
  CREATE TABLE IF NOT EXISTS group_tasks(
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, snapshot TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS group_notes(
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, delivery TEXT NOT NULL, quote TEXT, sent INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS group_topic_audiences(
    topic_id TEXT PRIMARY KEY REFERENCES group_notes(id) ON DELETE CASCADE, roles TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS notes_by_run ON group_notes(run_id);
  CREATE TABLE IF NOT EXISTS group_message_data(
    id TEXT PRIMARY KEY, local_run TEXT, files TEXT
  );
  CREATE INDEX IF NOT EXISTS group_local_run ON group_message_data(local_run);
  CREATE TABLE IF NOT EXISTS run_choices(
    run_id TEXT PRIMARY KEY, category TEXT NOT NULL, profile TEXT NOT NULL, method TEXT NOT NULL,
    mlin INTEGER NOT NULL, wechat TEXT, materials TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS by_category ON run_choices(category);
  CREATE TABLE IF NOT EXISTS calls(
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, role TEXT NOT NULL, entry TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS by_run ON calls(run_id);
  CREATE TABLE IF NOT EXISTS artifacts(
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, manifest TEXT NOT NULL, content TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS files_by_run ON artifacts(run_id);
`;
export const revisionSql = "coalesce((SELECT max(version) FROM revisions WHERE task_id=assignments.id),1)";
export const runSql = `(SELECT id FROM runs WHERE task_id=assignments.id AND revision=${revisionSql}
  ORDER BY rowid DESC LIMIT 1)`;
export const activitySql = `(SELECT status FROM runs WHERE id=${runSql})`;
export const questionSql = `(SELECT entry FROM calls WHERE run_id=${runSql}
  AND json_extract(entry,'$.step')='question' ORDER BY rowid DESC LIMIT 1)`;
type Row = Record<string, unknown>;
type RunRequest = Pick<SquadRun, "id" | "taskId" | "revision" | "roles"> & {
  version: string; text?: string; quote?: string; execution?: GroupExecution; strategy?: GroupStrategy;
  options?: SquadOptions; profile?: SquadProfile; materialNames?: string[];
};
type Output = Pick<SquadCall, "text" | "step" | "to" | "replyTo" | "verdict" | "responseModel" | "workers" | "truncated" | "contact">;
const decode = <T>(value: unknown): T => JSON.parse(String(value)) as T;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
function checkLimit(limit: SquadBudget, entries: SquadUsage[]) {
  const spend = squadSpend(entries);
  if (limit.usd !== null && spend.unknown) throw Error("SQUAD_UNPRICED");
  if (spend.tokens > limit.tokens || limit.usd !== null && spend.usd > limit.usd) throw Error("SQUAD_BUDGET");
}

export class SquadLedger {
  constructor(private readonly open: () => DatabaseSync, private readonly exists: () => boolean) {}

  transaction<T>(work: (db: DatabaseSync) => T): T {
    const db = this.open();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work(db);
      db.exec("COMMIT");
      return result;
    } catch (reason) { db.exec("ROLLBACK"); throw reason; }
  }
  settings(): SquadSettings {
    const row = this.exists() && this.open().prepare("SELECT * FROM team LIMIT 1").get();
    return row ? { version: String(row.version), team: row.config ? squadTeam.parse(decode(row.config)) : null }
      : { version: null, team: null };
  }
  configure(expected: string | null, config: SquadTeam | null) {
    this.transaction(db => {
      if (this.settings().version !== expected) throw Error("SQUAD_CONFLICT");
      db.exec("DELETE FROM team");
      db.prepare("INSERT INTO team VALUES(?,?)").run(randomUUID(), config ? JSON.stringify(config) : null);
      db.prepare("UPDATE runs SET status='paused',problem='model',ended=? WHERE status='running'").run(Date.now());
    });
  }
  recover() {
    if (this.exists()) this.transaction(db => {
      db.prepare("UPDATE runs SET status='paused',problem='uncertain',ended=? WHERE status='running'").run(Date.now());
      db.exec("UPDATE run_choices SET wechat='failed' WHERE wechat='pending'");
    });
  }
  team(version: string) {
    const config = this.settings();
    if (!config.team || version !== config.version) throw Error("SQUAD_MODEL");
    return config.team;
  }
  start(request: RunRequest) {
    return this.transaction(db => {
      const { id, taskId, revision, version, roles, text, quote } = request;
      const team = this.team(version);
      const previous = db.prepare("SELECT * FROM runs WHERE id=?").get(id);
      if (previous) {
        const execution = db.prepare("SELECT * FROM group_execution WHERE run_id=?").get(id);
        if (previous.task_id !== taskId || previous.version !== version || previous.revision !== revision ||
          this.strategy(id) !== request.strategy ||
          execution?.workspace !== request.execution?.workspace || execution?.mode !== request.execution?.mode ||
          previous.quote !== (quote ?? null) || !taskId && db.prepare("SELECT text FROM messages WHERE id=?").get(id)?.text !== text) {
          throw Error("SQUAD_CONFLICT");
        }
        return false;
      }
      if (db.prepare("SELECT 1 FROM runs WHERE task_id IS ? AND status='running'").get(taskId)) throw Error("SQUAD_BUSY");
      if (taskId) {
        if (!db.prepare(`SELECT id FROM assignments WHERE id=? AND status='open' AND detached=0 AND ${revisionSql}=?`)
          .get(taskId, revision)) throw Error("SQUAD_CONFLICT");
        db.prepare("UPDATE assignments SET updated_at=? WHERE id=?").run(Date.now(), taskId);
      } else {
        if (quote && !db.prepare("SELECT 1 FROM messages WHERE id=?").get(quote)) throw Error("SQUAD_SOURCE");
        if (!text || !db.prepare("INSERT OR IGNORE INTO messages VALUES(?,?,?)").run(id, text, Date.now()).changes) {
          throw Error("SQUAD_CONFLICT");
        }
      }
      db.prepare(`INSERT INTO runs(id,task_id,revision,version,team,roles,quote,status,started)
        VALUES(?,?,?,?,?,?,?,'running',?)`).run(id, taskId, revision, version, JSON.stringify(team), JSON.stringify(roles), quote ?? null, Date.now());
      if (request.execution) db.prepare("INSERT INTO group_execution VALUES(?,?,?)")
        .run(id, request.execution.workspace, request.execution.mode);
      if (request.strategy) db.prepare("INSERT INTO group_topics(id,run_id,strategy) VALUES(?,?,?)").run(id, id, request.strategy);
      if (request.options && request.profile) {
        const { options, profile } = request;
        db.prepare("INSERT INTO run_choices VALUES(?,?,?,?,?,?,?)").run(id, profile.type, JSON.stringify(profile),
          options.method, Number(options.mlin), options.wechat ? "pending" : null, JSON.stringify(request.materialNames ?? []));
      }
      return true;
    });
  }
  guard(id: string) {
    const row = this.open().prepare(`SELECT r.* FROM runs r JOIN team t ON t.version=r.version
      WHERE r.id=? AND r.status='running' AND (r.task_id IS NULL OR EXISTS(
        SELECT 1 FROM assignments WHERE assignments.id=r.task_id AND status='open' AND detached=0 AND ${revisionSql}=r.revision
      ))`).get(id);
    if (!row) throw Error("SQUAD_CONFLICT");
    return row;
  }
  interject(note: GroupInterjection) {
    return this.transaction(db => {
      const row = this.guard(note.runId);
      if (row.task_id) throw Error("SQUAD_CONFLICT");
      const previous = db.prepare("SELECT n.*,m.text FROM group_notes n JOIN messages m ON m.id=n.id WHERE n.id=?").get(note.id);
      if (previous) {
        if (previous.run_id !== note.runId || previous.text !== note.text || previous.delivery !== note.delivery ||
          previous.quote !== (note.quote ?? null)) throw Error("SQUAD_CONFLICT");
        return;
      }
      const quote = note.quote ? db.prepare("SELECT text FROM messages WHERE id=?").get(note.quote) : undefined;
      if (note.quote && !quote) throw Error("SQUAD_SOURCE");
      if (!db.prepare("INSERT OR IGNORE INTO messages VALUES(?,?,?)").run(note.id, note.text, Date.now()).changes) {
        throw Error("SQUAD_CONFLICT");
      }
      db.prepare("INSERT INTO group_notes(id,run_id,delivery,quote) VALUES(?,?,?,?)")
        .run(note.id, note.runId, note.delivery, note.quote ?? null);
      return { ...note, quoted: quote && String(quote.text) };
    });
  }
  sent(runId: string, ids: string[]) {
    if (!ids.length) return;
    this.guard(runId);
    this.open().prepare("UPDATE group_notes SET sent=1 WHERE run_id=? AND sent=0 AND id IN (SELECT value FROM json_each(?))")
      .run(runId, JSON.stringify(ids));
  }
  // 首位成员确认收到时才保存本话题的收件范围。排队时的 @全员 可能只指当时参与的子集。
  markTopicStarted(runId: string, topicId: string, roles: SquadRole[]) {
    this.transaction(db => {
      const run = this.guard(runId);
      const selected = decode<SquadRole[]>(run.roles).filter(role => roles.includes(role));
      if (run.task_id || !selected.length || selected.length !== roles.length) throw Error("SQUAD_MEMBER");
      const audience = JSON.stringify(selected);
      const note = db.prepare(`SELECT n.sent,a.roles FROM group_notes n
        LEFT JOIN group_topic_audiences a ON a.topic_id=n.id
        WHERE n.run_id=? AND n.id=? AND n.delivery='queue'`).get(runId, topicId);
      if (note?.sent === 1 && note.roles === audience) return;
      if (note?.sent !== 0) throw Error("SQUAD_CONFLICT");
      db.prepare("INSERT INTO group_topic_audiences(topic_id,roles) VALUES(?,?)").run(topicId, audience);
      db.prepare("UPDATE group_notes SET sent=1 WHERE id=?").run(topicId);
    });
  }
  applied(runId: string, ids: string[]) {
    if (!ids.length) return;
    this.guard(runId);
    this.open().prepare("UPDATE group_notes SET sent=2 WHERE run_id=? AND id IN (SELECT value FROM json_each(?))")
      .run(runId, JSON.stringify(ids));
  }
  // 本地回复不冒充模型发言，不进入模型计费和用户提问列表。
  localReply(runId: string, text: string, files?: GroupFile[]) {
    this.transaction(db => {
      if (this.guard(runId).task_id) throw Error("SQUAD_CONFLICT");
      const id = randomUUID();
      db.prepare("INSERT INTO messages VALUES(?,?,?)").run(id, text, Date.now());
      db.prepare("INSERT INTO group_message_data(id,local_run) VALUES(?,?)").run(id, runId);
      if (files?.length) this.attachFiles(id, files);
    });
  }
  attachFiles(messageId: string, files: GroupFile[]) {
    const db = this.open();
    const row = db.prepare(`SELECT e.workspace FROM messages m
      LEFT JOIN group_message_data d ON d.id=m.id LEFT JOIN calls c ON c.id=m.id LEFT JOIN group_notes n ON n.id=m.id
      JOIN group_execution e ON e.run_id=coalesce(d.local_run,c.run_id,n.run_id,m.id) WHERE m.id=?`).get(messageId);
    if (!row || files.some(file => file.workspace !== row.workspace)) throw Error("SQUAD_WORKSPACE");
    db.prepare(`INSERT INTO group_message_data(id,files) VALUES(?,?)
      ON CONFLICT(id) DO UPDATE SET files=excluded.files`).run(messageId, JSON.stringify(files));
  }
  actionFile(id: string) {
    const row = this.open().prepare(`SELECT c.entry, e.workspace FROM calls c JOIN group_execution e
      ON c.run_id=e.run_id WHERE c.id=?`).get(id.split(":")[0]!);
    if (!row) return;
    const action = decode<SquadCall>(row.entry).actions?.find(item => item.id === id);
    if (action?.state !== "ok" || !action.path || !["write", "edit", "read"].includes(action.tool)) return;
    return { workspace: String(row.workspace), path: action.path, bytes: 0, previewable: false };
  }

  files(messageId: string): GroupFile[] {
    const row = this.exists() && this.open().prepare("SELECT files FROM group_message_data WHERE id=?").get(messageId);
    return row && row.files ? decode<GroupFile[]>(row.files) : [];
  }
  activeTurn() {
    const row = this.open().prepare("SELECT id FROM runs WHERE task_id IS NULL AND status='running'").get();
    if (!row) return;
    const message: SquadMessage = { id: String(row.id), text: "", createdAt: 0, receipts: [] };
    this.annotate([message]);
    return message.turn;
  }
  selectRoles(id: string, roles: SquadRole[]) {
    this.transaction(db => {
      const row = this.guard(id);
      const allowed = decode<SquadRole[]>(row.roles);
      if (!row.task_id || roles[0] !== "lead" || roles.length < 2 ||
        JSON.stringify(allowed.filter(role => roles.includes(role))) !== JSON.stringify(roles)) throw Error("SQUAD_MEMBER");
      db.prepare("UPDATE runs SET roles=? WHERE id=?").run(JSON.stringify(roles), id);
    });
  }
  private costs(taskId: string | null, runId: string) {
    return this.open().prepare(`SELECT c.role, json_extract(c.entry,'$.usage') AS usage FROM calls c
      JOIN runs r ON c.run_id=r.id WHERE ${taskId ? "r.task_id=?" : "r.id=?"}`).all(taskId ?? runId)
      .map(row => ({ role: row.role as SquadRole, usage: decode<SquadUsage>(row.usage) }));
  }
  private check(row: Row, additions: { role: SquadRole; usage: SquadUsage }[]) {
    if (!row.task_id) return;
    const team = decode<SquadTeam>(row.team);
    const rows = [...this.costs(row.task_id as string | null, String(row.id)), ...additions];
    checkLimit(team.budget, rows.map(item => item.usage));
    for (const member of team.members) {
      checkLimit(member.budget, rows.filter(item => item.role === member.role).map(item => item.usage));
    }
  }
  // 预留作为一条未结算用量入账。异常退出或断线后不把已外发的尝试当成免费。
  reserve(runId: string, call: SquadCall, hold?: { role: SquadRole; usage: SquadUsage }) {
    this.transaction(db => {
      const row = this.guard(runId);
      this.check(row, [{ role: call.role, usage: call.usage! }, ...hold ? [hold] : []]);
      db.prepare("INSERT INTO calls VALUES(?,?,?,?)").run(call.id, runId, call.role, JSON.stringify(call));
    });
  }
  settle(runId: string, call: SquadCall, usage: SquadUsage) {
    const db = this.open();
    this.guard(runId);
    db.prepare("UPDATE calls SET entry=? WHERE id=? AND run_id=? AND json_extract(entry,'$.endedAt') IS NULL")
      .run(JSON.stringify({ ...call, usage, endedAt: Date.now() }), call.id, runId);
    this.check(this.guard(runId), []);
  }
  // 仅记录本机工具的动作摘要。停止、断线或崩溃后仍能核对哪些操作已经执行。
  progress(runId: string, call: SquadCall) {
    const db = this.open();
    this.guard(runId);
    db.prepare("UPDATE calls SET entry=? WHERE id=? AND run_id=? AND json_extract(entry,'$.endedAt') IS NULL")
      .run(JSON.stringify(call), call.id, runId);
  }
  // 失败只记分类和已有操作，原始供应商异常、请求体和凭据不落库。消息与失败记录原子写入。
  failCall(runId: string, callId: string, problem: SquadProblem, reason?: string, observed?: SquadUsage) {
    return this.transaction(db => {
      if (this.guard(runId).task_id) throw Error("SQUAD_CONFLICT");
      const row = db.prepare("SELECT entry FROM calls WHERE id=? AND run_id=?").get(callId, runId);
      if (!row) throw Error("SQUAD_CONFLICT");
      const call = decode<SquadCall>(row.entry);
      if (call.text !== undefined) throw Error("SQUAD_CONFLICT");
      if (call.problem) return call;
      call.problem = problem;
      if (observed && call.endedAt === undefined) call.usage = observed;
      if (reason && /^[a-z_]{1,48}$/u.test(reason)) call.reason = reason;
      call.endedAt ??= Date.now();
      db.prepare("UPDATE calls SET entry=? WHERE id=?").run(JSON.stringify(call), callId);
      db.prepare("INSERT INTO messages VALUES(?,?,?)").run(callId, "", Date.now());
      return call;
    });
  }
  // 用户抢占阶段时旧回合可能已写入文件。保留所有已知动作和实际用量，不把主动停止归为成员故障。
  // 点击停止可能先关闭 runs，故只允许结算该群聊中尚未完成的单次调用，不再授予任何工具权限。
  interruptCall(runId: string, callId: string, usage: SquadUsage) {
    return this.transaction(db => {
      const row = db.prepare(`SELECT c.entry FROM calls c JOIN runs r ON c.run_id=r.id
        WHERE r.task_id IS NULL AND c.id=? AND r.id=?`).get(callId, runId);
      if (!row) throw Error("SQUAD_CONFLICT");
      const call = decode<SquadCall>(row.entry);
      if (call.endedAt !== undefined) return;
      call.endedAt = Date.now();
      call.reason = "interrupted";
      call.usage = usage;
      db.prepare("UPDATE calls SET entry=? WHERE id=?").run(JSON.stringify(call), callId);
      if (call.actions?.length) db.prepare("INSERT INTO messages VALUES(?,?,?)").run(callId, "", call.endedAt);
      return call;
    });
  }
  record(runId: string, id: string, output: Output): SquadCall {
    return this.transaction(db => {
      const row = this.guard(runId);
      const entry = db.prepare("SELECT entry FROM calls WHERE id=? AND run_id=?").get(id, runId);
      const partial = !row.task_id && output.step === "chat" && output.truncated;
      if (!entry || output.text === undefined || !output.text && !partial) throw Error("SQUAD_CONFLICT");
      const saved = decode<SquadCall>(entry.entry);
      if (!saved.endedAt || saved.text !== undefined || saved.problem) throw Error("SQUAD_CONFLICT");
      const call = { ...saved, ...output };
      db.prepare("UPDATE calls SET entry=? WHERE id=?").run(JSON.stringify(call), id);
      if (!row.task_id) db.prepare("INSERT INTO messages VALUES(?,?,?)").run(id, output.text, Date.now());
      return call;
    });
  }
  finish(id: string, problem?: SquadProblem) {
    if (!this.exists()) return false;
    return !!this.open().prepare(`UPDATE runs SET status=?,problem=?,ended=? WHERE id=? AND status='running'`)
      .run(problem ? "paused" : "done", problem ?? null, Date.now(), id).changes;
  }
  // 只写入宿主拥有的不可变文本快照。产物、回流记录和运行状态在同一事务内提交。
  deliver(id: string, files: { author: SquadRole; callId: string; name: string; content: string }[], result: string) {
    this.transaction(db => {
      const row = this.guard(id);
      if (!row.task_id || !files.length) throw Error("SQUAD_CONFLICT");
      const insert = db.prepare("INSERT INTO artifacts VALUES(?,?,?,?)");
      const original = db.prepare(`SELECT r.team,r.revision FROM calls c JOIN runs r ON c.run_id=r.id
        WHERE c.id=? AND c.role=? AND r.task_id=? AND json_extract(c.entry,'$.step')='produce'`);
      const previous = db.prepare(`SELECT a.id,r.revision FROM runs r JOIN artifacts a ON a.run_id=r.id
        WHERE r.task_id=? AND r.status='done' AND r.revision<? AND json_extract(a.manifest,'$.author')=?
        AND json_extract(a.manifest,'$.name')=? ORDER BY r.revision DESC LIMIT 1`);
      for (const file of files) {
        const source = original.get(file.callId, file.author, String(row.task_id));
        const author = source && decode<SquadTeam>(source.team).members.find(member => member.role === file.author);
        if (!source || !author) throw Error("SQUAD_CONFLICT");
        const prior = previous.get(String(row.task_id), Number(row.revision), file.author, file.name);
        const manifest: SquadEvidence = {
          id: randomUUID(), name: file.name, sha256: hash(file.content), bytes: Buffer.byteLength(file.content),
          author: file.author, callId: file.callId,
          owner: { name: author.name, provider: author.provider, model: author.model, revision: Number(source.revision) },
          previous: prior ? { id: String(prior.id), revision: Number(prior.revision) } : undefined,
        };
        insert.run(manifest.id, id, JSON.stringify(manifest), file.content);
      }
      if (!db.prepare(`UPDATE assignments SET status='delivered',result=?,updated_at=?
        WHERE id=? AND status='open' AND detached=0 AND ${revisionSql}=?`)
        .run(result, Date.now(), String(row.task_id), Number(row.revision)).changes || !this.finish(id)) throw Error("SQUAD_CONFLICT");
    });
  }
  artifact(id: string) {
    const row = this.open().prepare("SELECT * FROM artifacts WHERE id=?").get(id);
    if (!row) throw Error("SQUAD_CONFLICT");
    const file = decode<SquadEvidence>(row.manifest);
    const content = String(row.content);
    if (file.id !== id || file.bytes !== Buffer.byteLength(content) || file.sha256 !== hash(content)) throw Error("SQUAD_CONFLICT");
    return { file, content };
  }
  saveTasks(id: string, tasks: readonly GroupTask[]) {
    this.open().prepare(`INSERT INTO group_tasks(run_id,snapshot)
      SELECT id,? FROM runs WHERE id=? AND task_id IS NULL AND status='running'
      ON CONFLICT(run_id) DO UPDATE SET snapshot=excluded.snapshot`).run(JSON.stringify(tasks), id);
  }
  private tasks(row: Row) {
    if (row.task_id != null) return;
    const saved = this.open().prepare("SELECT snapshot FROM group_tasks WHERE run_id=?").get(String(row.id));
    if (!saved) return;
    const tasks = decode<GroupTask[]>(saved.snapshot);
    // A crash or stop can leave a snapshot between two dispatches. Never show a stale live writer.
    if (row.status !== "running") for (const item of tasks) {
      if (item.status === "running" || item.status === "queued" || item.reason === "choice") {
        item.status = "cancelled";
        item.reason = undefined;
      }
    }
    return tasks;
  }
  private strategy(id: string) {
    return this.open().prepare("SELECT strategy FROM group_topics WHERE id=?").get(id)?.strategy as GroupStrategy | undefined;
  }
  recordTopic(runId: string, topicId: string, problem: SquadProblem) {
    this.guard(runId);
    this.open().prepare(`INSERT INTO group_topics(id,run_id,problem) VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET problem=excluded.problem WHERE run_id=excluded.run_id`)
      .run(topicId, runId, problem);
  }
  private unpack(row: Row): SquadRun {
    const db = this.open();
    const id = String(row.id);
    const choice = db.prepare("SELECT * FROM run_choices WHERE run_id=?").get(id);
    return { id, taskId: row.task_id as string | null, revision: Number(row.revision), tasks: this.tasks(row),
      strategy: !row.task_id ? this.strategy(id) : undefined,
      ...(choice ? { method: choice.method as SquadRun["method"], profile: decode<SquadProfile>(choice.profile),
        mlin: !!choice.mlin, wechat: choice.wechat as SquadRun["wechat"], materialNames: decode<string[]>(choice.materials) } : {}),
      team: decode(row.team), roles: decode(row.roles), status: row.status as SquadRun["status"],
      problem: row.problem as SquadProblem | undefined, startedAt: Number(row.started), endedAt: Number(row.ended) || undefined,
      calls: db.prepare("SELECT entry FROM calls WHERE run_id=? ORDER BY rowid").all(id).map(item => decode<SquadCall>(item.entry)),
      files: db.prepare("SELECT manifest FROM artifacts WHERE run_id=? ORDER BY rowid").all(id).map(item => decode<SquadEvidence>(item.manifest)) };
  }
  metrics(profile: SquadProfile) { return this.exists() ? recentMetrics(this.open(), profile) : []; }
  mlinPending() {
    return this.exists() ? Number(this.open().prepare(`SELECT count(*) AS n FROM assignments
      JOIN run_choices ch ON ch.run_id=${runSql} WHERE ch.mlin=1 AND assignments.detached=0 AND
      (assignments.status='delivered' OR assignments.status='open' AND ${activitySql}='paused')`).get()!.n) : 0;
  }
  completeNotice(runId: string, sent: boolean) {
    this.open().prepare("UPDATE run_choices SET wechat=? WHERE run_id=? AND wechat='pending'").run(sent ? "sent" : "failed", runId);
  }
  peer(taskId: string, id?: string) {
    if (!id) return undefined;
    const row = this.open().prepare(`SELECT c.entry FROM calls c JOIN runs r ON r.id=c.run_id
      WHERE c.id=? AND r.task_id=?`).get(id, taskId);
    if (!row) throw Error("SQUAD_CONFLICT");
    const call = decode<SquadCall>(row.entry);
    if (!call.text || !call.endedAt) throw Error("SQUAD_CONFLICT");
    return call;
  }
  reusable(taskId: string, runId?: string | null) {
    const db = this.open();
    const row = runId ? db.prepare("SELECT roles,team FROM runs WHERE id=? AND task_id=?").get(runId, taskId)
      : db.prepare("SELECT roles,team FROM runs WHERE task_id=? ORDER BY rowid DESC LIMIT 1").get(taskId);
    const roles = row ? decode<SquadRole[]>(row.roles) : [];
    const members = row ? decode<SquadTeam>(row.team).members : [];
    const parts: Partial<Record<SquadRole, string>> = {};
    let plan: string | undefined;
    if (runId && roles.length > 1) {
      const rows = db.prepare(`SELECT entry FROM calls WHERE run_id=? AND json_extract(entry,'$.step') IN ('plan','produce')`).all(runId);
      for (const item of rows) {
        const call = decode<SquadCall>(item.entry);
        if (!call.text || !call.endedAt) continue;
        if (call.step === "plan") plan = call.id;
        else {
          try { outputFiles(call); parts[call.role] = call.id; }
          catch { /* 格式错误的产出只供审计，不能复用。 */ }
        }
      }
    }
    return { roles, members, plan, parts };
  }
  history(id: string, page: number): SquadHistory {
    const count = 5;
    const rows = this.exists() ? this.open().prepare("SELECT * FROM runs WHERE task_id=? ORDER BY rowid DESC LIMIT ? OFFSET ?")
      .all(id, count + 1, page * count) : [];
    const group = !rows.length && page === 0 && this.exists()
      ? this.open().prepare("SELECT * FROM runs WHERE task_id IS NULL AND id=?").get(id) : undefined;
    if (group) rows.push(group);
    const costs = group ? this.costs(null, id) : rows.length ? this.costs(id, "") : [];
    const byRole: SquadHistory["byRole"] = {};
    for (const role of new Set(costs.map(item => item.role))) byRole[role] = squadSpend(costs.filter(c => c.role === role).map(c => c.usage));
    return { runs: rows.slice(0, count).map(row => this.unpack(row)), more: rows.length > count,
      spent: squadSpend(costs.map(item => item.usage)), byRole };
  }
  // 未指定成员的结果只供本机路由与查找交付物，不能作为跨模型消息传递。
  recentGroup(workspace?: string, member?: SquadMember) {
    return this.exists() ? recentGroup(this.open(), workspace, member) : [];
  }
  context(member: SquadMember, runId: string, version: string, quote?: string) {
    const db = this.open();
    const current = db.prepare("SELECT workspace FROM group_execution WHERE run_id=?").get(runId);
    if (!this.team(version).members.some(item => item.route === member.route && item.role === member.role)) throw Error("SQUAD_MODEL");
    const history = this.recentGroup(current?.workspace as string | undefined, member).reverse().map(row => ({
      id: row.id, text: row.text, reply: row.reply, answer: row.answer, incomplete: row.incomplete,
      problem: row.problem, operations: row.incomplete && row.actions.length ? recentOperations(row.actions)
        .map(({ tool, state, label }) => ({ tool, state, label })) : undefined,
    }));
    const selected = quote ? db.prepare("SELECT id, text FROM messages WHERE id=?").get(quote) : undefined;
    return { history, selected };
  }
  annotate(messages: SquadMessage[]) {
    if (!messages.length) return;
    const db = this.open();
    const map = new Map(messages.map(item => [item.id, item]));
    const keys = [...map.keys()];
    const params = keys.map(() => "?").join(",");
    const metadata = db.prepare(`SELECT * FROM group_message_data WHERE id IN (${params})`).all(...keys);
    for (const row of metadata) {
      const message = map.get(String(row.id))!;
      if (row.local_run) { message.local = true; message.groupRunId = String(row.local_run); }
      if (row.files) message.files = decode<GroupFile[]>(row.files);
    }
    const notes = db.prepare(`SELECT n.id,n.run_id,n.delivery,n.sent,r.status,substr(q.text,1,140) AS quoted
      FROM group_notes n JOIN runs r ON r.id=n.run_id LEFT JOIN messages q ON q.id=n.quote WHERE n.id IN (${params})`).all(...keys);
    for (const note of notes) {
      const message = map.get(String(note.id))!;
      message.groupRunId = String(note.run_id);
      message.interjection = { delivery: note.delivery as GroupInterjection["delivery"],
        status: note.sent === 2 ? "applied" : note.sent ? "sent" : note.status === "running" ? "pending" : "cancelled" };
      if (note.quoted) message.quote = String(note.quoted);
    }
    const rows = db.prepare(`SELECT r.*, e.workspace, e.mode, s.strategy, substr(q.text,1,140) AS quoted,
      (SELECT g.id FROM runs g LEFT JOIN group_execution x ON x.run_id=g.id
       WHERE g.id=r.quote AND g.task_id IS NULL AND x.workspace IS e.workspace) AS quoted_goal FROM runs r
      LEFT JOIN messages q ON q.id=r.quote LEFT JOIN group_execution e ON e.run_id=r.id
      LEFT JOIN group_topics s ON s.id=r.id
      WHERE r.task_id IS NULL AND r.id IN (${params})`).all(...keys);
    for (const row of rows) {
      const id = String(row.id);
      const message = map.get(id)!;
      const team = decode<SquadTeam>(row.team);
      const roles = decode<SquadRole[]>(row.roles);
      const audience = roles.flatMap(role => {
        const person = team.members.find(item => item.role === role);
        return person ? [{ name: person.name, route: person.route }] : [];
      });
      message.quote = row.quoted ? String(row.quoted) : undefined;
      message.groupRunId = id;
      message.turn = {
        strategy: row.strategy as GroupStrategy || undefined,
        startedAt: Number(row.started), endedAt: Number(row.ended) || undefined,
        tasks: this.tasks(row),
        quotedGoalId: row.quoted_goal ? String(row.quoted_goal) : undefined,
        id, status: row.status as SquadRun["status"], problem: row.problem ? row.problem as SquadProblem : undefined,
        audience, names: audience.map(person => person.name),
        workspace: row.workspace ? String(row.workspace) : undefined,
        mode: row.mode as GroupExecution["mode"] | undefined,
        spent: squadSpend(this.costs(null, id).map(item => item.usage)),
      };
      if (row.problem === "truncated") {
        message.turn.hasTruncatedReply = !!db.prepare(
          "SELECT 1 FROM calls WHERE run_id=? AND json_extract(entry,'$.truncated')=1 LIMIT 1").get(id);
      }
      const unfinished = db.prepare(`SELECT entry FROM calls WHERE run_id=? AND json_extract(entry, '$.text') IS NULL
        AND json_extract(entry,'$.reason') IS NOT 'interrupted' ORDER BY rowid`)
        .all(id).map(entry => decode<SquadCall>(entry.entry));
      const failures = groupFailures(team, unfinished, message.turn.problem);
      for (const failure of failures) {
        if (!failure.persisted && failure.questionId) {
          const question = db.prepare("SELECT text FROM messages WHERE id=?").get(failure.questionId);
          if (question) failure.original = String(question.text);
        }
      }
      if (failures.length) message.turn.failures = failures;
      if (row.status === "paused" && row.workspace) message.turn.interruptedActions = unfinished.flatMap(call => call.actions ?? []);
    }
    const failed = db.prepare(`SELECT c.entry,r.id,r.team,e.workspace,e.mode,q.text FROM calls c
      JOIN runs r ON r.id=c.run_id LEFT JOIN group_execution e ON e.run_id=r.id
      JOIN messages q ON q.id=coalesce(json_extract(c.entry,'$.topicId'),r.id)
      WHERE r.task_id IS NULL AND c.id IN (${params}) AND json_extract(c.entry,'$.problem') IS NOT NULL`).all(...keys);
    for (const row of failed) {
      const call = decode<SquadCall>(row.entry);
      const team = decode<SquadTeam>(row.team);
      const [failure] = groupFailures(team, [call]);
      const member = team.members.find(item => item.role === call.role);
      if (!failure || !member) continue;
      const message = map.get(call.id)!;
      message.local = true;
      message.groupRunId = String(row.id);
      message.failure = { ...failure, runId: String(row.id), questionId: call.topicId ?? String(row.id), original: String(row.text), route: member.route,
        workspace: row.workspace as string || undefined, mode: row.mode as GroupExecution["mode"] || undefined };
    }
    const speakers = db.prepare(`SELECT c.id, c.run_id, c.role, r.team, json_extract(c.entry,'$.responseModel') AS actual,
      parent.role AS respondent, original.rowid AS origin,
      json_extract(c.entry,'$.reason') AS reason,
      json_extract(c.entry,'$.contact') AS contact,
      json_extract(c.entry,'$.actions') AS actions, json_extract(c.entry,'$.modelName') AS modelName,
      json_extract(c.entry,'$.truncated') AS truncated, json_extract(c.entry,'$.phase') AS phase
      FROM calls c JOIN runs r ON r.id=c.run_id
      LEFT JOIN calls parent ON parent.id=json_extract(c.entry,'$.replyTo') AND parent.run_id=c.run_id AND parent.role<>c.role
      LEFT JOIN messages original ON original.id=parent.id
      WHERE r.task_id IS NULL AND c.id IN (${params})
      AND json_extract(c.entry,'$.problem') IS NULL`).all(...keys);
    for (const row of speakers) {
      map.get(String(row.id))!.groupRunId = String(row.run_id);
      const team = decode<SquadTeam>(row.team);
      const member = team.members.find(item => item.role === row.role);
      const respondent = row.origin && team.members.find(item => item.role === row.respondent);
      if (member) map.get(String(row.id))!.speaker = { name: member.name, role: member.role, provider: member.provider,
        inReplyTo: respondent ? { name: respondent.name, sequence: Number(row.origin) } : undefined,
        interrupted: row.reason === "interrupted" || undefined,
        contact: row.contact ? decode<SquadCall["contact"]>(row.contact) : undefined,
        model: member.model, responseModel: row.actual ? String(row.actual) : undefined,
        phase: row.phase as GroupPhase || undefined,
        modelName: row.modelName ? String(row.modelName) : undefined,
        truncated: row.truncated === 1 || undefined,
        actions: row.actions ? decode<GroupAction[]>(row.actions) : undefined };
    }
  }
}
