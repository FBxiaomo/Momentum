import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { RemoteCommandRouter } from "./remote-command-router";
import type { RemoteCommandEnvelope, RemoteSessionFile } from "../../shared/remote-protocol";
import { archiveSession } from "./session-service";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { registerIpcHandlers } from "../ipc-handlers";
import { backgroundShellRegistry, type BackgroundShell } from "./background-shell/registry";
import { readCache, writeCache } from "./session-cache";
import { bindWorkspace } from "./project-workspace-bindings";
import { SessionCoordinator } from "./session-coordinator";
import { withSessionCreationLock } from "./session-permission-gate";
import { ensureSessionManagerClass } from "./pi-session-dir";

const fixture = vi.hoisted(() => {
  const files = process.getBuiltinModule("node:fs"), paths = process.getBuiltinModule("node:path");
  const root = files.mkdtempSync(paths.join(process.getBuiltinModule("node:os").tmpdir(), "g04-ipc-"));
  const home = paths.join(root, "user");
  files.mkdirSync(home);
  vi.stubEnv("MOMENTUM_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", paths.join(home, "agent"));
  return { root, routes: new Map<number, string>(), handlers: new Map<string, (event: unknown, payload: unknown) => unknown>() };
});
vi.mock("electron", () => ({
  shell: {}, app: { isPackaged: false, getPath: () => fixture.root, once: vi.fn(), on: vi.fn() },
  ipcMain: { handle: (name: string, fn: (event: unknown, data: unknown) => unknown) => fixture.handlers.set(name, fn), on: vi.fn() },
  BrowserWindow: { fromWebContents: (sender: unknown) => sender, getAllWindows: () => [] },
}));
vi.mock("./window-manager", () => ({ getWindowProjectId: (id: number) => fixture.routes.get(id),
  isWorkspaceWindow: () => true, listOpenProjectIds: () => ["A"] }));
vi.mock("./squad/ipc", () => ({ registerSquadIpc: () => ({}) }));
vi.mock("./memory/ipc", () => ({ registerMemoryIpc: vi.fn() }));
vi.mock("./composer-prediction-ipc", () => ({ registerPredictionIpc: vi.fn() }));
vi.mock("./network-service", () => ({ networkService: { on: vi.fn(), once: vi.fn(), startKeepalive: vi.fn() } }));
vi.mock("./migration-service", () => ({ migrationService: { on: vi.fn() } }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn(), broadcastDesktop: vi.fn() }));

const a = path.join(fixture.root, "a-b", "c"), b = path.join(fixture.root, "a", "b-c");
const rows = [{ id: "A", path: a, exists: true }, { id: "B", path: b, exists: true }];
const get = (id: string) => rows.find(row => row.id === id);
const projectService = { get, getListed: get, list: () => rows };
const agentService = { findActiveChat: vi.fn(), getChatStatus: () => "idle", getRunningSessionIds: (): string[] => [], getThinkingInfo: () => null,
  peekBufferedStream: () => [], setModel: vi.fn(), sendMessage: vi.fn(), enqueueChatMessage: vi.fn(),
  sandboxSessionIdentity: () => undefined, refreshPermissionTools: vi.fn(),
  schedulePermissionToolRebuild: vi.fn(), revokeElevatedExecution: vi.fn() };
const fileService = { isPathSafe: () => true, readTree: vi.fn(), writeContent: vi.fn(), createFile: vi.fn(), createFolder: vi.fn() };
const services = { projectService, agentService, fileService, store: { getSettings: () => ({ defaultProjectDir: fixture.root }) },
  remoteTerminalService: { on: vi.fn() } } as unknown as Parameters<typeof registerIpcHandlers>[0];
const coordinator = new SessionCoordinator(services.projectService, services.agentService);
const windows = new Map([1, 2].map(id => [id, Object.assign(new EventEmitter(), { id, mainFrame: {}, isDestroyed: () => false })]));
const invoke = async (id: number, name: string, data: unknown, child = false) => {
  const sender = windows.get(id)!;
  return fixture.handlers.get(name)!({ sender, senderFrame: child ? {} : sender.mainFrame }, data);
};
function save(root: string, sessionId: string, cwd = root) {
  const dir = SessionManager.create(root).getSessionDir();
  fs.mkdirSync(dir, { recursive: true });
  const timestamp = new Date().toISOString();
  fs.writeFileSync(path.join(dir, sessionId + (root === a ? "-A" : "-B") + ".jsonl"),
    JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp, cwd }) + "\n" +
    JSON.stringify({ type: "message", id: "msg", parentId: null, timestamp,
      message: { role: "user", content: "body-" + sessionId, timestamp: 1 } }) + "\n");
}
beforeAll(async () => {
  for (const row of rows) fs.mkdirSync(row.path, { recursive: true });
  fs.writeFileSync(path.join(fixture.root, "user", "projects.json"), JSON.stringify({ projects: rows }));
  save(a, "alpha"); save(b, "beta"); save(a, "duplicate"); save(b, "duplicate");
  const tree = path.join(fixture.root, "tree");
  fs.mkdirSync(tree);
  bindWorkspace(a, "bound", "a".repeat(64), tree, null);
  save(a, "bound", tree);
  await ensureSessionManagerClass();
  vi.useFakeTimers();
  try { registerIpcHandlers(services); }
  finally { vi.clearAllTimers(); vi.useRealTimers(); }
});
beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  fixture.routes.set(1, "A"); fixture.routes.set(2, "B");
  for (const sid of ["alpha", "beta", "duplicate", "bound"]) writeCache(sid, { permissionMode: "readonly", model: sid });
});
afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(fixture.root, { recursive: true, force: true }); });

it.each([[1, "alpha"], [2, "beta"], [1, "bound"]] as const)("窗口 %i 只访问其合法会话 %s", async (id, sessionId) => {
  expect(await invoke(id, "session-cache:read", { sessionId })).toMatchObject({ model: sessionId });
  await invoke(id, "session-cache:write", { sessionId, data: { thinkingLevel: "high" } });
  expect(readCache(sessionId)).toMatchObject({ permissionMode: "readonly", thinkingLevel: "high" });
});
it.each(["session-cache:read", "session-cache:write", "session-cache:delete", "agent:setModel", "agent:queue-message",
  "conv:get", "conv:messages", "conv:archiveSession", "pin:set"])("窗口 A 不能操作 B 的会话 · %s", async name => {
  const previous = readCache("beta");
  expect(fixture.handlers.has(name)).toBe(true);
  await expect(invoke(1, name, { ...(name === "agent:queue-message" ? {} : { id: "beta" }), sessionId: "beta", projectPath: b, model: "other", pins: [],
    draft: { text: "text", prompt: "text", attaches: [] }, data: { permissionMode: "full" } })).rejects.toThrow();
  expect(readCache("beta")).toEqual(previous);
  expect(agentService.setModel).not.toHaveBeenCalled();
  expect(agentService.enqueueChatMessage).not.toHaveBeenCalled();
});
it("A 的运行列表不含 B 的命令，不能停止或读取 B 的日志", async () => {
  const logPath = path.join(b, "fixture.log");
  fs.writeFileSync(logPath, "log-B");
  const task = { id: "shell", sessionId: "beta", command: "fixture", logPath } as BackgroundShell;
  vi.spyOn(backgroundShellRegistry, "list").mockReturnValue([task]);
  const stop = vi.spyOn(backgroundShellRegistry, "stop").mockReturnValue(true);
  const running = vi.spyOn(agentService, "getRunningSessionIds").mockReturnValue(["alpha", "beta"]);
  expect(await invoke(1, "agent:running-state", {})).toMatchObject({ runningSessionIds: ["alpha"], shells: [] });
  expect(running).toHaveBeenCalled();
  await expect(invoke(1, "agent:stop-shell", { shellId: task.id })).rejects.toThrow();
  expect(stop).not.toHaveBeenCalled();
  expect(await invoke(1, "shell:read-log", { logPath })).toMatchObject({ content: "" });
  expect(await invoke(2, "shell:read-log", { logPath })).toMatchObject({ content: "log-B" });
  await invoke(2, "agent:stop-shell", { shellId: task.id });
  expect(stop).toHaveBeenCalledExactlyOnceWith("shell", "user");
});
it("归属不符的会话不能使用当前项目的文件入口", async () => {
  fs.writeFileSync(path.join(a, "fixture.md"), "fixture");
  const message = { project: a, sessionId: "alpha", path: "fixture.md", action: "inspect" };
  await expect(invoke(1, "file:chatDelivery", message)).resolves.toMatchObject({ name: "fixture.md" });
  await expect(invoke(1, "file:chatDelivery", { ...message, sessionId: "beta" })).rejects.toThrow("会话不可用");
});
it.each(["createFile", "writeContent", "createFolder", "readTree"] as const)("窗口 A 不得借登记项目 B 调用 %s", async action => {
  const data = { filePath: path.join(b, "fixture.md"), dirPath: b, content: "fixture", expectedHash: "0".repeat(64) };
  await expect(invoke(1, "file:" + action, data)).rejects.toThrow();
  expect(fileService[action]).not.toHaveBeenCalled();
  await invoke(2, "file:" + action, data);
  expect(fileService[action]).toHaveBeenCalledOnce();
});
it("窗口 A 不能启动 B 的新会话或续聊", async () => {
  for (const sessionId of [null, "beta"]) {
    await expect(invoke(1, "agent:sendMessage", { sessionId, projectPath: b, permissionMode: "full", message: "fixture" })).rejects.toThrow();
  }
  expect(agentService.sendMessage).not.toHaveBeenCalled();
});
it("清除 UI 缓存不会把只读提升为标准", async () => {
  await invoke(1, "session-cache:delete", { sessionId: "alpha" });
  expect(readCache("alpha")?.permissionMode).toBe("readonly");
  expect(readCache("alpha")?.model).toBeUndefined();
});
it("重复 ID 和子框架均不能授权", async () => {
  await expect(invoke(1, "session-cache:read", { sessionId: "duplicate" })).rejects.toThrow();
  await expect(invoke(2, "session-cache:read", { sessionId: "duplicate" })).rejects.toThrow();
  await expect(invoke(1, "session-cache:read", { sessionId: "alpha" }, true)).rejects.toThrow();
});
it.each([false, true])("切档排在创建锁后，等待期间切换项目不可提交 · 切回 %s", async back => {
  let release!: () => void;
  const lock = withSessionCreationLock(() => new Promise<void>(done => { release = done; }));
  await Promise.resolve();
  const pending = invoke(1, "session-cache:write", { sessionId: "alpha", data: { permissionMode: "full" } });
  await new Promise(done => setImmediate(done));
  fixture.routes.set(1, "B");
  windows.get(1)!.emit("did-navigate-in-page", {}, "fixture", true);
  if (back) {
    fixture.routes.set(1, "A");
    windows.get(1)!.emit("did-navigate-in-page", {}, "fixture", true);
  }
  release();
  await lock;
  await expect(pending).rejects.toThrow();
  expect(readCache("alpha")?.permissionMode).toBe("readonly");
  expect(agentService.refreshPermissionTools).not.toHaveBeenCalled();
});
it("桌面侧栏允许列出 B 的摘要，但不会列出 A 或重复 ID", async () => {
  const list = await invoke(1, "conv:list", { projectPath: b, includePreview: false }) as { sessionId: string }[];
  expect(list.map(item => item.sessionId)).toEqual(["beta"]);
  await expect(invoke(1, "conv:messages", { id: "beta", projectPath: b })).rejects.toThrow();
});
it("远程未开窗项目和碰撞目录按归属分开", async () => {
  expect((await coordinator.listProjectSessions("B", true)).map(item => item.sessionId)).toEqual(["beta"]);
  await expect(coordinator.requireSession("A", "beta", false)).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  await expect(coordinator.requireSession("B", "duplicate", false)).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  await expect(coordinator.requireSession("A", "bound", false)).resolves.toMatchObject({ session: { sessionId: "bound" } });
});
it("App、网页经真实归属获取正文，App 文件授权不传给网页或错配项目，归档后停止", async () => {
  const manager = SessionManager.create(b);
  fs.writeFileSync(path.join(b, "notes.md"), "body-B");
  manager.appendMessage({ role: "user", content: "question-B", timestamp: Date.now() });
  manager.appendMessage(fauxAssistantMessage("[文档](notes.md)"));
  const sessionId = manager.getSessionId();
  const router = new RemoteCommandRouter(coordinator, services.agentService, services.store);
  const call = (device: string, command: "session.snapshot" | "session.file.read", data: object, projectId = "B") =>
    router.handle(device, { version: 1, connectionId: "conn-" + device, sequence: 1, sentAt: 1, kind: "command", requestId: "request",
      projectId, sessionId, payload: { command, data } } satisfies RemoteCommandEnvelope, () => true);
  const result = await call("app-A", "session.snapshot", { view: "android", sessionFiles: true }) as
    { messages: Array<{ mobileFiles?: RemoteSessionFile[] }> };
  const ref = result.messages.flatMap(item => item.mobileFiles ?? [])[0]!;
  expect(ref.name).toBe("notes.md");
  expect(JSON.stringify(await call("web-B", "session.snapshot", {}))).toContain("question-B");
  const data = { id: ref.id, offset: 0 };
  await expect(call("app-A", "session.file.read", data)).resolves.toMatchObject({ data: Buffer.from("body-B").toString("base64") });
  await expect(call("web-B", "session.file.read", data)).rejects.toMatchObject({ code: "UNSUPPORTED_COMMAND" });
  await expect(call("app-A", "session.file.read", data, "A")).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  archiveSession(sessionId);
  await expect(call("app-A", "session.file.read", data)).rejects.toMatchObject({ code: "SESSION_ARCHIVED" });
});
