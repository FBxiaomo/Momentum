import { describe, expect, it, vi } from "vitest";
import { SessionCoordinator } from "./session-coordinator";
import { getSessionInfo, getSessionMessages, listSessions } from "./session-service";
import type { AgentService } from "./agent-service";
import type { ProjectService } from "./project-service";

vi.mock("./agent-service", () => ({ getPendingAskSnapshots: (sessionId?: string) => sessionId ? [] : [{ sessionId: "run" }] }));
vi.mock("./window-manager", () => ({ listOpenProjectIds: () => ["project-1"] }));
vi.mock("./session-service", () => ({
  getSessionInfo: vi.fn(),
  getSessionMessages: vi.fn(),
  listSessions: vi.fn(),
}));
vi.mock("./session-cache", () => ({ readCache: () => null }));
vi.mock("./background-shell/registry", () => ({ backgroundShellRegistry: { list: () => [] } }));
vi.mock("./task/registry", () => ({ getRunningSummary: () => ({ tasks: [] }) }));

describe("远程快照 usage", () => {
  it("assistant 历史消息与流式事件字段一致，不修改桌面读取到的原对象", async () => {
    const nativeMessage = { role: "assistant", content: [], usage: { input: 12, output: 8, cacheRead: 4, cacheWrite: 2 } };
    const nativeEntry = { type: "assistant", uuid: "a", session_id: "s", message: nativeMessage, parent_tool_use_id: null };
    vi.mocked(getSessionInfo).mockResolvedValue({ sessionId: "s" } as Awaited<ReturnType<typeof getSessionInfo>>);
    vi.mocked(getSessionMessages).mockResolvedValue([nativeEntry] as Awaited<ReturnType<typeof getSessionMessages>>);
    const coordinator = new SessionCoordinator(
      { getListed: () => ({ id: "project-1", path: "/tmp/p", exists: true }) } as unknown as ProjectService,
      { getChatStatus: () => "idle", getThinkingInfo: () => null, peekBufferedStream: () => [] } as unknown as AgentService,
    );

    const snapshot = await coordinator.getSessionSnapshot("project-1", "s");
    expect((snapshot.messages[0].message as typeof nativeMessage).usage).toEqual({
      inputTokens: 12, outputTokens: 8, cacheReadTokens: 4, cacheWriteTokens: 2,
    });
    expect(nativeMessage.usage).toEqual({ input: 12, output: 8, cacheRead: 4, cacheWrite: 2 });
  });
});

describe("手机会话列表", () => {
  it("原生 App 使用无预览摘要并携带权威运行态，保留 Web 归档信息", async () => {
    const rows = [
      { sessionId: "run", title: "running", createdAt: 1, updatedAt: 2, messageCount: 1 },
      { sessionId: "archived", title: "archived", createdAt: 1, updatedAt: 2, messageCount: 1, archivedAt: 3 },
    ];
    vi.mocked(listSessions).mockResolvedValue(rows);
    const coordinator = new SessionCoordinator(
      {
        getListed: () => ({ id: "project-1", path: "/tmp/p", exists: true }),
        list: () => [{ id: "project-1", name: "Project", status: "setup", exists: true }],
      } as unknown as ProjectService,
      { getChatStatus: (id: string) => id === "run" ? "running" : "idle" } as unknown as AgentService,
    );
    expect(await coordinator.listProjectSessions("project-1", true)).toEqual([
      { sessionId: "run", title: "running", updatedAt: 2, status: "running", awaitingInput: true },
    ]);
    expect(listSessions).toHaveBeenLastCalledWith("/tmp/p", { includePreview: false });
    expect(await coordinator.listProjectSessions("project-1")).toEqual([
      { ...rows[0], status: "running" }, { ...rows[1], status: "idle" },
    ]);
    expect(listSessions).toHaveBeenLastCalledWith("/tmp/p", { includePreview: true });
    expect(rows[0]).not.toHaveProperty("status");
  });

  it("未开窗的可见项目支持摘要、完整历史、快照和会话校验，拒绝隐藏项目和跨项目会话", async () => {
    const known = { id: "closed-project", name: "Closed", status: "setup", path: "/tmp/closed", exists: true };
    const getListed = vi.fn((id: string) => id === known.id ? known : undefined);
    const coordinator = new SessionCoordinator(
      { getListed, list: () => [known] } as unknown as ProjectService,
      { getChatStatus: () => "idle", getThinkingInfo: () => null, peekBufferedStream: () => [] } as unknown as AgentService,
    );
    vi.mocked(listSessions).mockResolvedValue([{
      sessionId: "visible", title: "Visible", createdAt: 1, updatedAt: 2, messageCount: 1,
      lastMessage: "private message", pinnedAt: 3,
    }]);
    expect(await coordinator.listProjectSessions(known.id, true)).toEqual([
      { sessionId: "visible", title: "Visible", updatedAt: 2, status: "idle", awaitingInput: false },
    ]);
    expect(listSessions).toHaveBeenLastCalledWith(known.path, { includePreview: false });
    vi.mocked(listSessions).mockClear();
    await expect(coordinator.listProjectSessions("unknown-project", true)).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    await expect(coordinator.getSessionSnapshot("unknown-project", "visible")).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    expect(listSessions).not.toHaveBeenCalled();
    await expect(coordinator.listProjectSessions(known.id)).resolves.toMatchObject([{ sessionId: "visible", lastMessage: "private message" }]);
    vi.mocked(getSessionInfo).mockResolvedValueOnce(null);
    vi.mocked(getSessionMessages).mockClear();
    await expect(coordinator.getSessionSnapshot(known.id, "foreign")).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    expect(getSessionMessages).not.toHaveBeenCalled();
    vi.mocked(getSessionInfo).mockResolvedValueOnce({ sessionId: "visible" } as Awaited<ReturnType<typeof getSessionInfo>>);
    vi.mocked(getSessionMessages).mockResolvedValueOnce([]);
    await expect(coordinator.getSessionSnapshot(known.id, "visible")).resolves.toMatchObject({ session: { sessionId: "visible" } });
    expect(getSessionMessages).toHaveBeenCalledWith("visible", known.path);
  });
});
