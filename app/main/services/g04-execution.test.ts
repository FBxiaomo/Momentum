import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { archiveSession, unarchiveSession } from "./session-service";
import { MemoryService } from "./memory/service";
import { AgentService } from "./agent-service";
import type { Store } from "./store";
import { listRecoveryPoints, recoverProtectedJson } from "./config-protection";
import { lockConfigDirectory } from "./native-config-storage";
import { readCache, writeCache, writeClientCache, resetClientCache, sessionCacheOptions } from "./session-cache";
import { applySessionPermissionTransition } from "./session-permission-transition";
import { backgroundShellRegistry } from "./background-shell/registry";
import { createDelegation, resetRegistry } from "./task/registry";
import { permissionService } from "./permission/agent-permission-service";
import { autoReviewService } from "./permission/auto-review";
import * as pi from "./pi-session";

const home = vi.hoisted(() => {
  const root = process.getBuiltinModule("node:fs").mkdtempSync(
    process.getBuiltinModule("node:path").join(process.getBuiltinModule("node:os").tmpdir(), "g04-run-"));
  vi.stubEnv("MOMENTUM_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", root);
  return root;
});
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => home }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn(), broadcastEvent: vi.fn(), broadcastDesktop: vi.fn() }));
vi.mock("./sandbox/windows-command", async original => ({ ...await original<typeof import("./sandbox/windows-command")>(), stopOwnedWindowsCommands: vi.fn() }));
vi.mock("./sandbox/windows-execution-manager", async original => ({ ...await original<typeof import("./sandbox/windows-execution-manager")>(), revokeWindowsExecutionOwners: vi.fn() }));
vi.mock("./mcp-runtime", async original => ({ ...await original<typeof import("./mcp-runtime")>(), closeMcpContexts: vi.fn() }));

const a = path.join(home, "A"), b = path.join(home, "B");
const store = { getProjects: () => [], getSettings: () => ({ chatPermissionMode: "standard" }) } as unknown as Store;
const sid = "fixture";
const chat = { chatId: "live", sessionId: sid, projectPath: a, session: { isStreaming: false }, abortController: new AbortController() };
function setup(source = store) {
  vi.spyOn(MemoryService.prototype, "initialize").mockResolvedValue(undefined);
  const agent = new AgentService(source);
  const host = agent as unknown as { activeChats: Map<string, object>; launchPrompt(): void;
    ensureSessionModel(): Promise<void>; buildExtraTools(): Promise<unknown>; getModel(): Promise<unknown>; buildSystemPrompt(): string };
  host.activeChats.set(chat.chatId, chat);
  const launch = vi.spyOn(host, "launchPrompt").mockImplementation(() => {});
  const prepare = vi.spyOn(host, "ensureSessionModel").mockResolvedValue(undefined);
  vi.spyOn(host, "getModel").mockResolvedValue({ id: "model", provider: "fixture" });
  vi.spyOn(host, "buildExtraTools").mockResolvedValue({ tools: [], canUseTool: vi.fn() });
  vi.spyOn(host, "buildSystemPrompt").mockReturnValue("fixture");
  services.push({ agent, host });
  return { agent, launch, prepare, host };
}
const services: Array<{agent: AgentService; host: {activeChats: Map<string, object>}}> = [];
beforeEach(() => {
  chat.abortController = new AbortController();
  fs.mkdirSync(a, { recursive: true }); fs.mkdirSync(b, { recursive: true });
  writeCache(sid, { permissionMode: "standard" });
});
afterEach(async () => {
  for (const { agent, host } of services.splice(0)) { host.activeChats.clear(); await agent.shutdown(); }
  resetRegistry(); vi.restoreAllMocks();
});
afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

it.each(["", '{"permissionMode":"full"', "[]", '{"permissionMode":"unknown"}', '{"permissionMode":"full","model":false}'])(
  "损坏后阻断发送、切档、清空和工具，原件不变，显式恢复保留只读 · %#", async raw => {
    const { agent, launch } = setup();
    const file = path.join(home, "session-cache", sid + ".json");
    writeCache(sid, { permissionMode: "readonly", model: "saved" });
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, raw);
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => readCache(sid)).toThrow();
      expect(() => writeCache(sid, { model: "replacement" })).toThrow();
      expect(() => resetClientCache(sid)).toThrow();
      await expect(agent.sendMessage(a, "message", sid, "full", "mobile")).rejects.toThrow();
      await expect(applySessionPermissionTransition(sid, { permissionMode: "full" }, agent)).rejects.toThrow();
      await expect(permissionService.createCanUseTool(sid, a)("write", { path: "a.txt" },
        { signal: new AbortController().signal, toolUseID: "call" })).rejects.toThrow();
      expect(launch).not.toHaveBeenCalled();
      expect(fs.readFileSync(file, "utf8")).toBe(raw);
      expect(listRecoveryPoints(file, sessionCacheOptions).some(p => p.kind === "last-good")).toBe(true);
    } finally {
      const release = lockConfigDirectory(path.dirname(file));
      try { recoverProtectedJson(file, { kind: "last-good" }, sessionCacheOptions); }
      finally { release(); }
    }
    expect(fs.readFileSync(file)).toEqual(original);
    expect(readCache(sid)).toMatchObject({ permissionMode: "readonly", model: "saved" });
  });
it("原子替换失败保留只读和原件，不传播原始文件系统错误", () => {
  const file = path.join(home, "session-cache", sid + ".json");
  writeCache(sid, { permissionMode: "readonly", model: "previous" });
  const original = fs.readFileSync(file);
  const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => {
    throw Object.assign(Error("fixture-path-private"), { code: "ENOSPC" });
  });
  try {
    expect(() => writeCache(sid, { permissionMode: "full" })).toThrow(expect.objectContaining({
      code: "CONFIG_WRITE_FAILED", message: expect.not.stringContaining("fixture-path-private"),
    }));
  } finally { rename.mockRestore(); }
  expect(fs.readFileSync(file)).toEqual(original);
  expect(readCache(sid)).toMatchObject({ permissionMode: "readonly", model: "previous" });
});
it("不同项目不得复用活会话或其激活结果", async () => {
  const { agent, launch, prepare } = setup();
  expect.soft(await agent.activateSession(sid, b)).toBeNull();
  await expect(agent.sendMessage(b, "text", sid, "full", "mobile")).rejects.toThrow();
  expect(prepare).not.toHaveBeenCalled();
  expect(launch).not.toHaveBeenCalled();
  expect(readCache(sid)?.permissionMode).toBe("standard");
});
it("活会话续聊不采纳迟到的 full，缺缓存也不得提权", async () => {
  const { agent, launch } = setup();
  fs.unlinkSync(path.join(home, "session-cache", sid + ".json"));
  const close = vi.spyOn(agent, "killChat").mockResolvedValue(undefined);
  await agent.sendMessage(a, "text", sid, "full", "mobile");
  expect(launch).toHaveBeenCalledOnce();
  expect.soft(close).not.toHaveBeenCalled();
  expect(readCache(sid)?.permissionMode).toBe("readonly");
});
it("不存在的恢复目标不创建替代会话、写缓存或发起回合", async () => {
  const { agent, launch } = setup();
  vi.spyOn(pi, "findPiSessionFile").mockResolvedValue(undefined);
  const create = vi.spyOn(pi, "createPiSession").mockRejectedValue(Error("unexpected creation"));
  await expect(agent.sendMessage(a, "text", "absent", "full", undefined)).rejects.toThrow();
  expect.soft(create).not.toHaveBeenCalled();
  expect(readCache("absent")).toBeNull();
  expect(launch).not.toHaveBeenCalled();
});
it("排队消息等待模型期间授权撤销，投递前停止且保留草稿", async () => {
  const { agent, prepare, launch } = setup();
  let valid = true;
  prepare.mockImplementationOnce(async () => { valid = false; });
  const submit = agent.enqueueChatMessage.bind(agent);
  expect(submit(sid, { text: "a", prompt: "a", attaches: [] }, "pending", () => { if (!valid) throw Error("revoked"); })).toBe(true);
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  expect(launch).not.toHaveBeenCalled();
  expect(agent.getChatQueue(sid)).toMatchObject([{ id: "pending" }]);
});
it.each(["readonly", "standard", "auto-review", "full"])("合法档位保留且正文发送不切档 · %s", async mode => {
  const { agent, launch } = setup();
  writeCache(sid, { permissionMode: mode });
  await agent.sendMessage(a, "text", sid, "full", "mobile");
  expect(launch).toHaveBeenCalledOnce();
  expect(readCache(sid)?.permissionMode).toBe(mode);
});
it("串行降权撤销本会话和子任务，不停止其他项目或主回答", async () => {
  const { agent } = setup();
  const stop = vi.spyOn(backgroundShellRegistry, "stopBySession").mockImplementation(() => {});
  const own = createDelegation(sid, []);
  own.childSessionIds.push("child");
  createDelegation("other", []).childSessionIds.push("foreign");
  vi.spyOn(agent, "refreshPermissionTools").mockImplementation(() => {});
  vi.spyOn(agent, "schedulePermissionToolRebuild").mockImplementation(() => {});
  writeCache(sid, { permissionMode: "full" });
  await Promise.all(["auto-review", "standard", "readonly"].map(permissionMode =>
    applySessionPermissionTransition(sid, { permissionMode }, agent)));
  expect(readCache(sid)?.permissionMode).toBe("readonly");
  expect(stop).toHaveBeenCalledWith(sid);
  expect(stop).toHaveBeenCalledWith("child");
  expect(stop).not.toHaveBeenCalledWith("foreign");
  expect(chat.abortController.signal.aborted).toBe(false);
});
it("自动审查等待期间收紧到只读，迟到批准不触发执行", async () => {
  writeCache(sid, { permissionMode: "auto-review" });
  const review = vi.spyOn(autoReviewService, "decide").mockImplementation(async () => {
    writeCache(sid, { permissionMode: "readonly" }); return { allow: true, reason: "fixture" };
  });
  const execute = vi.fn();
  const decision = await permissionService.createCanUseTool(sid, a)("powershell", { command: "npm test" },
    { signal: new AbortController().signal, toolUseID: "fixture" });
  if (decision.behavior === "allow") execute();
  expect(review).toHaveBeenCalledOnce();
  expect(decision.behavior).toBe("deny");
  expect(execute).not.toHaveBeenCalled();
});
function registered() {
  const project = { id: "A", path: a };
  const registry = path.join(home, "projects.json");
  fs.writeFileSync(registry, JSON.stringify({ projects: [project] }));
  const source = { getProjects: () => [project], getSettings: () => ({ chatPermissionMode: "standard" }) } as unknown as Store;
  const dir = SessionManager.create(a).getSessionDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "session.jsonl");
  const timestamp = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: sid, timestamp, cwd: a }) + "\n" +
    JSON.stringify({ type: "message", id: "msg", parentId: null, timestamp, message: { role: "user", content: "fixture", timestamp: 1 } }) + "\n");
  const session = { sessionId: sid, isStreaming: false, sessionManager: { getSessionFile: () => file }, thinkingLevel: "low" };
  const result = setup(source);
  result.host.activeChats.set(chat.chatId, { ...chat, session });
  return { ...result, session, registry };
}
it.each(["archive", "remove"])("真实归属和登记表在模型等待后失效，不投递队列 · %s", async kind => {
  const { agent, launch, prepare, registry } = registered();
  prepare.mockImplementationOnce(async () => {
    if (kind === "archive") archiveSession(sid);
    else fs.writeFileSync(registry, JSON.stringify({ projects: [] }));
  });
  try {
    const publish = vi.spyOn(agent as unknown as { publishChatQueue(id: string, failed?: boolean): void }, "publishChatQueue");
    expect(agent.enqueueChatMessage(sid, { text: "q", prompt: "q", attaches: [] })).toBe(true);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(sid, true));
    expect(prepare).toHaveBeenCalledOnce();
    expect(launch).not.toHaveBeenCalled();
    expect(agent.getChatQueue(sid)).toHaveLength(1);
  } finally { unarchiveSession(sid); }
});
it("同一会话审批中收紧再切回，旧批准不复活，新请求可以执行", async () => {
  const { agent, host, session } = registered();
  host.activeChats.clear();
  writeCache(sid, { permissionMode: "auto-review", memoryMode: "off" });
  const authorize = permissionService.createCanUseTool(sid, a);
  vi.mocked(host.buildExtraTools).mockResolvedValue({ tools: [], canUseTool: authorize });
  const resume = vi.spyOn(pi, "resumePiSession").mockResolvedValue(session as never);
  vi.spyOn(agent, "revokeElevatedExecution").mockResolvedValue(undefined);
  vi.spyOn(agent, "refreshPermissionMcp").mockResolvedValue(undefined);
  await agent.sendMessage(a, "fixture", sid, "full", undefined);
  expect(readCache(sid)).toMatchObject({ permissionMode: "auto-review", memoryMode: "off" });
  const run = vi.fn();
  const check = resume.mock.calls[0]![0].canUseTool!;
  vi.spyOn(autoReviewService, "decide").mockImplementationOnce(async () => {
    await applySessionPermissionTransition(sid, { permissionMode: "standard" }, agent);
    await applySessionPermissionTransition(sid, { permissionMode: "auto-review" }, agent);
    return { allow: true, reason: "fixture" };
  }).mockResolvedValue({ allow: true, reason: "fixture" });
  async function attempt(call: string) {
    const decision = await check("powershell", { command: "npm test" }, { signal: new AbortController().signal, toolUseID: call });
    if (decision.behavior === "allow") {
      decision.assertExecutionCanStart?.();
      run();
    }
  }
  await expect(attempt("late")).rejects.toThrow("会话权限已变更");
  expect(run).not.toHaveBeenCalled();
  await attempt("fresh");
  expect(run).toHaveBeenCalledOnce();
});
it("UI 回写中的 undefined 不清除旧版只读限制", () => {
  writeCache(sid, { permissionMode: "sandbox" });
  writeClientCache(sid, { permissionMode: undefined, thinkingLevel: "low" });
  expect(readCache(sid)?.permissionMode).toBe("sandbox");
});
it("无效切档请求不能把只读重置为标准", async () => {
  const { agent } = setup();
  writeCache(sid, { permissionMode: "restricted" });
  await expect(applySessionPermissionTransition(sid, { permissionMode: "unknown" }, agent)).rejects.toThrow();
  expect(readCache(sid)?.permissionMode).toBe("restricted");
});
