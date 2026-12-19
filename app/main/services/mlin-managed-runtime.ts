import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  MlinManagedAction, MlinManagedDecision, MlinManagedRun, MlinManagedStatus,
} from "../../shared/mlin-managed-runtime";

interface Options {
  execute(action: MlinManagedAction): Promise<string>;
  isCurrent(action: MlinManagedAction): boolean;
  now?: () => number;
}
interface Entry {
  action: MlinManagedAction;
  revision: number;
  status: MlinManagedStatus;
  summary?: string;
}
const preDispatch = new Set<MlinManagedStatus>(["scheduled", "waiting_approval", "approved", "paused"]);
const decisionStatus: Record<MlinManagedDecision, MlinManagedStatus> = {
  approve: "approved", reject: "rejected", pause: "paused", resume: "waiting_approval",
};

export class MlinManagedRuntime {
  private db?: DatabaseSync;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private active = false;
  private pendingWake = false;
  private readonly now: () => number;
  constructor(private readonly dbFile: string, private readonly options: Options) {
    this.now = options.now ?? Date.now;
  }

  private open(): DatabaseSync {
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
        CREATE TABLE IF NOT EXISTS mlin_managed_runs (
          id TEXT NOT NULL PRIMARY KEY, schedule_id TEXT NOT NULL, due_at INTEGER NOT NULL,
          snapshot TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL,
          summary TEXT, UNIQUE(schedule_id,due_at)
        );
        CREATE INDEX IF NOT EXISTS mlin_managed_ready ON mlin_managed_runs(status,due_at,id);
        CREATE TABLE IF NOT EXISTS mlin_managed_history (
          run_id TEXT NOT NULL REFERENCES mlin_managed_runs(id),
          revision INTEGER NOT NULL, at_ms INTEGER NOT NULL, status TEXT NOT NULL,
          PRIMARY KEY(run_id, revision)
        );
        COMMIT;
      `);
    } catch (error) { db.close(); throw error; }
    this.db = db;
    return db;
  }

  private transaction<T>(fn: (db: DatabaseSync) => T): T {
    const db = this.open();
    db.exec("BEGIN IMMEDIATE");
    try { const result = fn(db); db.exec("COMMIT"); return result; }
    catch (error) { if (db.isTransaction) db.exec("ROLLBACK"); throw error; }
  }

  private entry(row: Record<string, unknown>): Entry {
    return { action: JSON.parse(String(row.snapshot)) as MlinManagedAction, revision: Number(row.revision),
      status: row.status as MlinManagedStatus, summary: typeof row.summary === "string" ? row.summary : undefined };
  }
  private current(action: MlinManagedAction): boolean {
    try { return this.options.isCurrent({ ...action }) === true; } catch { return false; }
  }
  private move(db: DatabaseSync, entry: Entry, status: MlinManagedStatus, summary?: string): void {
    const revision = entry.revision + 1;
    const result = db.prepare("UPDATE mlin_managed_runs SET status=?,revision=?,summary=? WHERE id=? AND revision=? AND status=?")
      .run(status, revision, summary ?? null, entry.action.id, entry.revision, entry.status);
    if (Number(result.changes) !== 1) throw new Error("Stale managed occurrence");
    db.prepare("INSERT INTO mlin_managed_history VALUES(?,?,?,?)").run(entry.action.id, revision, this.now(), status);
  }

  enqueue(action: MlinManagedAction): void {
    if (!action || ![action.id,action.scheduleId,action.fingerprint,action.title,action.prompt,action.targetLabel]
      .every(field => typeof field === "string" && field.trim().length > 0) || !Number.isSafeInteger(action.dueAt)) {
      throw new Error("Invalid managed occurrence");
    }
    const { id, scheduleId, fingerprint, title, prompt, targetLabel, dueAt } = action;
    const snapshot: MlinManagedAction = { id, scheduleId, fingerprint, title, prompt, targetLabel, dueAt };
    this.transaction(db => {
      const status = dueAt <= this.now() ? "waiting_approval" : "scheduled";
      const result = db.prepare("INSERT INTO mlin_managed_runs(id,schedule_id,due_at,snapshot,revision,status) VALUES(?,?,?,?,1,?) ON CONFLICT DO NOTHING")
        .run(id,scheduleId,dueAt,JSON.stringify(snapshot),status);
      if (Number(result.changes) === 1) db.prepare("INSERT INTO mlin_managed_history VALUES(?,1,?,?)").run(id,this.now(),status);
    });
    this.wake();
  }

  getOccurrence(id: string): { status: MlinManagedStatus; changedAt: number } | undefined {
    const row = this.open().prepare(`SELECT r.status,h.at_ms FROM mlin_managed_runs r
      JOIN mlin_managed_history h ON h.run_id=r.id AND h.revision=r.revision WHERE r.id=?`).get(id);
    return row ? {status:row.status as MlinManagedStatus,changedAt:Number(row.at_ms)} : undefined;
  }

  pendingApprovalCount(): number {
    return Number(this.open().prepare("SELECT count(*) AS count FROM mlin_managed_runs WHERE status='waiting_approval'").get()?.count ?? 0);
  }

  list(): MlinManagedRun[] {
    return this.open().prepare("SELECT * FROM mlin_managed_runs ORDER BY CASE WHEN status IN ('scheduled','waiting_approval','approved','paused','running','result_unknown') THEN 0 ELSE 1 END,due_at DESC,id")
      .all().map(row => {
        const {action,revision,status,summary} = this.entry(row);
        return {id:action.id,title:action.title,prompt:action.prompt,targetLabel:action.targetLabel,dueAt:action.dueAt,revision,status,
          ...(summary !== undefined && {summary})};
      });
  }

  decide(id: string, revision: number, decision: MlinManagedDecision): void {
    if (!Number.isSafeInteger(revision) || !Object.hasOwn(decisionStatus, decision)) throw new Error("Invalid managed decision");
    const result = this.transaction(db => {
      const row = db.prepare("SELECT * FROM mlin_managed_runs WHERE id=?").get(id);
      if (!row) return "Missing managed occurrence";
      const item = this.entry(row);
      if (item.revision !== revision) return "Stale approval; refresh the action";
      if (!preDispatch.has(item.status)) return "Already dispatched or closed";
      if (!this.current(item.action)) {
        this.move(db,item,"invalidated");
        return "Schedule changed; approval invalidated";
      }
      const allowed = decision === "approve" ? item.status === "waiting_approval" && item.action.dueAt <= this.now()
        : decision === "resume" ? item.status === "paused"
        : decision === "pause" ? item.status !== "paused"
        : true;
      if (!allowed) return "Invalid decision for the current state";
      // A resumed occurrence must be reviewed again and may still be in the future.
      const next = decision === "resume" && item.action.dueAt > this.now() ? "scheduled" : decisionStatus[decision];
      this.move(db,item,next);
      return null;
    });
    if (result) throw new Error(result);
    this.wake();
  }

  // A short durable claim precedes external I/O. There is deliberately no retry for an
  // ambiguous claim, even if the process actually died before the external call started.
  private dispatch(id: string, generation: number): void {
    const action = this.transaction(db => {
      const row = db.prepare("SELECT * FROM mlin_managed_runs WHERE id=? AND status='approved'").get(id);
      if (!row) return;
      const item = this.entry(row);
      if (!this.current(item.action)) { this.move(db,item,"invalidated"); return; }
      const busy = db.prepare("SELECT 1 FROM mlin_managed_runs WHERE schedule_id=? AND status='running'").get(item.action.scheduleId);
      if (busy || item.action.dueAt > this.now()) return;
      this.move(db,item,"running");
      return item.action;
    });
    if (!action) return;
    const finish = (status: MlinManagedStatus, summary?: string) => {
      if (!this.active || generation !== this.generation) return;
      this.transaction(db => {
        const row = db.prepare("SELECT * FROM mlin_managed_runs WHERE id=? AND status='running'").get(id);
        if (row) this.move(db,this.entry(row),status,summary);
      });
      this.wake();
    };
    // No await or user-controlled callback between the final validation and dispatch.
    try {
      if (!this.current(action)) { finish("invalidated"); return; }
      const result = this.options.execute({ ...action });
      void Promise.resolve(result).then(
        value => finish("completed",String(value ?? "").slice(0,2000)),
        () => finish("result_unknown"),
      ).catch(error => console.error("[mlin-managed] result persistence failed",error));
    } catch { finish("result_unknown"); }
  }

  private poll(): void {
    if (!this.active) return;
    const generation = this.generation;
    const db = this.open();
    const rows = db.prepare("SELECT * FROM mlin_managed_runs WHERE status IN ('scheduled','waiting_approval','paused','approved')").all();
    for (const row of rows) {
      const item = this.entry(row);
      if (item.status === "approved") { this.dispatch(item.action.id,generation); continue; }
      const next = !this.current(item.action) ? "invalidated"
        : item.status === "scheduled" && item.action.dueAt <= this.now() ? "waiting_approval" : undefined;
      if (next) this.transaction(writer => {
        const fresh = writer.prepare("SELECT * FROM mlin_managed_runs WHERE id=? AND revision=?").get(item.action.id,item.revision);
        if (fresh) this.move(writer,this.entry(fresh),next);
      });
    }
  }
  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
  private pollAndSchedule(): void {
    this.clearTimer();
    if (!this.active) return;
    let delay: number;
    try {
      this.poll();
      if (!this.active) return;
      // 同计划正在执行时由完成回调唤醒，避免就绪项反复触发轮询。
      const next = this.open().prepare(`SELECT MIN(r.due_at) AS nextDue FROM mlin_managed_runs r
        WHERE r.status='scheduled' OR (r.status='approved' AND NOT EXISTS (
          SELECT 1 FROM mlin_managed_runs busy WHERE busy.schedule_id=r.schedule_id AND busy.status='running'
        ))`).get();
      if (typeof next?.nextDue !== "number") return;
      delay = Math.max(0, Math.min(next.nextDue - this.now(), 2_147_000_000));
    } catch (error) {
      console.error("[mlin-managed] worker poll failed", error);
      if (!this.active) return;
      delay = 1000;
    }
    this.timer = setTimeout(() => this.pollAndSchedule(), delay);
    this.timer.unref?.();
  }
  private wake(): void {
    if (!this.active || this.pendingWake) return;
    this.pendingWake = true;
    const generation = this.generation;
    queueMicrotask(() => {
      if (!this.active || generation !== this.generation) return;
      this.pendingWake = false;
      this.pollAndSchedule();
    });
  }
  start(): void {
    if (this.active) return;
    // This DB belongs to the single Electron primary process; its old running claims
    // have no trustworthy delivery receipt after a restart. Never auto-retry them.
    this.transaction(db => {
      for (const row of db.prepare("SELECT * FROM mlin_managed_runs WHERE status='running'").all())
        this.move(db,this.entry(row),"result_unknown");
    });
    this.active = true;
    this.generation++;
    this.wake();
  }
  stop(): void {
    this.active = false;
    this.generation++;
    this.pendingWake = false;
    this.clearTimer();
    this.db?.close();
    this.db = undefined;
  }
}
