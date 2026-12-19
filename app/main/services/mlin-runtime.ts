import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MlinLocalRun } from "../../shared/mlin-runtime";

interface RuntimeOptions {
  now?: () => number;
  stepDelayMs?: number;
  pollMs?: number;
  onError?: (error: unknown) => void;
}

const columns = "id, status, step, due_at AS dueAt, updated_at AS updatedAt";
const maxDelayMs = 365 * 24 * 60 * 60 * 1000;

// Only the local diagnostic is executable. No message, command, tool or model input is accepted.
export class MlinRuntime {
  private db?: DatabaseSync;
  private timer?: ReturnType<typeof setTimeout>;
  private active = false;
  private readonly now: () => number;
  private readonly stepDelayMs: number;
  private readonly pollMs: number;

  constructor(private readonly dbFile: string, private readonly options: RuntimeOptions = {}) {
    this.now = options.now ?? Date.now;
    this.stepDelayMs = options.stepDelayMs ?? 3000;
    this.pollMs = options.pollMs ?? 500;
    if (!Number.isSafeInteger(this.stepDelayMs) || this.stepDelayMs < 0 ||
        !Number.isSafeInteger(this.pollMs) || this.pollMs <= 0) throw new Error("Invalid diagnostic timing");
  }

  private open(): DatabaseSync {
    if (this.db) return this.db;
    if (this.dbFile !== ":memory:") mkdirSync(dirname(this.dbFile), { recursive: true });
    const db = new DatabaseSync(this.dbFile);
    try {
      db.exec(`
        PRAGMA busy_timeout=1500;
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        PRAGMA foreign_keys=ON;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS mlin_local_runs (
          id TEXT PRIMARY KEY NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('scheduled','running','completed','failed')),
          step INTEGER NOT NULL CHECK(step BETWEEN 0 AND 2),
          due_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS mlin_local_inbox (
          run_id TEXT PRIMARY KEY NOT NULL REFERENCES mlin_local_runs(id),
          next_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS mlin_local_due ON mlin_local_inbox(next_at,run_id);
        CREATE TABLE IF NOT EXISTS mlin_local_actions (
          run_id TEXT NOT NULL REFERENCES mlin_local_runs(id),
          step INTEGER NOT NULL CHECK(step IN (1,2)),
          recorded_at INTEGER NOT NULL,
          PRIMARY KEY(run_id,step)
        );
        COMMIT;
      `);
    } catch (error) {
      db.close();
      throw error;
    }
    this.db = db;
    return db;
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

  private decode(row: Record<string, unknown>): MlinLocalRun {
    return { id: String(row.id), status: row.status as MlinLocalRun["status"], step: Number(row.step),
      dueAt: Number(row.dueAt), updatedAt: Number(row.updatedAt) };
  }

  enqueue(id: string, delayMs: number): MlinLocalRun {
    if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id)) throw new Error("Invalid diagnostic id");
    if (!Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > maxDelayMs) throw new Error("Invalid diagnostic delay");
    const saved = this.transact(db => {
      const now = this.now(), due = now + delayMs;
      const { changes } = db.prepare("INSERT INTO mlin_local_runs VALUES (?, 'scheduled', 0, ?, ?) ON CONFLICT(id) DO NOTHING")
        .run(id, due, now);
      if (Number(changes) === 1) db.prepare("INSERT INTO mlin_local_inbox VALUES (?, ?)").run(id, due);
      const row = db.prepare(`SELECT ${columns} FROM mlin_local_runs WHERE id=?`).get(id);
      if (!row) throw new Error("Diagnostic record missing");
      return this.decode(row);
    });
    this.scheduleNext();
    return saved;
  }

  list(): MlinLocalRun[] {
    return this.open().prepare(`SELECT ${columns} FROM mlin_local_runs ORDER BY updated_at DESC,id LIMIT 200`).all().map(row => this.decode(row));
  }

  // Both diagnostic actions are local database records. The claim, action and checkpoint
  // share a transaction: an interrupted writer rolls back, and a second worker re-reads.
  // This must not be reused as an exactly-once guarantee for an external tool call.
  tick(): void {
    const now = this.now();
    const due = "SELECT run_id FROM mlin_local_inbox WHERE next_at<=? ORDER BY next_at,run_id LIMIT 16";
    if (!this.open().prepare(due).get(now)) return;
    this.transact(db => {
      for (const row of db.prepare(due).all(now)) {
        const id = String(row.run_id);
        const record = db.prepare("SELECT step FROM mlin_local_runs WHERE id=?").get(id);
        const step = Number(record?.step) + 1;
        if (step !== 1 && step !== 2) throw new Error("Invalid diagnostic checkpoint");
        db.prepare("INSERT INTO mlin_local_actions VALUES (?,?,?)").run(id, step, now);
        db.prepare("UPDATE mlin_local_runs SET step=?,status=?,updated_at=? WHERE id=?")
          .run(step, step === 2 ? "completed" : "running", now, id);
        if (step === 2) db.prepare("DELETE FROM mlin_local_inbox WHERE run_id=?").run(id);
        else db.prepare("UPDATE mlin_local_inbox SET next_at=? WHERE run_id=?").run(now + this.stepDelayMs, id);
      }
    });
  }

  private scheduleNext(runDue = false): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.active || !this.db) return;
    let delay: number;
    try {
      if (runDue) this.tick();
      const next = this.db.prepare("SELECT MIN(next_at) AS nextAt FROM mlin_local_inbox").get();
      if (typeof next?.nextAt !== "number") return;
      delay = Math.max(0, Math.min(next.nextAt - this.now(), 2_147_000_000));
    } catch (error) {
      if (this.options.onError) this.options.onError(error);
      else console.error("[mlin-runtime] diagnostic tick failed", error);
      // 到期项写入失败时保留重试间隔，避免零延迟循环。
      if (!this.active) return;
      delay = this.pollMs;
    }
    this.timer = setTimeout(() => this.scheduleNext(true), delay);
    this.timer.unref?.();
  }

  start(): void {
    if (this.active) return;
    this.open();
    this.active = true;
    this.scheduleNext(true);
  }

  stop(): void {
    this.active = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.db?.close();
    this.db = undefined;
  }
}
