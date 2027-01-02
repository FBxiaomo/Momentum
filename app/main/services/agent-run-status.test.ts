import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentSessionEvent } from "./pi-sdk";
import type { PiChatEvent } from "./event-bridge";
import type { UserMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { setLiveSessionLookup } from "./session-service";
import { AgentService } from "./agent-service";
import type { Store } from "./store";
import { removeDesktopSessions, removeMobileConnection, setDesktopSessions, setMobileView } from "./session-visibility";
import type { ChatMessageQueue } from "./chat-message-queue";
import type { PerformanceTier } from "../../shared/performance-profile";
import { backgroundShellRegistry, type BackgroundShell } from "./background-shell/registry";
import { createDelegation, finishDelegation, resetRegistry } from "./task/registry";

// The session cache resolves its directory when imported, before individual tests run.
const cacheHome = vi.hoisted(() => {
  const home = process.getBuiltinModule("node:fs").mkdtempSync(
    process.getBuiltinModule("node:path").join(process.getBuiltinModule("node:os").tmpdir(), "momentum-run-status-"));
  vi.stubEnv("MOMENTUM_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", home);
  return home;
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(cacheHome, { recursive: true, force: true }); });
const sent = vi.hoisted(() => ({ events: [] as Array<{ channel: string; data: unknown }>, dispose: vi.fn(async () => {}) }));
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./ipc-broadcast", () => ({
  broadcast: (channel: string, data: unknown) => { sent.events.push({ channel, data }); },
  broadcastDesktop: (channel: string, data: unknown) => { sent.events.push({ channel, data }); },
  broadcastEvent: (channel: string, data: unknown) => { sent.events.push({ channel, data }); return { sequence: sent.events.length }; },
}));
vi.mock("./pi-session", async importOriginal => ({ ...await importOriginal<typeof import("./pi-session")>(), disposePiSession: sent.dispose }));
afterEach(() => { sent.events.length = 0; sent.dispose.mockClear(); resetRegistry(); vi.restoreAllMocks(); vi.useRealTimers(); });

function setup(run: (emit: (event: AgentSessionEvent) => void) => Promise<void>) {
  const listeners = new Set<(event: AgentSessionEvent) => void>();
  const emit = (event: AgentSessionEvent) => { for (const listener of listeners) listener(event); };
  const steering: UserMessage[] = [];
  const agent = {
    steer: vi.fn((message: UserMessage) => { steering.push(message); }),
    hasQueuedMessages: () => steering.length > 0,
  };
  const session = {
    sessionManager: SessionManager.inMemory("/tmp"), messages: [{ role: "assistant", stopReason: "stop" }],
    isIdle: true, isStreaming: false, isCompacting: false,
    abort: vi.fn(async () => {}),
    clearQueue: () => ({
      steering: steering.splice(0).flatMap(message => typeof message.content === "string" ? [message.content] : []),
      followUp: [],
    }),
    subscribe: (listener: (event: AgentSessionEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    sendCustomMessage: vi.fn(() => run(emit)),
    prompt: vi.fn((_text: string, options?: { preflightResult?: (result: "started") => void }) => {
      options?.preflightResult?.("started");
      return run(emit);
    }),
    agent,
    steer: vi.fn(async (text: string, _images?: unknown): Promise<"queued" | "handled"> => {
      agent.steer({ role: "user", content: text, timestamp: Date.now() });
      return "queued";
    }),
    getContextUsage: () => undefined, getLastAssistantText: () => "",
  };
  const chat = { chatId: "chat", sessionId: "session", session, abortController: new AbortController(),
    projectPath: process.cwd(), firstUserMessage: "", promptDone: undefined as Promise<void> | undefined };
  const getPerformanceMode = vi.fn((): PerformanceTier => "full");
  const service = new AgentService({ getProjects: () => [], getPerformanceMode } as unknown as Store);
  (service as unknown as { activeChats: Map<string, object> }).activeChats.set("chat", chat);
  return { service, chat, session, listeners, emit, steering, getPerformanceMode };
}
const stream = () => sent.events.filter(event => event.channel === "agent:stream").map(event => event.data as { type: string; outcome?: string });

it("blocks project removal during real work and disposes only the target's idle chats", async () => {
  const { service, chat, session } = setup(async () => {});
  const matches = (directory: string) => directory === chat.projectPath;
  const other = { ...chat, chatId: "other-chat", sessionId: "other-session",
    projectPath: path.join(cacheHome, "other"), session: { ...session } };
  (service as unknown as { activeChats: Map<string, object> }).activeChats.set(other.chatId, other);
  const release = service.reserveProjectRemoval(matches);
  try {
    chat.promptDone = Promise.resolve();
    expect(service.hasRunningProjectWork(matches)).toBe(true);
    await expect(service.releaseIdleProjectChats(matches)).rejects.toThrow();
    expect(sent.dispose).not.toHaveBeenCalled();
    chat.promptDone = undefined;
    // A stale SDK streaming flag does not by itself indicate a running turn.
    session.isStreaming = true;
    expect(service.hasRunningProjectWork(matches)).toBe(false);
    expect(service.hasProjectWork(matches)).toBe(true);
    await expect(service.runWorker(chat.projectPath, "test")).rejects.toThrow();

    let finishDisposal!: () => void;
    const disposing = new Promise<void>(done => { finishDisposal = done; });
    sent.dispose.mockImplementationOnce(() => disposing);
    const closing = service.releaseIdleProjectChats(matches);
    try {
      await vi.waitFor(() => expect(sent.dispose).toHaveBeenCalledExactlyOnceWith(session));
      expect(service.findActiveChat(other.sessionId)).toBe(other);
      await expect(service.activateSession(chat.sessionId, chat.projectPath)).rejects.toThrow();
    } finally {
      finishDisposal();
      await closing;
    }
    expect(service.findActiveChat(chat.sessionId)).toBeUndefined();
  } finally {
    release();
    await service.memory.close();
  }
});

it.each(["steer", "send"] as const)("flushes pending tool arguments before the %s receipt", async action => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { service, chat, session, emit } = setup(async () => { await gate; });
  try {
    await service.steer(chat.sessionId, "initial");
    session.isStreaming = true;
    const message = fauxAssistantMessage(fauxToolCall("write", { content: "first" }, { id: "call" }));
    const block = message.content[0]!;
    if (block.type !== "toolCall") throw Error("expected a tool call fixture");
    const delta: AgentSessionEvent = { type: "message_update", message,
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: "", partial: message } };
    vi.useFakeTimers();
    emit(delta);
    block.arguments = { content: "before steer receipt" };
    emit(delta);
    expect(stream().filter(event => event.type === "message")).toHaveLength(1);
    if (action === "steer") await service.steer(chat.sessionId, "correction");
    else await service.sendMessage(chat.projectPath, "correction", chat.sessionId, undefined, undefined);
    const frames = stream().filter(event => event.type === "message") as PiChatEvent[];
    expect(frames.at(-1)?.blocks?.[0]).toMatchObject({ id: "call", input: { content: "before steer receipt" } });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    release();
    await chat.promptDone;
    await service.memory.close();
  }
});

it("starts naming on the first persisted message before the reply finishes and skips follow-ups", async () => {
  const { service, chat, session, emit } = setup(async () => {});
  const manager = session.sessionManager = SessionManager.create(cacheHome);
  chat.sessionId = manager.getSessionId();
  chat.projectPath = manager.getCwd();
  chat.firstUserMessage = "整理库存";
  const write = vi.fn();
  setLiveSessionLookup(() => ({ sessionManager: manager, setSessionName: write }) as never);
  const completeSimple = vi.fn(async () => fauxAssistantMessage("商品库存整理"));
  vi.spyOn(service, "getNamingBackend").mockResolvedValue({
    model: { id: "selected" }, runtime: { completeSimple }, isCurrent: () => true,
  } as never);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  session.prompt.mockImplementation(async text => {
    const message = { role: "user" as const, content: text, timestamp: Date.now() };
    emit({ type: "message_end", message });
    manager.appendMessage(message);
    await gate;
    emit({ type: "agent_settled", aborted: false });
  });
  try {
    await service.steer(chat.sessionId, "整理库存");
    await vi.waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith("商品库存整理"));
    expect(service.isSessionRunning(chat.sessionId)).toBe(true);
    release();
    await chat.promptDone;
    await service.steer(chat.sessionId, "继续");
    await chat.promptDone;
    expect(completeSimple).toHaveBeenCalledOnce();
  } finally {
    release();
    await chat.promptDone;
    setLiveSessionLookup(() => null);
    await service.memory.close();
  }
});

describe("desktop message queue", () => {
  it("launches one ordinary prompt per completed turn in queue order", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "momentum-queue-"));
    vi.stubEnv("MOMENTUM_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", home);
    const gates: (() => void)[] = [];
    const { service, chat, session } = setup(async emit => {
      await new Promise<void>(resolve => gates.push(resolve));
      emit({ type: "agent_settled", aborted: false });
    });
    let releasePreflight!: () => void;
    const preflight = new Promise<void>(resolve => { releasePreflight = resolve; });
    const prompt = session.prompt.getMockImplementation()!;
    session.prompt.mockImplementationOnce(async (text, options) => {
      await preflight;
      return prompt(text, options);
    });
    vi.spyOn(service as unknown as { ensureSessionModel(): Promise<void> }, "ensureSessionModel").mockResolvedValue();
    try {
      service.injectSystemMessage("session", "starting", "delegation", { triggerTurn: true });
      for (const text of ["first", "second"]) {
        expect(service.enqueueChatMessage("session", { text, prompt: text, attaches: [] })).toBe(true);
      }
      expect(session.prompt).not.toHaveBeenCalled();
      gates.shift()!();
      await vi.waitFor(() => expect(session.prompt).toHaveBeenCalledTimes(1));
      expect(session.prompt.mock.calls[0]?.[0]).toBe("first");
      expect(service.getChatQueue("session").map(item => item.text)).toEqual(["first", "second"]);
      expect(stream().filter(event => event.type === "user_message")).toEqual([]);
      releasePreflight();
      await vi.waitFor(() => expect(stream().filter(event => event.type === "user_message")).toHaveLength(1));
      expect(service.getChatQueue("session").map(item => item.text)).toEqual(["second"]);
      gates.shift()!();
      await vi.waitFor(() => expect(session.prompt).toHaveBeenCalledTimes(2));
      expect(session.prompt.mock.calls[1]?.[0]).toBe("second");
      expect(service.getChatQueue("session")).toEqual([]);
      expect(stream().filter(event => event.type === "user_message")).toEqual([
        expect.objectContaining({ sessionId: "session", text: "first" }),
        expect.objectContaining({ sessionId: "session", text: "second" }),
      ]);
      gates.shift()!();
      await chat.promptDone;
    } finally {
      releasePreflight();
      gates.splice(0).forEach(release => release());
      await chat.promptDone;
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("publishes a selected guide after the old assistant's final frame and before the next reply", async () => {
    let finish!: () => void;
    const { service, chat, session, emit, steering } = setup(async emit => {
      await new Promise<void>(resolve => { finish = resolve; });
      emit({ type: "agent_settled", aborted: false });
    });
    service.injectSystemMessage("session", "starting", "delegation", { triggerTurn: true });
    session.isStreaming = true;
    try {
      for (const text of ["edit", "remove", "guide"]) {
        expect(service.enqueueChatMessage("session", { text, prompt: text, attaches: [] })).toBe(true);
      }
      const [edit, remove, guide] = service.getChatQueue("session");
      expect(await service.actOnQueuedMessage("other", edit!.id, "edit")).toBe(false);
      expect(await service.actOnQueuedMessage("session", edit!.id, "edit")).toEqual({ text: "edit", attaches: [] });
      expect(await service.actOnQueuedMessage("session", remove!.id, "delete")).toBe(true);
      session.steer.mockImplementationOnce(async text => {
        await Promise.resolve();
        session.agent.steer({ role: "user", content: `expanded ${text}`, timestamp: Date.now() });
        return "queued";
      });
      expect(await service.actOnQueuedMessage("session", guide!.id, "guide")).toBe(true);
      expect(session.steer).toHaveBeenCalledExactlyOnceWith("guide", undefined);
      expect(stream().some(event => event.type === "user_message")).toBe(false);

      const oldReply = {
        role: "assistant", stopReason: "stop", timestamp: Date.now(),
        content: [{ type: "text", text: "previous assistant final frame" }],
      };
      emit({ type: "message_end", message: oldReply } as AgentSessionEvent);
      session.sessionManager.appendMessage(oldReply as Parameters<SessionManager["appendMessage"]>[0]);

      const delivered = steering.shift()!;
      const unrelated = { ...delivered };
      emit({ type: "message_end", message: unrelated });
      session.sessionManager.appendMessage(unrelated);
      emit({ type: "message_start", message: delivered });
      expect(stream().some(event => event.type === "user_message")).toBe(false);
      emit({ type: "message_end", message: delivered });
      const entryId = session.sessionManager.appendMessage(delivered);
      emit({ type: "message_start", message: {
        ...oldReply, timestamp: Date.now(), content: [{ type: "text", text: "new assistant reply" }],
      } } as AgentSessionEvent);

      expect(stream().filter(event => ["message", "user_message", "message_start"].includes(event.type))).toEqual([
        expect.objectContaining({ type: "message", blocks: [expect.objectContaining({ text: "previous assistant final frame" })] }),
        expect.objectContaining({ type: "user_message", text: "guide", entryId, details: expect.objectContaining({ messageId: guide!.id }) }),
        expect.objectContaining({ type: "message_start", blocks: [expect.objectContaining({ text: "new assistant reply" })] }),
      ]);
      expect(stream().filter(event => event.type === "entry_appended")).not.toContainEqual(expect.objectContaining({ entryId }));
    } finally {
      finish();
      await chat.promptDone;
    }
  });

  it("clears delayed steering when stop overtakes an in-flight queue action", async () => {
    let finish!: () => void;
    let finishSteer!: () => void;
    const { service, chat, session } = setup(async emit => {
      await new Promise<void>(resolve => { finish = resolve; });
      emit({ type: "agent_settled", aborted: true });
    });
    session.steer.mockImplementationOnce(text => new Promise(resolve => {
      finishSteer = () => {
        session.agent.steer({ role: "user", content: text, timestamp: Date.now() });
        resolve("queued");
      };
    }));
    const clear = vi.spyOn(session, "clearQueue");
    service.injectSystemMessage("session", "starting", "delegation", { triggerTurn: true });
    session.isStreaming = true;
    service.enqueueChatMessage("session", { text: "guide", prompt: "guide", attaches: [] });
    const dispatch = service.actOnQueuedMessage("session", service.getChatQueue("session")[0]!.id, "guide");
    await vi.waitFor(() => expect(session.steer).toHaveBeenCalledOnce());
    const stopped = service.abort("chat", { clearQueue: true });
    finish();
    finishSteer();
    expect(await dispatch).toBe(false);
    expect(await stopped).toEqual({ rewound: false });
    expect(clear).toHaveBeenCalledTimes(2);
    expect(service.getChatQueue("session")).toEqual([]);
    expect(stream().some(event => event.type === "user_message")).toBe(false);
    expect(stream().find(event => event.type === "queue_dropped")).toMatchObject({ queueDropped: ["guide"] });
    await chat.promptDone;
  });

  it("restores the queued item after dispatch fails before a prompt can launch", async () => {
    let finish!: () => void;
    const { service, chat } = setup(async emit => {
      await new Promise<void>(resolve => { finish = resolve; });
      emit({ type: "agent_settled", aborted: false });
    });
    const dispatch = vi.spyOn(service, "sendMessage").mockRejectedValueOnce(new Error("model unavailable"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    service.injectSystemMessage("session", "starting", "delegation", { triggerTurn: true });
    service.enqueueChatMessage("session", { text: "recover me", prompt: "recover me", attaches: [] });
    const id = service.getChatQueue("session")[0]!.id;
    finish();
    await chat.promptDone;
    await vi.waitFor(() => expect(sent.events).toContainEqual({
      channel: "agent:chat-queue",
      data: expect.objectContaining({ sessionId: "session", failed: true }),
    }));
    expect(dispatch).toHaveBeenCalledOnce();
    expect(service.getChatQueue("session")).toEqual([{ id, text: "recover me", filenames: [] }]);
    expect(stream().some(event => event.type === "user_message")).toBe(false);
  });

  it("dispatches a message that arrives just after the previous turn settles", async () => {
    const { service, chat, session } = setup(async emit => {
      emit({ type: "agent_settled", aborted: false });
    });
    vi.spyOn(service as unknown as { ensureSessionModel(): Promise<void> }, "ensureSessionModel").mockResolvedValue();
    expect(service.enqueueChatMessage("session", { text: "late", prompt: "late", attaches: [] })).toBe(true);
    await vi.waitFor(() => expect(stream().filter(event => event.type === "user_message")).toEqual([
      expect.objectContaining({ sessionId: "session", text: "late" }),
    ]));
    expect(session.prompt).toHaveBeenCalledOnce();
    expect(service.getChatQueue("session")).toEqual([]);
    await chat.promptDone;
  });

  it("preserves both messages when manual steer races with queued auto-dispatch", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "momentum-queue-race-"));
    vi.stubEnv("MOMENTUM_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", home);
    const gates: (() => void)[] = [];
    let releaseRebind!: () => void;
    const { service, chat, session } = setup(async emit => {
      session.isStreaming = true;
      await new Promise<void>(resolve => gates.push(resolve));
      session.isStreaming = false;
      emit({ type: "agent_settled", aborted: false });
    });
    vi.spyOn(service as unknown as { ensureSessionModel(): Promise<void> }, "ensureSessionModel")
      .mockImplementation(() => new Promise<void>(resolve => { releaseRebind = resolve; }));
    try {
      service.injectSystemMessage("session", "starting", "delegation", { triggerTurn: true });
      expect(service.enqueueChatMessage("session", { text: "queued", prompt: "queued", attaches: [] })).toBe(true);
      gates.shift()!();
      await vi.waitFor(() => expect(releaseRebind).toBeTypeOf("function"));

      const manualSteer = service.steer("session", "manual");
      // steer 必须等待队列启动完成，不能抢先 launchPrompt 导致 queued 被丢弃
      expect(session.prompt).not.toHaveBeenCalled();
      releaseRebind();
      await manualSteer;
      await vi.waitFor(() => expect(session.prompt).toHaveBeenCalledTimes(1));
      expect(session.prompt.mock.calls[0]?.[0]).toBe("queued");
      expect(session.steer).toHaveBeenCalledWith("manual", undefined);
      expect(service.getChatQueue("session")).toEqual([]);
    } finally {
      gates.splice(0).forEach(release => release());
      await chat.promptDone;
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("preserves both messages when manual sendMessage races with queued auto-dispatch", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "momentum-queue-send-race-"));
    vi.stubEnv("MOMENTUM_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", home);
    const gates: (() => void)[] = [];
    let releaseRebind!: () => void;
    const { service, chat, session } = setup(async emit => {
      session.isStreaming = true;
      await new Promise<void>(resolve => gates.push(resolve));
      session.isStreaming = false;
      emit({ type: "agent_settled", aborted: false });
    });
    vi.spyOn(service as unknown as { ensureSessionModel(): Promise<void> }, "ensureSessionModel")
      .mockImplementation(() => new Promise<void>(resolve => { releaseRebind = resolve; }));
    try {
      service.injectSystemMessage("session", "starting", "delegation", { triggerTurn: true });
      expect(service.enqueueChatMessage("session", { text: "queued", prompt: "queued", attaches: [] })).toBe(true);
      gates.shift()!();
      await vi.waitFor(() => expect(releaseRebind).toBeTypeOf("function"));

      const manualSend = service.sendMessage(process.cwd(), "manual", "session", undefined, undefined);
      releaseRebind();
      await expect(manualSend).resolves.toEqual({ chatId: "chat", sessionId: "session" });
      expect(session.prompt).toHaveBeenCalledTimes(1);
      expect(session.prompt.mock.calls[0]?.[0]).toBe("queued");
      expect(session.steer).toHaveBeenCalledWith("manual", undefined);
      expect(service.getChatQueue("session")).toEqual([]);
    } finally {
      gates.splice(0).forEach(release => release());
      await chat.promptDone;
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("host run status ownership", () => {
  function idleFixture() {
    const fixture = setup(async () => {});
    const registry = fixture.service as unknown as { registerChat(chat: typeof fixture.chat): void };
    registry.registerChat(fixture.chat);
    return fixture;
  }

  it.each([["lite", 60_000], ["balanced", 180_000]] as const)("%s 只在后台闲置满阈值后休眠", async (tier, delay) => {
    vi.useFakeTimers();
    vi.spyOn(os, "freemem").mockReturnValue(1024 ** 3);
    const { service, getPerformanceMode, session } = idleFixture();
    getPerformanceMode.mockReturnValue(tier);
    setDesktopSessions(77, ["session", "other"], undefined, undefined, "session");
    try {
      await vi.advanceTimersByTimeAsync(delay);
      expect(sent.dispose).not.toHaveBeenCalled();
      setDesktopSessions(77, ["session", "other"], undefined, undefined, "other");
      // 另一窗口关闭同一会话产生的延迟回收不能阻止空闲巡检。
      service.reclaimChat("session");
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(sent.dispose).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(sent.dispose).toHaveBeenCalledExactlyOnceWith(session);
      expect(service.findActiveChat("session")).toBeUndefined();
    } finally { removeDesktopSessions(77); await service.shutdown(); }
  });

  it("空闲中止与应用退出相遇时只释放一次，退出会等待中止完成", async () => {
    vi.useFakeTimers();
    const { service, getPerformanceMode, session } = idleFixture();
    getPerformanceMode.mockReturnValue("lite");
    let release!: () => void;
    session.abort.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.abort).toHaveBeenCalledOnce();
    const shutdown = service.shutdown();
    try {
      expect(session.abort).toHaveBeenCalledOnce();
      expect(sent.dispose).not.toHaveBeenCalled();
    } finally { release(); await shutdown; }
    expect(sent.dispose).toHaveBeenCalledExactlyOnceWith(session);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("全效档仅在低于 400 MiB 时休眠，跨窗口前台和手机租约始终优先", async () => {
    vi.useFakeTimers();
    const free = vi.spyOn(os, "freemem").mockReturnValue(400 * 1024 ** 2);
    const { service, session } = idleFixture();
    setDesktopSessions(77, ["session"], undefined, undefined, null);
    try {
      await vi.advanceTimersByTimeAsync(240_000);
      expect(sent.dispose).not.toHaveBeenCalled();
      free.mockReturnValue(400 * 1024 ** 2 - 1);
      setDesktopSessions(78, ["session"], undefined, undefined, "session");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sent.dispose).not.toHaveBeenCalled();
      removeDesktopSessions(78);
      setMobileView("phone", "view", "session", "link", 1);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(sent.dispose).not.toHaveBeenCalled();
      removeMobileConnection("phone", "link");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(sent.dispose).toHaveBeenCalledExactlyOnceWith(session);
    } finally {
      removeDesktopSessions(77); removeDesktopSessions(78); removeMobileConnection("phone", "link");
      await service.shutdown();
    }
  });

  it("逐项保护回合、压缩、队列、委派、后台命令及尚在启动的请求，动态升降档后再释放", async () => {
    vi.useFakeTimers();
    vi.spyOn(os, "freemem").mockReturnValue(1024 ** 3);
    const { service, getPerformanceMode, chat, session, steering } = idleFixture();
    const host = service as unknown as { activePromptSessions: Set<string>; startingSessions: Set<string>; chatQueue: ChatMessageQueue };
    const step = async () => {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sent.dispose).not.toHaveBeenCalled();
    };
    getPerformanceMode.mockReturnValue("lite");
    setDesktopSessions(77, ["session"], undefined, undefined, null);
    try {
      host.activePromptSessions.add("session");
      expect(service.getRunningSessionIds()).toEqual(["session"]);
      await step();
      host.activePromptSessions.clear();
      session.isStreaming = true; await step(); session.isStreaming = false;
      session.isCompacting = true; await step(); session.isCompacting = false;
      chat.promptDone = Promise.resolve(); await step(); chat.promptDone = undefined;
      host.startingSessions.add("session"); await step(); host.startingSessions.clear();
      host.chatQueue.add("session", chat.projectPath, { text: "待发", prompt: "待发", attaches: [] });
      await step(); host.chatQueue.clear("session");
      steering.push({ role: "user", content: "追加", timestamp: Date.now() });
      await step(); steering.length = 0;
      const task = createDelegation("session", [{ task: "work" }]);
      await step(); finishDelegation(task, "completed");
      const shells = vi.spyOn(backgroundShellRegistry, "list").mockReturnValue([{ sessionId: "session" } as BackgroundShell]);
      await step();
      Object.assign(chat, { tempSessionId: "temporary" });
      shells.mockReturnValue([{ sessionId: "temporary" } as BackgroundShell]);
      await step(); shells.mockReturnValue([]);
      getPerformanceMode.mockReturnValue("full");
      await step();
      getPerformanceMode.mockReturnValue("balanced");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(sent.dispose).toHaveBeenCalledExactlyOnceWith(session);
    } finally { removeDesktopSessions(77); await service.shutdown(); }
  });

  it("keeps a closed tab's running session until it finishes", async () => {
    vi.useFakeTimers();
    const { service } = setup(async () => {});
    const running = (service as unknown as { activePromptSessions: Set<string> }).activePromptSessions;
    const kill = vi.spyOn(service, "killChat").mockResolvedValue();
    running.add("session");
    service.reclaimChat("session");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(kill).not.toHaveBeenCalled();
    running.delete("session");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(kill).toHaveBeenCalledOnce();
  });
  it("does not reclaim a session still open in another window", async () => {
    vi.useFakeTimers();
    const { service } = setup(async () => {});
    const kill = vi.spyOn(service, "killChat").mockResolvedValue();
    setDesktopSessions(77, ["session"]);
    try {
      service.reclaimChat("session");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(kill).not.toHaveBeenCalled();
    } finally { removeDesktopSessions(77); }
  });
  it("keeps background commands alive after their tab closes", async () => {
    vi.useFakeTimers();
    const { service } = setup(async () => {});
    const shell = vi.spyOn(backgroundShellRegistry, "list").mockReturnValue([{ sessionId: "session" } as BackgroundShell]);
    const kill = vi.spyOn(service, "killChat").mockResolvedValue();
    service.reclaimChat("session");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(kill).not.toHaveBeenCalled();
    shell.mockReturnValue([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(kill).toHaveBeenCalledOnce();
  });
  it("keeps delegated tasks alive after their tab closes", async () => {
    vi.useFakeTimers();
    const { service } = setup(async () => {});
    const task = createDelegation("session", [{ task: "work" }]);
    const kill = vi.spyOn(service, "killChat").mockResolvedValue();
    service.reclaimChat("session");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(kill).not.toHaveBeenCalled();
    finishDelegation(task, "completed");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(kill).toHaveBeenCalledOnce();
  });
  it("registers system-triggered runs and publishes completion only after prompt settlement", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { service, chat, session, listeners } = setup(async emit => {
      emit({ type: "turn_start" } as AgentSessionEvent);
      emit({ type: "agent_settled", aborted: false });
      await gate;
    });
    service.injectSystemMessage("session", "summary", "delegation", { triggerTurn: true });
    expect(session.sendCustomMessage).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ startsExecution: true }) }), { triggerTurn: true });
    expect(service.getBusyState("session").busy).toBe(true);
    expect(stream().map(event => event.type)).toEqual(["turn_start"]);
    expect(sent.events.some(event => event.channel === "agent:exit")).toBe(false);
    const done = chat.promptDone; release(); await done;
    expect(stream().at(-1)).toMatchObject({ type: "turn_end", outcome: "completed" });
    expect(service.getBusyState("session").busy).toBe(false);
    expect(listeners.size).toBe(0);
  });
  it("does not start a learning continuation after a long completed run, including recovered legacy flags", async () => {
    vi.useFakeTimers();
    const { service, chat, session, listeners } = setup(async emit => {
      emit({ type: "agent_start" } as AgentSessionEvent);
      emit({ type: "turn_start" } as AgentSessionEvent);
      for (let i = 0; i < 16; i++) {
        emit({ type: "tool_execution_start", toolCallId: `tool-${i}`, toolName: "bash", args: {} });
        emit({ type: "tool_execution_end", toolCallId: `tool-${i}`, toolName: "bash", result: { content: [{ type: "text", text: i === 0 ? "failed" : "ok" }] }, isError: i === 0 });
      }
      emit({ type: "agent_settled", aborted: false });
    });
    // Old in-memory metadata must not revive the removed automatic follow-up.
    Object.assign(chat, { learnToolInstalled: true, learnSuggestDone: false });
    const inject = vi.spyOn(service, "injectSystemMessage");
    service.injectSystemMessage("session", "requested work", "delegation", { triggerTurn: true });
    await chat.promptDone;
    await vi.runAllTimersAsync();
    expect(session.sendCustomMessage).toHaveBeenCalledTimes(1);
    expect(inject).toHaveBeenCalledTimes(1);
    expect(stream().filter(event => event.type === "turn_end")).toEqual([expect.objectContaining({ outcome: "completed" })]);
    expect(service.getBusyState("session").busy).toBe(false);
    expect(listeners.size).toBe(0);
  });
  it("marks ordinary notifications as part of the current execution", async () => {
    const { service, session } = setup(async () => {});
    service.injectSystemMessage("session", "progress", "delegation");
    expect(session.sendCustomMessage).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ startsExecution: false }) }), undefined);
    await Promise.resolve();
  });
  it.each([false, true])("reports failed/cancelled startup accurately (abort=$0)", async aborted => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail!: () => void;
    const { service, chat } = setup(() => new Promise((_, reject) => { fail = () => reject(new Error("network unavailable")); }));
    service.injectSystemMessage("session", "summary", "delegation", { triggerTurn: true });
    if (aborted) chat.abortController.abort();
    const done = chat.promptDone; fail(); await done;
    expect(stream().at(-1)).toMatchObject({ type: "turn_end", outcome: aborted ? "cancelled" : "failed" });
    expect(service.peekBufferedStream("session").at(-1)).toMatchObject({ type: "turn_end" });
    expect(service.getBusyState("session").busy).toBe(false);
  });
  it("releases an intercepted prompt without claiming model success", async () => {
    const { service, chat } = setup(async () => {});
    service.injectSystemMessage("session", "summary", "delegation", { triggerTurn: true });
    await chat.promptDone;
    expect(stream().some(event => event.type === "turn_end")).toBe(false);
    expect(sent.events.at(-1)).toMatchObject({ channel: "agent:exit" });
    expect(service.getBusyState("session").busy).toBe(false);
  });
  it("defers a system continuation until the prior bridge releases its registration", async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let runs = 0;
    const { service, chat, session, listeners } = setup(async emit => {
      emit({ type: "turn_start" } as AgentSessionEvent);
      await new Promise<void>(resolve => { if (++runs === 1) releaseFirst = resolve; else releaseSecond = resolve; });
      emit({ type: "agent_settled", aborted: false });
    });
    service.injectSystemMessage("session", "first", "delegation", { triggerTurn: true });
    const firstDone = chat.promptDone;
    service.injectSystemMessage("session", "second", "delegation", { triggerTurn: true });
    expect(session.sendCustomMessage).toHaveBeenCalledTimes(1);
    releaseFirst(); await firstDone;
    await vi.waitFor(() => expect(session.sendCustomMessage).toHaveBeenCalledTimes(2));
    expect(service.getBusyState("session").busy).toBe(true);
    expect(listeners.size).toBe(1);
    const secondDone = chat.promptDone; releaseSecond(); await secondDone;
    expect(stream().filter(event => event.type === "turn_end")).toHaveLength(2);
    expect(service.getBusyState("session").busy).toBe(false);
  });
  it("distinguishes a running prompt from an idle manual compaction in recovery snapshots", () => {
    const { service, session } = setup(async () => {});
    session.isCompacting = true;
    expect(service.getBusyState("session")).toMatchObject({ busy: true, running: false, compacting: true, chatId: "chat", pendingAsks: [] });
  });
  it("does not confirm closing before a prompt finishes, and shares concurrent close calls", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { service, chat } = setup(async emit => { await gate; emit({ type: "agent_settled", aborted: true }); });
    service.injectSystemMessage("session", "pending", "delegation", { triggerTurn: true });
    let closed = false;
    const first = service.killChat("chat").then(() => { closed = true; });
    const second = service.killChat("chat");
    await new Promise(resolve => setTimeout(resolve, 0));
    const premature = closed;
    const disposedEarly = sent.dispose.mock.calls.length;
    release(); await chat.promptDone; await Promise.all([first, second]);
    expect(premature).toBe(false); expect(disposedEarly).toBe(0);
    expect(sent.dispose).toHaveBeenCalledTimes(1);
    expect(sent.events.filter(event => event.channel === "agent:chat-closed")).toHaveLength(1);
  });
  it("retains a session when closing cannot confirm settlement within its budget", async () => {
    vi.useFakeTimers(); vi.spyOn(console, "warn").mockImplementation(() => {});
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { service, chat } = setup(async () => { await gate; });
    service.injectSystemMessage("session", "pending", "delegation", { triggerTurn: true });
    const result = service.killChat("chat").catch(error => error);
    await vi.advanceTimersByTimeAsync(8000);
    expect((await result).message).toContain("已保留会话");
    expect(service.findActiveChat("session")).toBe(chat);
    expect(sent.dispose).not.toHaveBeenCalled();
    release(); await chat.promptDone;
    await service.killChat("chat");
    expect(sent.dispose).toHaveBeenCalledTimes(1);
  });
});
