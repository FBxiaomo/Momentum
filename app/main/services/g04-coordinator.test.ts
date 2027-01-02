import path from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import type { AgentService } from "./agent-service";
import type { ProjectService } from "./project-service";
import { SessionCoordinator } from "./session-coordinator";
import { RemoteCommandRouter } from "./remote-command-router";
import type { Store } from "./store";
import type { RemoteCommandEnvelope } from "../../shared/remote-protocol";

const io = vi.hoisted(() => ({
  info: vi.fn(), messages: vi.fn(), list: vi.fn(), cache: vi.fn(), stream: vi.fn(), live: vi.fn(),
}));
vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./agent-service", () => ({ getPendingAskSnapshots: () => [] }));
vi.mock("./pi-session-dir", () => ({ ensureSessionManagerClass: async () => undefined }));
vi.mock("./project-session-ownership", () => ({
  sessionProjectPath: (p: string) => p,
  inspectProjectHistory: () => ({ owned: [{ sessionId: "same" }] }),
  inspectProjectSession: () => ({ ok: true, session: { sessionId: "same", file: "fixture" } }),
}));
vi.mock("./session-service", () => ({ getSessionInfo: io.info, getSessionMessages: io.messages, listSessions: io.list }));
vi.mock("./session-cache", () => ({ readCache: io.cache }));
vi.mock("./window-manager", () => ({ listOpenProjectIds: () => ["A"] }));
vi.mock("./background-shell/registry", () => ({ backgroundShellRegistry: { list: () => [] } }));
vi.mock("./task/registry", () => ({ getRunningSummary: () => ({ tasks: [] }) }));

const roots = new Map<string, string>();
const a = path.resolve("fixtures", "a-b");
const b = path.resolve("fixtures", "a", "b");
const agent = { getChatStatus: () => "idle", getThinkingInfo: () => null, peekBufferedStream: io.stream,
  findActiveChat: io.live } as unknown as AgentService;
const coordinator = new SessionCoordinator({ getListed: (id: string) =>
  roots.has(id) ? { id, path: roots.get(id), exists: true } : undefined } as unknown as ProjectService, agent);
const router = new RemoteCommandRouter(coordinator, agent, { getSettings: () => ({}) } as unknown as Store);
const row = { sessionId: "same", title: "fixture", updatedAt: 1 };
const snapshot = (device: string, projectId = "B", authorized = () => true) => router.handle(device, {
  version: 1, connectionId: device + "-connection", requestId: "r", kind: "command", sequence: 1, sentAt: 1,
  projectId, sessionId: "same", payload: { command: "session.snapshot", data: device.startsWith("web-") ? {} : { view: "android" } },
} satisfies RemoteCommandEnvelope, authorized);

beforeEach(() => {
  vi.resetAllMocks();
  roots.set("A", a);
  roots.set("B", b);
  io.info.mockResolvedValue(row);
  io.messages.mockResolvedValue([]);
  io.list.mockResolvedValue([row]);
  io.cache.mockReturnValue({ permissionMode: "readonly" });
  io.stream.mockReturnValue([]);
});

for (const device of ["app-A", "web-B"]) {
  it(device + " 访问未开窗的合法项目，另一设备撤销不受影响", async () => {
    await expect(snapshot(device, "A", () => false)).rejects.toMatchObject({ code: "DEVICE_REVOKED" });
    await expect(snapshot(device)).resolves.toMatchObject({ session: row, cache: { permissionMode: "readonly" } });
    expect(io.messages.mock.calls[0]?.[1]).toBe(b);
  });
  it(device + " 读取中移除项目不再返回消息、缓存或后台任务", async () => {
    io.messages.mockImplementation(async () => { roots.delete("B"); return []; });
    await expect(snapshot(device)).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    expect(io.cache).not.toHaveBeenCalled();
    expect(io.stream).not.toHaveBeenCalled();
  });
  it(device + " 有同 ID 的其他项目活跃会话时拒绝混入其状态", async () => {
    io.live.mockReturnValue({ sessionId: "same", projectPath: a });
    await expect(snapshot(device)).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    expect(io.messages).not.toHaveBeenCalled();
    expect(io.cache).not.toHaveBeenCalled();
  });
  it(device + " 归属查询期间路径改变即拒绝", async () => {
    io.info.mockImplementation(async () => { roots.set("B", a); return row; });
    await expect(snapshot(device)).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    expect(io.messages).not.toHaveBeenCalled();
  });
}
it("App 等待正文期间归档，禁止交付快照", async () => {
  io.messages.mockImplementation(async () => { io.info.mockResolvedValue({ ...row, archivedAt: 12 }); return []; });
  await expect(snapshot("app-A")).rejects.toMatchObject({ code: "SESSION_ARCHIVED" });
  expect(io.cache).not.toHaveBeenCalled();
});
it.each(["summary", "history", "archived"])("等待列表期间项目移除不泄露标题 · %s", async kind => {
  io.list.mockImplementation(async () => { roots.delete("A"); return [{ ...row, archivedAt: kind === "archived" ? 1 : undefined }]; });
  await expect(kind === "archived" ? coordinator.listArchivedTitles("A") :
    coordinator.listProjectSessions("A", kind === "summary")).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
});
it("两个设备并存，撤销旧连接后新连接可用", async () => {
  let generation = 1;
  io.messages.mockImplementationOnce(async () => { generation++; return []; });
  await expect(snapshot("web-B", "A", () => generation === 1)).rejects.toMatchObject({ code: "DEVICE_REVOKED" });
  await expect(snapshot("web-B", "A", () => generation === 2)).resolves.toMatchObject({ session: row });
  await expect(snapshot("app-A", "B")).resolves.toMatchObject({ session: row });
});
