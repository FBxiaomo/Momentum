import { describe, expect, it, vi } from "vitest";
import { SessionCoordinator } from "./session-coordinator";
import { getSessionInfo, getSessionMessages, listSessions } from "./session-service";
import type { AgentService } from "./agent-service";
import type { ProjectService } from "./project-service";

vi.mock("./agent-service", () => ({ getPendingAskSnapshots: (sessionId?: string) => sessionId ? [] : [{ sessionId: "run" }] }));
vi.mock("./pi-session-dir", () => ({ ensureSessionManagerClass: async () => undefined }));
vi.mock("./project-session-ownership", () => ({
  inspectProjectHistory: () => ({
    owned: ["archived", "recent", "active", "run", "visible", "s"].map(sessionId => ({ sessionId })),
  }),
  inspectProjectSession: (_scope: unknown, sessionId: string) => ({
    ok: true, session: { sessionId, file: sessionId + ".jsonl" },
  }),
}));
vi.mock("./window-manager", () => ({ listOpenProjectIds: () => ["project-1"] }));
vi.mock("./session-service", () => ({
  getSessionInfo: vi.fn(),
  getSessionMessages: vi.fn(),
  listSessions: vi.fn(),
}));
vi.mock("./session-cache", () => ({ readCache: () => null }));
vi.mock("./background-shell/registry", () => ({ backgroundShellRegistry: { list: () => [] } }));
vi.mock("./task/registry", () => ({ getRunningSummary: () => ({ tasks: [] }) }));

describe("手机归档", () => {
  it("只取归档标题，恢复前拒绝打开正文", async () => {
    const coordinator = new SessionCoordinator(
      { getListed: () => ({ id: "project", path: "/tmp/title-only" }) } as unknown as ProjectService,
      { findActiveChat: () => undefined } as unknown as AgentService,
    );
    const archived = { sessionId: "archived", title: "旧会话", archivedAt: 50, lastMessage: "private content" };
    vi.mocked(listSessions).mockResolvedValueOnce([
      { sessionId: "active", title: "当前" }, archived,
      { sessionId: "recent", title: "最近归档", archivedAt: 100, path: "private" },
    ] as unknown as Awaited<ReturnType<typeof listSessions>>);
    vi.mocked(getSessionMessages).mockClear();
    await expect(coordinator.listArchivedTitles("project")).resolves.toEqual([
      { sessionId: "recent", title: "最近归档" }, { sessionId: "archived", title: "旧会话" },
    ]);
    expect(listSessions).toHaveBeenLastCalledWith("/tmp/title-only", { includePreview: false });
    vi.mocked(getSessionInfo).mockResolvedValueOnce(archived as Awaited<ReturnType<typeof getSessionInfo>>);
    await expect(coordinator.getSessionSnapshot("project", "archived", true)).rejects.toMatchObject({ code: "SESSION_ARCHIVED" });
    expect(getSessionMessages).not.toHaveBeenCalled();
  });
});

describe("远程快照 usage", () => {
  it("assistant 历史消息与流式事件字段一致，不修改桌面读取到的原对象", async () => {
    const nativeMessage = { role: "assistant", content: [], usage: { input: 12, output: 8, cacheRead: 4, cacheWrite: 2 } };
    const nativeEntry = { type: "assistant", uuid: "a", session_id: "s", message: nativeMessage, parent_tool_use_id: null };
    vi.mocked(getSessionInfo).mockResolvedValue({ sessionId: "s" } as Awaited<ReturnType<typeof getSessionInfo>>);
    vi.mocked(getSessionMessages).mockResolvedValue([nativeEntry] as Awaited<ReturnType<typeof getSessionMessages>>);
    const coordinator = new SessionCoordinator(
      { getListed: () => ({ id: "project-1", path: "/tmp/p", exists: true }) } as unknown as ProjectService,
      { findActiveChat: () => undefined, getChatStatus: () => "idle", getThinkingInfo: () => null, peekBufferedStream: () => [] } as unknown as AgentService,
    );

    const snapshot = await coordinator.getSessionSnapshot("project-1", "s");
    expect((snapshot.messages[0].message as typeof nativeMessage).usage).toEqual({
      inputTokens: 12, outputTokens: 8, cacheReadTokens: 4, cacheWriteTokens: 2,
    });
    expect(nativeMessage.usage).toEqual({ input: 12, output: 8, cacheRead: 4, cacheWrite: 2 });
  });

  it("Android only receives visible history, retaining text and user image attachments without mutating Web history", async () => {
    const entry = (type: string, content: unknown, details?: unknown) => ({
      type, uuid: type, session_id: "s", message: { content, details }, parent_tool_use_id: null,
    });
    const image = { type: "image", data: "test-image", mimeType: "image/png" };
    const text = { type: "text", text: "shown" };
    const tool = { type: "tool_use", input: { output: "x".repeat(1024 * 1024) } };
    const entries = [entry("user", [text, image], { attachments: [{ name: "image.png", kind: "image" }] }),
      entry("assistant", [tool, text]), entry("toolResult", [tool]), entry("modelChange", "model")];
    vi.mocked(getSessionInfo).mockResolvedValue({ sessionId: "s" } as Awaited<ReturnType<typeof getSessionInfo>>);
    vi.mocked(getSessionMessages).mockResolvedValue(entries as Awaited<ReturnType<typeof getSessionMessages>>);
    const coordinator = new SessionCoordinator(
      { getListed: () => ({ id: "project-1", path: "/tmp/p", exists: true }) } as unknown as ProjectService,
      { findActiveChat: () => undefined, getChatStatus: () => "idle", getThinkingInfo: () => null, peekBufferedStream: () => [] } as unknown as AgentService,
    );
    const compact = await coordinator.getSessionSnapshot("project-1", "s", true);
    const full = await coordinator.getSessionSnapshot("project-1", "s");
    expect(compact.messages).toEqual([entries[0], entry("assistant", [text])]);
    expect(full.messages).toEqual(entries);
    expect(JSON.stringify(compact.messages).length).toBeLessThan(1000);
    expect(JSON.stringify(full.messages).length).toBeGreaterThan(2 * 1024 * 1024);
  });
  it("returns the newest visible Android turns, extends an anchored window and restores only the current public reply", async () => {
    const all = Array.from({length: 101}, (_, i) => ({ type: "user", uuid: String(i), session_id: "s",
      message: {content: "text-" + i}, parent_tool_use_id: null }));
    const tools = Array.from({length: 57}, (_, i) => ({ type: "assistant", uuid: "t" + i, session_id: "s",
      message: {content: [{type: "tool_use", input: {opaque: "tool contents"}}]}, parent_tool_use_id: null }));
    const entries = [...all, ...tools] as unknown as Awaited<ReturnType<typeof getSessionMessages>>;
    vi.mocked(getSessionInfo).mockResolvedValue({ sessionId: "s" } as Awaited<ReturnType<typeof getSessionInfo>>);
    vi.mocked(getSessionMessages).mockResolvedValue(entries);
    const buffer = [{type: "message", partial:true, blocks:[{type: "text", text:"earlier partial"}]},
      {type: "message", partial:true, eventSequence:34, blocks:[
        {type:"text",text:"current public reply"}, {type:"tool_use",input:{opaque:"debug-only"}}]},
      {type: "tool_progress", output:"large trace"}];
    const c = new SessionCoordinator(
      {getListed: () => ({id:"p",path:"/tmp/p",exists:true})} as unknown as ProjectService,
      {findActiveChat: () => undefined, getChatStatus: () => "running", getThinkingInfo: () => null, peekBufferedStream: () => buffer} as unknown as AgentService);
    const first = await c.getSessionSnapshot("p","s",true,48);
    expect(first.history).toEqual({hasEarlier:true, pageable:true});
    expect(first.messages.map(m=>m.uuid)).toEqual(all.slice(-48).map(m=>m.uuid));
    expect(first.bufferedEvents).toEqual([{type:"message",partial:true,eventSequence:34,blocks:[{type:"text",text:"current public reply"}]}]);
    const next = await c.getSessionSnapshot("p","s",true,96);
    expect(next.messages.map(m=>m.uuid)).toEqual(all.slice(-96).map(m=>m.uuid));
    const anchored = await c.getSessionSnapshot("p","s",true,48,next.messages[0].uuid);
    expect(anchored.messages.map(m=>m.uuid)).toEqual(next.messages.map(m=>m.uuid));
    expect((await c.getSessionSnapshot("p","s",true,144)).history).toEqual({hasEarlier:false, pageable:true});
    const earlier = await c.getSessionSnapshot("p", "s", true, 48, "0", true, { beforeId: "53", size: 48 });
    expect(earlier.history).toEqual({ hasEarlier: true, beforeId: "53", pageable: true });
    expect(earlier.messages.map(row => row.uuid)).toEqual(all.slice(5, 53).map(row => row.uuid));
    const oldest = await c.getSessionSnapshot("p", "s", true, undefined, undefined, true, { beforeId: "5", size: 48 });
    expect(oldest.history).toEqual({ hasEarlier: false, beforeId: "5", pageable: true });
    expect(oldest.messages.map(row => row.uuid)).toEqual(["0", "1", "2", "3", "4"]);
    const start = await c.getSessionSnapshot("p", "s", true, undefined, undefined, true, { beforeId: "0", size: 3 });
    expect(start.messages).toEqual([]);
    expect(start.history?.hasEarlier).toBe(false);
    await expect(c.getSessionSnapshot("p", "s", true, undefined, undefined, true, { beforeId: "deleted", size: 1 }))
      .rejects.toMatchObject({ code: "HISTORY_ANCHOR_MISSING" });
    const full = await c.getSessionSnapshot("p","s");
    expect(full.messages).toHaveLength(158);
    expect(full.history).toBeUndefined();
    expect(full.bufferedEvents).toBe(buffer);
    buffer.push({type: "turn_end", output:"done"});
    expect((await c.getSessionSnapshot("p","s",true,48)).bufferedEvents).toEqual([]);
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
      { findActiveChat: () => undefined, getChatStatus: (id: string) => id === "run" ? "running" : "idle" } as unknown as AgentService,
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
      { findActiveChat: () => undefined, getChatStatus: () => "idle", getThinkingInfo: () => null, peekBufferedStream: () => [] } as unknown as AgentService,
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
