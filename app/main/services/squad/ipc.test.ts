import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { registerSquadIpc } from "./ipc";

const handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();
const frame = {};
const event = { sender: { mainFrame: frame }, senderFrame: frame };
const win = { id: 1, isDestroyed: () => false, once: vi.fn(), webContents: { on: vi.fn() } };
const pick = vi.fn();
let mlin = false;
let workspace = true;
let root: string, dir: string, project: string;
let store: ReturnType<typeof registerSquadIpc>;
const notify = vi.fn();
const preview = vi.fn(async (_file: string) => "");
const reveal = vi.fn();
const copyFilePath = vi.fn();
vi.mock("electron", () => ({
  clipboard: { writeText: (file: string) => copyFilePath(file) },
  shell: { openPath: (file: string) => preview(file), showItemInFolder: (file: string) => reveal(file) },
  ipcMain: { handle: (name: string, handler: (event: unknown) => unknown) => handlers.set(name, handler) },
  app: { once: vi.fn() }, BrowserWindow: { fromWebContents: () => win },
  dialog: { showOpenDialog: (...args: unknown[]) => pick(...args) },
}));
vi.mock("../mlin-runtime-ipc", () => ({ isPrivateMlinCaller: () => mlin, isPrivateMlinHost: () => mlin }));
vi.mock("../ipc-broadcast", () => ({ broadcastDesktop: (...args: unknown[]) => notify(...args) }));
vi.mock("../window-manager", () => ({ isWorkspaceWindow: () => workspace }));
vi.mock("../pi-session-dir", () => ({
  ensureSessionManagerClass: async () => SessionManager, getPiSessionDir: () => dir,
}));

const call = (channel: string, payload?: unknown) => handlers.get("squad:" + channel)!(event, payload);
const user = (content: string) => ({ role: "user" as const, content, timestamp: Date.now() });
beforeEach(() => {
  const base = path.resolve("temp/tests");
  mkdirSync(base, { recursive: true });
  root = mkdtempSync(path.join(base, "squad-ipc-"));
  vi.stubEnv("MOMENTUM_HOME", path.join(root, "home"));
  dir = path.join(root, "sessions");
  project = path.join(root, "project");
  mkdirSync(dir);
  mkdirSync(project);
  workspace = true;
  mlin = false;
  pick.mockReset();
  store = registerSquadIpc({ get: id => id === "p" ? {
    id, exists: true, path: project, name: "One", createdAt: "", lastOpenedAt: "",
    description: "", status: "development", canResumeCreation: false,
  } : undefined }, { findActiveChat: () => undefined }, undefined, undefined, () => project);
});
afterEach(() => {
  store.close();
  handlers.clear();
  notify.mockClear();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("resolves only a persisted file card for IPC actions and never launches a script", async () => {
  const { SquadStore } = await import("./store");
  const { groupRoster } = await import("../../../shared/squad-team");
  const [folder] = await call("workspaces") as {key: string; path: string}[];
  mkdirSync(folder!.path, { recursive: true });
  const file = path.join(folder!.path, "index.html");
  writeFileSync(file, "page");
  writeFileSync(path.join(folder!.path, "run.cmd"), "fixture");
  const db = new SquadStore(path.join(root, "home/squad/local.sqlite"), async () => null, () => {});
  const runId = randomUUID();
  try {
    db.ledger.configure(null, groupRoster([{ provider: "local", model: "m", name: "A", route: "a".repeat(64) }]));
    db.ledger.start({ id: runId, version: db.ledger.settings().version!, taskId: null, revision: 1, roles: ["lead"],
      execution: { workspace: folder!.key, mode: "readonly" }, text: "file" });
    db.ledger.localReply(runId, "Found", ["index.html", "run.cmd", "view.png"].map(name => ({
      workspace: folder!.key, path: name, bytes: 4, previewable: true,
    })));
    db.ledger.finish(runId);
    const messageId = db.room(0).items.at(-1)!.id;
    for (const action of ["copy", "reveal", "preview"]) await call("file-action", { messageId, index: 0, action });
    const image = path.join(folder!.path, "view.png");
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    writeFileSync(image, Buffer.from(png, "base64"));
    await expect(call("image", { messageId, index: 2 })).resolves.toBe("data:image/png;base64," + png);
    await expect(call("image", { messageId, index: 2, path: image })).rejects.toThrow();
    await expect(call("image", { messageId: randomUUID(), index: 2 })).rejects.toThrow();
    await expect(call("image", { messageId, index: 1 })).rejects.toThrow();
    writeFileSync(image, "<svg><script>alert(1)</script></svg>");
    await expect(call("image", { messageId, index: 2 })).rejects.toThrow();
    const large = Buffer.from(png, "base64");
    large.writeUInt32BE(99999, 16);
    writeFileSync(image, large);
    await expect(call("image", { messageId, index: 2 })).rejects.toThrow();
    writeFileSync(image, Buffer.alloc(8 * 1024 * 1024 + 1));
    await expect(call("image", { messageId, index: 2 })).rejects.toThrow();
    rmSync(image);
    expect(copyFilePath).toHaveBeenCalledWith(file);
    expect(reveal).toHaveBeenCalledWith(file);
    expect(preview).toHaveBeenCalledWith(file);
    await expect(call("file-action", { messageId, index: 1, action: "preview" })).rejects.toThrow("SQUAD_FILE");
    await expect(call("file-action", { messageId: randomUUID(), index: 0, action: "copy" })).rejects.toThrow("SQUAD_FILE");
    await expect(call("file-action", { messageId, index: 2, action: "reveal" })).rejects.toThrow("SQUAD_FILE");
    await expect(call("file-action", { messageId, index: 1, action: "execute" })).rejects.toThrow();
    expect(copyFilePath).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledTimes(1);
    await expect(call("file-action", { messageId, index: 0, action: "preview", path: file })).rejects.toThrow();
    rmSync(file);
    await expect(call("file-action", { messageId, index: 0, action: "preview" })).rejects.toThrow("SQUAD_FILE");
    expect(preview).toHaveBeenCalledTimes(1);
  } finally { db.close(); }
});

it("loads the actual closed Pi session without altering it, anchors on a saved user prompt, and blocks rewound delivery", async () => {
  const session = SessionManager.create(project, dir);
  const first = session.appendMessage(user("First prompt"));
  const question = session.appendMessage(user("Keep Sign [File #1: private.txt]"));
  session.appendSessionInfo("Store");
  const target = { projectId: "p", sessionId: session.getSessionId() };
  const file = session.getSessionFile()!;
  const original = readFileSync(file, "utf8");
  expect(await call("prepare", target)).toEqual({ entryId: question, prompt: "Keep Sign" });
  expect(await call("prepare", { ...target, projectId: "unknown" })).toBeNull();
  const job = { kind: "create", id: randomUUID(), source: { kind: "project", ...target, entryId: question },
    brief: "Keep Sign", criteria: "" };
  await call("commit", job);
  await call("commit", { kind: "deliver", id: job.id, result: "Done" });
  expect(await call("receipts", target)).toMatchObject([{ id: job.id, origin: "One / Store", result: "Done" }]);
  expect(readFileSync(file, "utf8")).toBe(original);
  expect(notify.mock.calls.filter(call => (call[1] as { kind: string }).kind === "task")).toHaveLength(2);
  expect(JSON.stringify(notify.mock.calls)).not.toContain("Keep Sign");
  session.branch(first);
  session.appendCustomEntry("em_rewind_pin", {});
  expect(await call("receipts", target)).toEqual([]);
  expect(await call("detail", job.id)).toMatchObject({ linked: false });
  expect(await call("prepare", target)).toEqual({ entryId: first, prompt: "First prompt" });
});

it("checks old-format transcripts in memory only and never writes an automatic migration", async () => {
  const session = SessionManager.create(project, dir);
  session.appendMessage(user("Legacy"));
  const file = session.getSessionFile()!;
  const original = readFileSync(file, "utf8").replace('"version":3', '"version":2');
  writeFileSync(file, original);
  expect(await call("prepare", { projectId: "p", sessionId: session.getSessionId() })).toMatchObject({ prompt: "Legacy" });
  expect(readFileSync(file, "utf8")).toBe(original);
});

it("rejects subframes, non-workspace windows, untrusted paths and invalid pagination", () => {
  expect(() => handlers.get("squad:pending")!({ ...event, senderFrame: {} })).toThrow("SQUAD_FORBIDDEN");
  expect(() => call("room", -1)).toThrow();
  expect(() => call("prepare", { projectId: "p", sessionId: "../escape" })).toThrow();
  expect(() => call("prepare", { projectId: "p", sessionId: "s", projectPath: project })).toThrow();
  workspace = false;
  expect(() => call("pending")).toThrow("SQUAD_FORBIDDEN");
});

it("limits Mlin to the reminder count and denies material, conversation and history requests", () => {
  workspace = false;
  expect(() => call("mlin-pending")).toThrow("SQUAD_FORBIDDEN");
  mlin = true;
  expect(call("mlin-pending")).toBe(0);
  for (const channel of ["pick-materials","detail","artifact","commit","room","settings","recommend","tasks","channels","file-action"]) {
    expect(() => call(channel, randomUUID())).toThrow("SQUAD_FORBIDDEN");
  }
  expect(() => handlers.get("squad:mlin-pending")!({ ...event, senderFrame: {} })).toThrow("SQUAD_FORBIDDEN");
});

it("allows only host-picked project materials and rechecks the version after the dialog closes", async () => {
  const session = SessionManager.create(project, dir);
  const entryId = session.appendMessage(user("Original message"));
  session.appendMessage(user("[File #1: private.txt]"));
  const target = { projectId: "p", sessionId: session.getSessionId() };
  expect(await call("prepare", target)).toEqual({ entryId, prompt: "Original message" });
  const id = randomUUID();
  await call("commit", { kind: "create", id, brief: "Review file", criteria: "", source: { kind: "project", ...target, entryId } });
  const file = path.join(project, "scene.obj");
  writeFileSync(file, "v 1 2 3");
  pick.mockResolvedValue({ canceled: false, filePaths: [file] });
  await expect(call("pick-materials", { id, path: file })).rejects.toThrow();
  expect(pick).not.toHaveBeenCalled();
  expect(await call("pick-materials", id)).toMatchObject([{ name: "scene.obj", text: "v 1 2 3", bytes: 7 }]);
  expect(pick).toHaveBeenCalledWith(win, expect.objectContaining({ defaultPath: project }));
  expect(JSON.stringify(notify.mock.calls)).not.toContain("scene.obj");
  pick.mockImplementationOnce(async () => {
    await call("commit", { kind: "cancel", id });
    return { canceled: false, filePaths: [file] };
  });
  await expect(call("pick-materials", id)).rejects.toThrow("SQUAD_SOURCE");
});

it("opens or copies verified Squad Live actions by id only, never unapproved paths or failed actions", async () => {
  const { SquadStore } = await import("./store");
  const { groupRoster } = await import("../../../shared/squad-team");
  const [folder] = await call("workspaces") as {key: string; path: string}[];
  mkdirSync(folder!.path, { recursive: true });
  const file = path.join(folder!.path, "room.js");
  writeFileSync(file, "old");
  const db = new SquadStore(path.join(root, "home/squad/local.sqlite"), async () => null, () => {});
  const runId = randomUUID(), id = randomUUID(), actionId = id + ":0";
  const { GroupFileTracker } = await import("./group-file-tracker");
  const action = { id: actionId, tool: "edit", label: "room.js", state: "ok" as const };
  await new GroupFileTracker(folder!.path).run("a".repeat(64), action, file, () => {}, async () => writeFileSync(file, "new"));
  try {
    db.ledger.configure(null, groupRoster([{ provider: "local", model: "m", name: "A", route: "a".repeat(64) }]));
    db.ledger.start({ id: runId, version: db.ledger.settings().version!, taskId: null, revision: 1, roles: ["lead"],
      execution: { workspace: folder!.key, mode: "standard" }, text: "edit" });
    db.ledger.reserve(runId, { id, role: "lead", step: "chat", startedAt: Date.now(), inputs: [],
      usage: { input: 1, output: 2, cached: 0, usd: null, estimated: true },
      actions: [action, { ...action, id: id + ":1", state: "failed" }] });
    expect(await call("action-diff", actionId)).toContain("+new");
    expect(await call("action-diff", id + ":1")).toBeNull();
    await call("action-file", { actionId, action: "copy" });
    expect(copyFilePath).toHaveBeenCalledWith(file);
    await expect(call("action-file", { actionId, action: "preview" })).rejects.toThrow("SQUAD_FILE");
    await expect(call("action-file", { actionId, action: "copy", path: file })).rejects.toThrow();
    await expect(call("action-file", { actionId: id + ":1", action: "copy" })).rejects.toThrow("SQUAD_FILE");
    rmSync(file);
    await expect(call("action-file", { actionId, action: "copy" })).rejects.toThrow("SQUAD_FILE");
  } finally { db.close(); }
});
