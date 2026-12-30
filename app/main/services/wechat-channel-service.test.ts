import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { WechatChannelService, type WechatChannelDeps } from "./wechat-channel-service";
import type { AgentService } from "./agent-service";
import { appEventBus } from "./app-event-bus";
import { ILinkClient } from "./wechat-ilink/client";

/**
 * 微信通道 ↔ Agent 事件桥的集成测试。
 *
 * 这里的断言针对本轮实现中最容易错的三个点（改前会挂、改后必须绿）：
 * 1. 终结信号是 `agent:stream` 的 `turn_end`，不是 `agent:exit`——后者任何会话（含
 *    worker 的 runId-only 载荷）都会发，用它做信号会误触发等待中的回合。
 * 2. `message_update` 帧携带**累计全文**，收集器必须「覆盖」而不是「拼接」，
 *    否则最终回复是 "你好你好你好，这里是 Momentum" 这类重复文本。
 * 3. 错误回合：error 事件先到、turn_end 后到，必须由 turn_end 统一结算并带上原因。
 */

/** 最小可用的 AgentService 替身：只实现微信通道用到的三个方法。 */
function fakeAgentService() {
  const sends: Array<{ projectPath: string; message: string; resumeSessionId: string | null; permission: string; model?: string }> = [];
  let status: "running" | "idle" = "running";
  let nextSeq = 1;
  let failOnResumeId: string | null = null;
  return {
    sends,
    setStatus(next: "running" | "idle") { status = next; },
    setFailOnResumeId(id: string | null) { failOnResumeId = id; },
    sendMessage: async (projectPath: string, message: string, resumeSessionId: string | null, permission: string, _win: unknown, model?: string) => {
      if (resumeSessionId && resumeSessionId === failOnResumeId) {
        throw new Error("会话已删除");
      }
      sends.push({ projectPath, message, resumeSessionId, permission, model });
      const sessionId = resumeSessionId ?? `session-${nextSeq++}`;
      return { chatId: `chat-${sends.length}`, sessionId };
    },
    getChatStatus: (_sessionId: string) => status,
    peekBufferedStream: (_sessionId: string) => [],
  };
}

type FakeAgent = ReturnType<typeof fakeAgentService>;

function makeService(agent: FakeAgent, extra?: Partial<WechatChannelDeps>) {
  const deps: WechatChannelDeps = {
    agentService: agent as unknown as AgentService,
    resolveProjectPath: () => "/projects/mlin-workspace",
    resolvePermissionMode: () => "standard",
    resolveModel: () => undefined,
    ...extra,
  };
  return new WechatChannelService(deps);
}

/** 直接驱动被测私有路径：模拟一轮回合的事件序列。 */
function emitStream(payload: Record<string, unknown>): void {
  appEventBus.publish("agent:stream", payload);
}

describe("微信通道 Agent 回合事件桥", () => {
  let tempHome = "";
  let prevHome: string | undefined;

  beforeEach(() => {
    prevHome = process.env.MOMENTUM_HOME;
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-wechat-test-"));
    process.env.MOMENTUM_HOME = tempHome;
    vi.useFakeTimers();
    // 阻断真实网络请求：getupdates 挂起至 signal 中止，避免 pollLoop 空转；其余接口（如 setTyping）立即失败降级。
    vi.stubGlobal("fetch", vi.fn((input: unknown, init?: { signal?: AbortSignal }) => {
      if (String(input).includes("getupdates")) {
        return new Promise<never>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () => reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
          if (signal?.aborted) { onAbort(); return; }
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
      return Promise.reject(new TypeError("network disabled in test"));
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    if (prevHome === undefined) delete process.env.MOMENTUM_HOME;
    else process.env.MOMENTUM_HOME = prevHome;
    fs.rmSync(tempHome, { recursive: true, force: true });
  });

  it("keeps the polling deadline when the channel also supplies a stop signal", async () => {
    const deadline = new AbortController();
    const stop = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    try {
      const client = new ILinkClient({ baseUrl: "https://x.example.invalid" });
      const result = client.getUpdates("cursor", 35000, stop.signal);
      expect(timeout).toHaveBeenCalledWith(35000);
      deadline.abort(new DOMException("timeout", "TimeoutError"));
      await expect(result).resolves.toMatchObject({ msgs: [], get_updates_buf: "cursor", localTimeout: true });
      expect(stop.signal.aborted).toBe(false);
      timeout.mockReturnValue(new AbortController().signal);
      const stopped = client.getUpdates("cursor", 35000, stop.signal);
      stop.abort();
      await expect(stopped).rejects.toMatchObject({ name: "AbortError" });
    } finally { timeout.mockRestore(); }
  });

  it("reports backoff and recovery after TLS resets without logging private error details", async () => {
    const logError = vi.fn(), log = vi.fn();
    const service = makeService(fakeAgentService(), { logError, log });
    const reset = new TypeError("fetch failed", { cause: new Error("before secure TLS connection SECRET") });
    vi.mocked(fetch).mockRejectedValueOnce(reset).mockRejectedValueOnce(reset).mockRejectedValueOnce(reset)
      .mockRejectedValueOnce(new DOMException("normal long poll timeout", "TimeoutError"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ret: 0, msgs: [] })));
    await service.start({ accountId: "poll-test", token: "fake", baseUrl: "https://x.example.invalid", userId: "", savedAt: "" });
    try {
      await vi.advanceTimersByTimeAsync(4000);
      expect(logError).toHaveBeenCalledTimes(3);
      expect(logError.mock.calls[2]?.[0]).toMatch(/TLS.*30 秒后自动重试/);
      expect(logError.mock.calls.flat().join(" ")).not.toContain("SECRET");
      expect(log).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(30000);
      expect(log).toHaveBeenCalledWith("微信轮询已恢复");
      expect(service.getStatus().running).toBe(true);
    } finally { await service.stop(); }
  });

  it("Squad 提醒只发给已确认的账号与私聊，不回退到其他联系人", async () => {
    const service = makeService(fakeAgentService());
    expect(service.squadTarget()).toBeUndefined();
    const account = { accountId: "squad-test-account", token: "fake", baseUrl: "https://x.example.invalid", userId: "", savedAt: "" };
    await service.start(account);
    const state = service as unknown as {
      lastPeerId: string; rememberContextToken(peer: string, value: string): void;
      sendChunk(peer: string, message: string, token?: string): Promise<{ ok: boolean }>;
    };
    const send = vi.spyOn(state, "sendChunk").mockResolvedValue({ ok: true });
    try {
      state.lastPeerId = "first-test-peer";
      expect(service.squadTarget()).toBeUndefined();
      state.rememberContextToken(state.lastPeerId, "opaque-1");
      const first = service.squadTarget()!;
      expect(JSON.stringify(first)).not.toContain(state.lastPeerId);
      expect(JSON.stringify(first)).not.toContain(account.accountId);
      expect(JSON.stringify(first)).not.toContain("opaque-1");
      expect(await service.notifySquad(first.key, "fixed notice")).toBe(true);
      expect(send).toHaveBeenCalledWith(state.lastPeerId, "fixed notice", "opaque-1");
      state.lastPeerId = "next-test-peer";
      state.rememberContextToken(state.lastPeerId, "opaque-2");
      expect(await service.notifySquad(first.key, "fixed notice")).toBe(false);
      const second = service.squadTarget()!;
      expect(second.key).not.toBe(first.key);
      await service.stop();
      expect(await service.notifySquad(second.key, "fixed notice")).toBe(false);
      await service.start({ ...account, accountId: "other-account" });
      state.lastPeerId = "next-test-peer";
      state.rememberContextToken(state.lastPeerId, "opaque-3");
      expect(await service.notifySquad(second.key, "fixed notice")).toBe(false);
      expect(send).toHaveBeenCalledTimes(1);
    } finally { await service.stop(); }
  });

  it("流式帧按覆盖收集，turn_end 结算，回复为最终全文而非拼接", async () => {
    const agent = fakeAgentService();
    const service = makeService(agent);
    // start 需要凭证；这里只测事件桥——直接启动（store 调用会走真实 fs，凭证是伪造的，
    // 但 loadXxx 系列对缺失文件安全返回空值，不会崩）。
    await service.start({ accountId: "test@im.bot", token: "tok", baseUrl: "https://x.example.com", userId: "", savedAt: "" });

    const replyPromise = service.waitForTurnForTest("session-1", () => agent.getChatStatus("session-1"));

    // 三帧累计全文：正确实现取最后一帧，错误实现拼接三帧
    emitStream({ type: "message", sessionId: "session-1", blocks: [{ type: "text", text: "你好" }], partial: true });
    emitStream({ type: "message", sessionId: "session-1", blocks: [{ type: "text", text: "你好，这" }], partial: true });
    emitStream({ type: "message", sessionId: "session-1", blocks: [{ type: "text", text: "你好，这里是 Momentum" }], partial: false });
    agent.setStatus("idle");
    emitStream({ type: "turn_end", sessionId: "session-1", outcome: "completed" });

    const reply = await replyPromise;
    expect(reply).toBe("你好，这里是 Momentum");
    await service.stop();
  });

  it("其它会话的 turn_end 不误触发等待中的回合", async () => {
    const agent = fakeAgentService();
    const service = makeService(agent);
    await service.start({ accountId: "test@im.bot", token: "tok", baseUrl: "https://x.example.com", userId: "", savedAt: "" });

    const replyPromise = service.waitForTurnForTest("session-1", () => agent.getChatStatus("session-1"));
    // 无关会话先结束（改前用 agent:exit 时这里就会误触发；turn_end 同样要按 sessionId 过滤）
    emitStream({ type: "turn_end", sessionId: "session-other", outcome: "completed" });
    emitStream({ type: "message", sessionId: "session-1", blocks: [{ type: "text", text: "结果" }] });
    agent.setStatus("idle");
    emitStream({ type: "turn_end", sessionId: "session-1", outcome: "completed" });

    const reply = await replyPromise;
    expect(reply).toBe("结果");
    await service.stop();
  });

  it("错误回合由 turn_end 结算并带上 error 原因", async () => {
    const agent = fakeAgentService();
    const service = makeService(agent);
    await service.start({ accountId: "test@im.bot", token: "tok", baseUrl: "https://x.example.com", userId: "", savedAt: "" });

    const replyPromise = service.waitForTurnForTest("session-1", () => agent.getChatStatus("session-1"));
    emitStream({ type: "error", sessionId: "session-1", message: "API 额度用完" });
    agent.setStatus("idle");
    emitStream({ type: "turn_end", sessionId: "session-1", outcome: "failed" });

    const reply = await replyPromise;
    expect(reply).toBe("处理失败：API 额度用完");
    await service.stop();
  });

  it("回合等待超时按已收集内容返回，不永久挂起", async () => {
    const agent = fakeAgentService();
    const service = makeService(agent);
    await service.start({ accountId: "test@im.bot", token: "tok", baseUrl: "https://x.example.com", userId: "", savedAt: "" });

    const replyPromise = service.waitForTurnForTest("session-1", () => "running");
    emitStream({ type: "message", sessionId: "session-1", blocks: [{ type: "text", text: "部分输出" }] });

    vi.advanceTimersByTime(10 * 60_000 + 100);
    const reply = await replyPromise;
    expect(reply).toBe("部分输出");
    await service.stop();
  });

  it("sendMessage 以当前权限模式与项目路径投递", async () => {
    // 该用例使用真实 setTimeout 轮询等待异步 sendMessage 入队；fetch 已在 beforeEach 中拦截为即时失败。
    vi.useRealTimers();
    const agent = fakeAgentService();
    const service = makeService(agent);
    await service.start({ accountId: "test@im.bot", token: "tok", baseUrl: "https://x.example.com", userId: "", savedAt: "" });

    // runAgentTurn 内部：sendMessage → waitForTurn(isRunning 恒 running) → 10min 超时。
    // 不等它完整走完（太慢）——sendMessage 的参数断言在发出后即成立。
    void service.runAgentTurnForTest("peer-1", "/projects/demo", "你好").catch(() => undefined);
    // 轮询直到替身收到 sendMessage（真实 fetch 超时前它一定已被调用）
    for (let i = 0; i < 100 && agent.sends.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(agent.sends).toHaveLength(1);
    expect(agent.sends[0]).toMatchObject({ projectPath: "/projects/demo", message: "你好", permission: "standard" });
    await service.stop();
  });

  it("手机请求在出队时核对本次授权，失败不会替换主会话或重新发起", async () => {
    const agent = fakeAgentService();
    const send = vi.spyOn(agent, "sendMessage").mockRejectedValue(new Error("工作区暂不可用"));
    const bind = vi.fn();
    const service = makeService(agent, { resolvePrimarySessionId: () => "mlin-primary", onPrimarySessionBound: bind });
    await expect(service.runMobileTurn("/projects/demo", "手机请求", () => false)).rejects.toThrow("授权已结束");
    expect(send).not.toHaveBeenCalled();
    await expect(service.runMobileTurn("/projects/demo", "手机请求", () => true)).rejects.toThrow("工作区暂不可用");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.slice(0, 3)).toEqual(["/projects/demo", "手机请求", "mlin-primary"]);
    expect(bind).not.toHaveBeenCalled();
    await service.stop();
  });

  it("指定项目会话的定时任务失败后保留 Mlin 主会话绑定", async () => {
    const scheduled = vi.fn(async () => { throw new Error("目标会话正在回复"); });
    const agent = Object.assign(fakeAgentService(), { sendScheduledMessage: scheduled });
    const bind = vi.fn();
    const service = makeService(agent, { resolvePrimarySessionId: () => "mlin-primary", onPrimarySessionBound: bind });
    await expect(service.runAssistantTurn("/projects/demo", "定时检查", "target-chat")).rejects.toThrow("目标会话正在回复");
    expect(scheduled).toHaveBeenCalledExactlyOnceWith("/projects/demo", "定时检查", "target-chat");
    expect(agent.sends).toHaveLength(0);
    expect(bind).not.toHaveBeenCalled();
  });

  it("Mlin 专属连续对话：首轮绑定主会话，后续消息复用同一 sessionId，/new 后开启新会话", async () => {
    vi.useRealTimers();
    const agent = fakeAgentService();
    agent.setStatus("idle");
    let primarySessionId: string | null = null;
    const dispatched: Array<{ sessionId: string; text: string }> = [];
    const service = makeService(agent, {
      resolvePrimarySessionId: () => primarySessionId,
      onPrimarySessionBound: (sid) => { primarySessionId = sid; },
      onUserMessageDispatched: ({ sessionId, text }) => dispatched.push({ sessionId, text }),
    });
    await service.start({ accountId: "test@im.bot", token: "tok", baseUrl: "https://x.example.com", userId: "", savedAt: "" });

    // 第 1 条消息：尚未绑定 → resumeSessionId=null → 绑定 session-1
    await service.handleMessageForTest({
      message_id: "m-1",
      message_type: 1,
      from_user_id: "user-1",
      context_token: "ctx-1",
      item_list: [{ type: 1, text_item: { text: "第一句" } }],
    });
    expect(primarySessionId).toBe("session-1");
    expect(agent.sends[0]).toMatchObject({ projectPath: "/projects/mlin-workspace", resumeSessionId: null, message: "第一句" });

    // 第 2 条消息：复用 session-1 实现连续对话
    await service.handleMessageForTest({
      message_id: "m-2",
      message_type: 1,
      from_user_id: "user-1",
      context_token: "ctx-1",
      item_list: [{ type: 1, text_item: { text: "第二句" } }],
    });
    expect(agent.sends[1]).toMatchObject({ resumeSessionId: "session-1", message: "第二句" });
    expect(dispatched).toEqual([
      { sessionId: "session-1", text: "第一句" },
      { sessionId: "session-1", text: "第二句" },
    ]);

    // 发送 /new 重置主会话：不调用 Agent，清空 primarySessionId
    await service.handleMessageForTest({
      message_id: "m-3",
      message_type: 1,
      from_user_id: "user-1",
      context_token: "ctx-1",
      item_list: [{ type: 1, text_item: { text: "/new" } }],
    });
    expect(primarySessionId).toBeNull();
    expect(agent.sends).toHaveLength(2);

    // 重置后的第 3 条消息：开启新会话 session-2 并重新绑定
    await service.handleMessageForTest({
      message_id: "m-4",
      message_type: 1,
      from_user_id: "user-1",
      context_token: "ctx-1",
      item_list: [{ type: 1, text_item: { text: "全新话题" } }],
    });
    expect(primarySessionId).toBe("session-2");
    expect(agent.sends[2]).toMatchObject({ resumeSessionId: null, message: "全新话题" });
    await service.stop();
  });

  it("已绑定的主会话若已被删除，自动降级新建并更新绑定", async () => {
    vi.useRealTimers();
    const agent = fakeAgentService();
    agent.setStatus("idle");
    agent.setFailOnResumeId("stale-session");
    let primarySessionId: string | null = "stale-session";
    const service = makeService(agent, {
      resolvePrimarySessionId: () => primarySessionId,
      onPrimarySessionBound: (sid) => { primarySessionId = sid; },
    });
    await service.start({ accountId: "test@im.bot", token: "tok", baseUrl: "https://x.example.com", userId: "", savedAt: "" });

    await service.runAgentTurnForTest("peer-1", "/projects/mlin-workspace", "还在吗");
    expect(primarySessionId).toBe("session-1");
    expect(agent.sends).toHaveLength(1);
    expect(agent.sends[0]).toMatchObject({ resumeSessionId: null, message: "还在吗" });
    await service.stop();
  });
});
