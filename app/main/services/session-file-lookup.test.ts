import { mkdtemp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { findListedSessionFile } from "./session-file-lookup";

let dir: string, cwd: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "momentum-lookup-")); cwd = path.join(dir, "project"); });
afterEach(() => rm(dir, { recursive: true, force: true }));
const stamp = "2026-12-01T00:00:00.000Z";
function header(id: string, root = cwd) {
  return { type: "session", version: 3, id, cwd: root, timestamp: stamp };
}
async function journal(name: string, lines: unknown[]) {
  const file = path.join(dir, name + ".jsonl");
  await writeFile(file, lines.map(r => typeof r === "string" ? r : JSON.stringify(r)).join("\r\n") + "\r\n");
  return file;
}
const list = () => SessionManager.list(cwd, dir);
const notListed = () => { throw Error("normal lookup must not load sibling transcripts"); };

it("uses the actual header, not name or an old cached path, including after import/rename/delete", async () => {
  const one = await journal("misleading-session-2", [header("session-1")]);
  await journal("session-1", [header("session-2")]);
  await mkdir(path.join(dir, "not-a-file.jsonl"));
  await writeFile(path.join(dir, "empty.jsonl"), "");
  expect(await findListedSessionFile(dir, cwd, "session-1", notListed)).toBe(one);
  const two = path.join(dir, "renamed.jsonl"); await rename(one, two);
  expect(await findListedSessionFile(dir, cwd, "session-1", notListed)).toBe(two);
  await rm(two);
  expect(await findListedSessionFile(dir, cwd, "session-1", notListed)).toBeUndefined();
});

it("does not select a foreign project or accept a path-like id as a filename", async () => {
  await journal("foreign", [header("same", path.join(dir, "private"))]);
  expect(await findListedSessionFile(dir, cwd, "same", notListed)).toBeUndefined();
  expect(await findListedSessionFile(dir, cwd, "../foreign", notListed)).toBeUndefined();
});

it("uses the SDK's latest message ordering for duplicate IDs, not filename/mtime", async () => {
  const row = (time: number) => ({ type: "message", timestamp: stamp, message: { role: "user", timestamp: time, content: "test" } });
  const latest = await journal("a", [header("dup"), row(3000)]);
  await journal("z", [header("dup"), row(1500)]);
  const loaded = vi.fn(list);
  expect(await findListedSessionFile(dir, cwd, "dup", loaded)).toBe(latest);
  expect(loaded).toHaveBeenCalledOnce();
});

it("retains SDK handling of a v1 header, unreadable prefixes, very long headers and invalid files", async () => {
  const old = await journal("legacy", ["bad fragment", { ...header("old"), version: 1 }]);
  const long = await journal("large", [{ ...header("long"), extra: "x".repeat(65536) }]);
  await journal("invalid", ["not JSON"]);
  await journal("foreign", [header("private", path.join(dir, "elsewhere"))]);
  expect(await findListedSessionFile(dir, cwd, "old", list)).toBe(old);
  expect(await findListedSessionFile(dir, cwd, "long", list)).toBe(long);
  expect(await findListedSessionFile(dir, cwd, "invalid", list)).toBeUndefined();
  expect(await findListedSessionFile(dir, cwd, "private", list)).toBeUndefined();
});
