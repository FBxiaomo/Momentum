import { describe, expect, it, vi } from "vitest";
import { SessionCoordinator } from "./session-coordinator";
import { getSessionInfo, getSessionMessages, listSessions } from "./session-service";
import type { AgentService } from "./agent-service";
import type { ProjectService } from "./project-service";

vi.mock("./agent-service", () => ({ getPendingAskSnapshots: () => [] }));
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
      { get: () => ({ id: "project-1", path: "/tmp/p", exists: true }) } as unknown as ProjectService,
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
      { get: () => ({ id: "project-1", path: "/tmp/p", exists: true }) } as unknown as ProjectService,
      { getChatStatus: (id: string) => id === "run" ? "running" : "idle" } as unknown as AgentService,
    );
    expect(await coordinator.listProjectSessions("project-1", true)).toEqual([
      { ...rows[0], status: "running" }, { ...rows[1], status: "idle" },
    ]);
    expect(listSessions).toHaveBeenLastCalledWith("/tmp/p", { includePreview: false });
    await coordinator.listProjectSessions("project-1");
    expect(listSessions).toHaveBeenLastCalledWith("/tmp/p", { includePreview: true });
    expect(rows[0]).not.toHaveProperty("status");
  });
});
