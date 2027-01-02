import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let dir: string;
let failTranscriptWrite = false;
vi.mock("./pi-session-dir", () => ({
  ensureSessionManagerClass: async () => SessionManager,
  getPiSessionDirectoryPath: () => dir,
  getPiSessionDir: () => dir,
  tryGetPiSessionDir: () => dir,
  isEmptyDirShell: () => false,
}));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
vi.mock("./native-config-storage", async importOriginal => {
  const actual = await importOriginal<typeof import("./native-config-storage")>();
  return {
    ...actual,
    atomicWrite(file: string, content: string) {
      if (failTranscriptWrite && file.endsWith(".jsonl")) throw new Error("fixture write failed");
      return actual.atomicWrite(file, content);
    },
  };
});

let root: string;
let cwd: string;
let service: typeof import("./session-service");
let cache: typeof import("./session-cache");
let types: typeof import("./agent/session-types");
const title = (name: string) => name ? `Branch · ${name}` : "Branch";

beforeEach(async () => {
  failTranscriptWrite = false;
  root = path.join(process.cwd(), "temp/tests", `session-fork-${randomUUID()}`);
  cwd = path.join(root, "project");
  dir = path.join(root, "sessions");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(dir);
  vi.stubEnv("MOMENTUM_HOME", path.join(root, "home"));
  vi.resetModules();
  [service, cache, types] = await Promise.all([
    import("./session-service"), import("./session-cache"), import("./agent/session-types"),
  ]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const user = (content: string) => ({ role: "user" as const, content, timestamp: Date.now() });
const reply = (content: string) => ({
  role: "assistant" as const,
  content: [{ type: "text" as const, text: content }],
  api: "anthropic-messages" as const,
  provider: "anthropic",
  model: "fixture",
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "stop" as const,
  timestamp: Date.now(),
});

it("reuses sidebar metadata until a transcript changes and keeps previews available to other callers", async () => {
  const source = SessionManager.create(cwd, dir);
  source.appendMessage(user("original question"));
  source.appendMessage(reply("original answer"));
  const scan = vi.spyOn(SessionManager, "list");
  try {
    const sidebar = () => service.listSessions(cwd, { includePreview: false });
    const [first, reopened] = await Promise.all([sidebar(), sidebar()]);
    expect(first[0]).toMatchObject({ title: "original question", lastMessage: "" });
    expect(reopened).toEqual(first);
    expect(await sidebar()).toEqual(first);
    expect(scan).toHaveBeenCalledTimes(1);

    source.appendSessionInfo("Renamed");
    expect((await sidebar())[0]?.title).toBe("Renamed");
    expect(scan).toHaveBeenCalledTimes(2);
    expect((await service.listSessions(cwd))[0]?.lastMessage).toBe("original answer");

    rmSync(source.getSessionFile()!);
    expect(await sidebar()).toEqual([]);
  } finally {
    scan.mockRestore();
  }
});

it("opens a distinct, listed branch through the selected answer and resumes it independently", async () => {
  const source = SessionManager.create(cwd, dir);
  const question = source.appendMessage(user("original question"));
  const answer = source.appendMessage(reply("original answer"));
  const later = source.appendMessage(user("after the branch point"));
  source.appendSessionInfo("Original title");
  const sourceFile = source.getSessionFile()!;
  const original = readFileSync(sourceFile, "utf-8").replace('"version":3', '"version":2');
  writeFileSync(sourceFile, original);

  const result = await service.forkSession(source.getSessionId(), answer, cwd, title);
  expect(result).toMatchObject({ ok: true, title: "Branch · Original title" });
  if (!result.ok) throw new Error(result.reason);
  expect(result.sessionId).not.toBe(source.getSessionId());
  expect((await service.listSessions(cwd)).map(session => session.sessionId)).toEqual(
    expect.arrayContaining([result.sessionId, source.getSessionId()]),
  );
  expect((await service.getSessionMessages(result.sessionId, cwd)).map(message => message.uuid)).toEqual([question, answer]);
  const file = SessionManager.findById(cwd, result.sessionId, dir)!;
  const reopened = SessionManager.open(file, dir, cwd);
  expect(reopened.getHeader()).toMatchObject({ parentSession: sourceFile, cwd, version: 3 });
  expect(reopened.getSessionName()).toBe(result.title);
  const continuation = reopened.appendMessage(user("continue on the branch"));
  expect((await service.getSessionMessages(result.sessionId, cwd)).map(message => message.uuid)).toEqual([question, answer, continuation]);
  expect(readFileSync(sourceFile, "utf-8")).toBe(original);
  expect(source.getBranch().map(entry => entry.id)).toContain(later);
});

it("carries current context edits into a branch from a user message", async () => {
  const source = SessionManager.create(cwd, dir);
  const omit = source.appendMessage(user("already removed"));
  const redact = source.appendMessage(user("previous image context"));
  const point = source.appendMessage(user("keep this point"));
  const later = source.appendMessage(user("exclude this later message"));
  source.appendContextEdit(omit, null);
  source.appendContextEdit(redact, { content: "text-only replacement" });
  source.appendContextEdit(later, null);

  const result = await service.forkSession(source.getSessionId(), point, cwd, title);
  if (!result.ok) throw new Error(result.reason);
  const fork = SessionManager.open(SessionManager.findById(cwd, result.sessionId, dir)!, dir, cwd);
  expect(fork.buildSessionContext().messages.map(message => "content" in message ? message.content : null))
    .toEqual(["text-only replacement", "keep this point"]);
  expect((await service.getSessionMessages(result.sessionId, cwd))[0]).toMatchObject({ uuid: omit, out_of_context: true });
  expect(fork.getEntry(later)).toBeUndefined();
});

it("preserves design and memory preferences without transferring elevated access or usage", async () => {
  const source = SessionManager.create(cwd, dir);
  const point = source.appendMessage(user("start a branch at the first question"));
  const sourceId = source.getSessionId();
  cache.writeCache(sourceId, {
    permissionMode: "full", memoryMode: "off", thinkingLevel: "high", model: "fixture",
    contextUsage: 95,
  });
  types.sessionAgentTypes.set(sourceId, "designer");

  const result = await service.forkSession(sourceId, point, cwd, title);
  if (!result.ok) throw new Error(result.reason);
  expect(result.isDesigner).toBe(true);
  expect(cache.readCache(result.sessionId)).toMatchObject({
    permissionMode: "standard", memoryMode: "off", thinkingLevel: "high", model: "fixture",
    contextUsage: 0,
  });
  expect(cache.readCache(sourceId)?.permissionMode).toBe("full");
  expect((await service.listDesignSessions(cwd)).some(item => item.sessionId === result.sessionId)).toBe(true);
});

it("rejects detached, missing and unfinished tool-call nodes without creating a transcript", async () => {
  const source = SessionManager.create(cwd, dir);
  const question = source.appendMessage(user("question"));
  const detached = source.appendMessage(reply("abandoned after rewind"));
  source.branch(question);
  const toolCall = source.appendMessage({
    ...reply(""),
    content: [{ type: "toolCall", id: "tool-1", name: "read", arguments: {} }],
    stopReason: "toolUse",
  });
  for (const point of [detached, toolCall, "missing"]) {
    expect(await service.forkSession(source.getSessionId(), point, cwd, title))
      .toEqual({ ok: false, reason: "invalid-point" });
  }
  expect(await service.forkSession("../other", question, cwd, title)).toEqual({ ok: false, reason: "source-unavailable" });
  expect(readdirSync(dir)).toEqual([path.basename(source.getSessionFile()!)]);
});

it("cleans up the new cache when the transcript cannot be published", async () => {
  const source = SessionManager.create(cwd, dir);
  const point = source.appendMessage(user("question"));
  const sourceFile = source.getSessionFile()!;
  const original = readFileSync(sourceFile, "utf-8");
  failTranscriptWrite = true;

  await expect(service.forkSession(source.getSessionId(), point, cwd, title)).rejects.toThrow("fixture write failed");
  expect(readdirSync(path.join(root, "home", "session-cache"))).toEqual([]);
  expect(readdirSync(dir)).toEqual([path.basename(sourceFile)]);
  expect(readFileSync(sourceFile, "utf-8")).toBe(original);
});
