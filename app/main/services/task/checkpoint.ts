import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isSafeSessionId } from "../../../shared/session-id";
import type { TaskItem, SingleResult } from "./types";

export type Phase = "build" | "review" | "repair" | "recheck";
export interface Checkpoint {
  id: string;
  item: TaskItem;
  phase: Phase;
  result?: SingleResult;
  feedback?: string;
  updated: number;
}
const active = new Set<string>();
const valid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const limit = 2 * 1024 * 1024;

export function checkpointDir(base: string, session: string) {
  if (!isSafeSessionId(session)) throw Error("Invalid session");
  return path.join(base, session, "task-checkpoints");
}

export function loadCheckpoint(dir: string, id: string): Checkpoint {
  if (!valid.test(id) || active.has(id) || !fs.lstatSync(dir).isDirectory()) throw Error("Task missing or already running");
  if (!fs.lstatSync(path.dirname(dir)).isDirectory()) throw Error("Invalid session directory");
  const file = path.join(dir, id + ".json");
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > limit || stat.nlink !== 1) throw Error("Invalid checkpoint");
  const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Checkpoint;
  if (saved.id !== id || !["build","review","repair","recheck"].includes(saved.phase)
    || typeof saved.item?.task !== "string" || !Number.isFinite(saved.updated)
    || (saved.phase !== "build" && !saved.result)) throw Error("Invalid task data");
  return saved;
}

export function interruptedTasks(dir: string) {
  if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory() || !fs.lstatSync(path.dirname(dir)).isDirectory()) return [];
  return fs.readdirSync(dir).flatMap(name => {
    if (!name.endsWith(".json")) return [];
    try {
      const { id, item, phase, updated } = loadCheckpoint(dir, name.slice(0,-5));
      return [{ id, phase, updated, title: (item.title || item.task).slice(0, 120) }];
    } catch { return []; }
  }).sort((a,b) => b.updated - a.updated);
}

export function claimTask(dir: string, item: TaskItem) {
  const state: Checkpoint = item.resumeId ? loadCheckpoint(dir, item.resumeId)
    : { id: randomUUID(), item, phase: "build", updated: Date.now() };
  const file = path.join(dir, state.id + ".json");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(path.dirname(dir)).isDirectory()) throw Error("Invalid checkpoint directory");
  function save() {
    state.updated = Date.now();
    const data = JSON.stringify(state);
    if (Buffer.byteLength(data) > limit) throw Error("Task checkpoint exceeds size limit");
    const stage = file + "." + randomUUID();
    try {
      fs.writeFileSync(stage, data, { flag: "wx", mode: 0o600, flush: true });
      fs.renameSync(stage, file);
    } finally { fs.rmSync(stage, { force: true }); }
  }
  save();
  active.add(state.id);
  return { state, save, release(finished: boolean) {
    active.delete(state.id);
    if (finished) fs.rmSync(file, { force: true });
  } };
}
