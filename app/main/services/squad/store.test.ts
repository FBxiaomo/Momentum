import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SquadChange, SquadProject } from "../../../shared/squad";
import { SquadStore, type SquadBranch } from "./store";

let root: string, file: string, store: SquadStore;
const project = { projectId: "left", sessionId: "same" };
const source = { ...project, kind: "project", entryId: "u1" } as const;
const create = () => ({ kind: "create" as const, source, id: randomUUID(), brief: "Keep Sign", criteria: "Under 8 MB" });
const delivered = (id: string) => ({ kind: "deliver" as const, id, result: "Checked Sign" });
const events: SquadChange[] = [];
const branches = new Map<string, SquadBranch>();
const lookup = vi.fn(async (target: SquadProject) => branches.get(target.projectId + "/" + target.sessionId) ?? null);
const connect = () => new SquadStore(file, lookup, change => events.push(change));

beforeEach(() => {
  const base = path.resolve("temp/tests");
  mkdirSync(base, { recursive: true });
  root = mkdtempSync(path.join(base, "squad-"));
  file = path.join(root, "squad", "test.sqlite");
  store = connect();
  branches.clear();
  for (const name of ["left/same", "right/same", "left/fork"]) {
    branches.set(name, { label: "same title", prompts: new Map([["u1", "Keep Sign"]]) });
  }
  events.length = 0;
  lookup.mockClear();
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

it("does not create files or read the session history on a regular chat with no assignments", async () => {
  expect(store.pending()).toBe(0);
  expect(await store.receipts(project)).toEqual([]);
  expect(store.room(0).items).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});

it("restores a single receipt after restart even when the window missed all events, without title or branch fallbacks", async () => {
  const job = create();
  expect(await store.prepare(project)).toEqual({ entryId: "u1", prompt: "Keep Sign" });
  await Promise.all([store.commit(job), store.commit(job)]);
  branches.get("left/same")!.label = "renamed";
  branches.get("left/same")!.prompts.set("u2", "Private note");
  await Promise.all([store.commit(delivered(job.id)), store.commit(delivered(job.id))]);
  expect(events).toHaveLength(2);
  expect(JSON.stringify(events)).not.toContain("Sign");
  store.close();
  store = connect();
  expect(store.pending()).toBe(1);
  expect(await store.receipts({ ...project, projectId: "right" })).toEqual([]);
  expect(await store.receipts({ ...project, sessionId: "fork" })).toEqual([]);
  expect(store.linkedCount("left")).toBe(1);
  expect(store.linkedCount("left", "fork")).toBe(0);
  const cards = await store.receipts(project);
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ source, status: "delivered", result: "Checked Sign" });
  expect(JSON.stringify(await store.detail(job.id))).not.toContain("Private note");
  await Promise.all([store.commit({ kind: "accept", id: job.id }), store.commit({ kind: "accept", id: job.id })]);
  await store.commit(delivered(job.id));
  expect(store.pending()).toBe(0);
  expect(events).toHaveLength(3);
  expect((await store.receipts(project))[0].status).toBe("accepted");
  expect(store.tasks(0, true).items).toHaveLength(0);
});

it("freezes the selected message, rejects a removed branch point and does not resurrect deleted sources", async () => {
  const job = create();
  await store.commit(job);
  branches.get("left/same")!.prompts.delete("u1");
  expect(await store.prepare(project)).toBeNull();
  await expect(store.commit(create())).rejects.toThrow("SQUAD_SOURCE");
  await expect(store.commit(delivered(job.id))).rejects.toThrow("SQUAD_SOURCE");
  expect(await store.detail(job.id)).toMatchObject({ linked: false, status: "open" });
  expect(await store.receipts(project)).toEqual([]);
  store.detach(project.projectId, project.sessionId);
  expect(store.linkedCount(project.projectId)).toBe(0);
  branches.get("left/same")!.prompts.set("u1", "reused");
  await expect(store.commit(delivered(job.id))).rejects.toThrow("SQUAD_SOURCE");
  expect(await store.receipts(project)).toEqual([]);
  await store.commit({ kind: "cancel", id: job.id });
  expect((await store.detail(job.id))?.status).toBe("cancelled");
});

it("a late answer cannot beat cancellation or whole-project deletion in a second window", async () => {
  const first = create(), second = create();
  await store.commit(first);
  await store.commit(second);
  const other = connect();
  try {
    const late = store.commit(delivered(first.id));
    await other.commit({ kind: "cancel", id: first.id });
    await expect(late).rejects.toThrow("SQUAD_CONFLICT");
    const pending = store.commit(delivered(second.id));
    other.detach("left");
    await expect(pending).rejects.toThrow("SQUAD_CONFLICT");
    expect(await store.receipts(project)).toEqual([]);
    expect(store.pending()).toBe(0);
  } finally { other.close(); }
});

it("ties a group task to only its selected message and keeps direct tasks out of the room", async () => {
  const message = { kind: "message", id: randomUUID(), text: "Idea" };
  await store.commit(message);
  await store.commit(message);
  const group = { ...create(), source: { kind: "group", messageId: message.id } };
  await store.commit(group);
  const direct = { ...create(), source: { kind: "direct" } };
  await store.commit(direct);
  for (let i = 0; i < 30; i++) await store.commit({ ...message, id: randomUUID(), text: "unrelated " + i });
  await store.commit(delivered(group.id));
  await store.commit(delivered(direct.id));
  expect(store.room(0).items.every(row => row.receipts.length === 0)).toBe(true);
  expect(store.room(1).items).toHaveLength(1);
  expect(store.room(1).items[0].receipts.map(card => card.id)).toEqual([group.id]);
  expect((await store.detail(group.id))?.groupPage).toBe(1);
  expect(store.tasks(0, true).items).toHaveLength(2);
  expect(await store.receipts(project)).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();
});

it("rejects spoofed and conflicting submissions without destroying an existing result", async () => {
  const job = create();
  await expect(store.commit({ ...job, source: { ...source, projectPath: "../somewhere" } })).rejects.toThrow();
  await expect(store.commit({ ...job, source: { kind: "group", messageId: randomUUID() } })).rejects.toThrow("SQUAD_SOURCE");
  await expect(store.commit({ ...job, brief: "    " })).rejects.toThrow();
  await store.commit(job);
  await expect(store.commit({ ...job, brief: "changed" })).rejects.toThrow("SQUAD_CONFLICT");
  await expect(store.commit({ kind: "accept", id: job.id })).rejects.toThrow("SQUAD_CONFLICT");
  await store.commit(delivered(job.id));
  await expect(store.commit({ ...delivered(job.id), result: "duplicate" })).rejects.toThrow("SQUAD_CONFLICT");
  expect((await store.detail(job.id))?.result).toBe("Checked Sign");
});

it("filters before pagination and treats search punctuation as literal text", async () => {
  const old = { ...create(), brief: "old 100%_match" };
  await store.commit(old);
  await store.commit(delivered(old.id));
  for (let i = 0; i < 32; i++) await store.commit({ ...create(), brief: "new " + i });
  expect(store.tasks(0, "delivered").items.map(item => item.id)).toEqual([old.id]);
  expect(store.tasks(0, "all", "%_MATCH").items.map(item => item.id)).toEqual([old.id]);
  expect(store.tasks(0, "open", "same title").more).toBe(true);
  expect(store.tasks(1, "open", "same title").items).toHaveLength(2);
  expect(store.tasks(0, "all", "' OR 1=1").items).toHaveLength(0);
  await store.commit({ kind: "accept", id: old.id });
  expect(store.tasks(0, "closed").items.map(item => item.id)).toEqual([old.id]);
});
