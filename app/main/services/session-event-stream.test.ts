import { getEventListeners } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, AgentSessionEvent } from "./pi-sdk";
import { bridgeSessionEvents, createSessionEventStream, type PiChatEvent } from "./event-bridge";
import { StreamReplay } from "./stream-pipeline";
import { desktopCodec } from "../../shared/desktop-stream";
import { PromptBridgeController, type AgentPromptBridgeHost } from "./agent/prompt-bridge";

const ipc = vi.hoisted(() => ({ send: vi.fn(), broadcast: vi.fn(), windows: vi.fn((): unknown[] => []) }));
vi.mock("./ipc-broadcast", () => ({ broadcastEvent: ipc.send, broadcast: ipc.broadcast, broadcastDesktop: vi.fn() }));
vi.mock("electron", () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: ipc.windows } }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  ipc.send.mockReset();
  ipc.broadcast.mockReset();
  ipc.windows.mockReset();
});

const message = (...blocks: Array<Record<string, unknown>>) =>
  ({ role: "assistant", timestamp: 42, content: blocks, stopReason: "toolUse" });
const text = (value: string) => ({ type: "text", text: value });
const tool = (id: string, value = "") => ({ type: "toolCall", id, name: "write", arguments: { content: value } });
const sdkEvent = (type: string, fields: object = {}) => ({ type, ...fields }) as AgentSessionEvent;
const update = (kind: string, msg: ReturnType<typeof message>, contentIndex = 0) =>
  sdkEvent("message_update", { message: msg, assistantMessageEvent: { type: kind, contentIndex, partial: msg } });
const values = (event?: PiChatEvent) => event?.blocks?.filter(block => block.type === "tool_use")
  .map(block => [block.id, block.input?.content]);

function receiver() {
  const sent: PiChatEvent[] = [];
  const callbacks = { onEvent: (event: PiChatEvent) => sent.push(event), getSession: () => null, setPendingResult: vi.fn() };
  return { sent, callbacks };
}

describe("tool parameter streaming", () => {
  it("reduces canonical conversions and desktop IPC bytes with identical final arguments", async () => {
    const { broadcastDesktop } = await vi.importActual<typeof import("./ipc-broadcast")>("./ipc-broadcast");
    vi.useFakeTimers();
    const baseline = receiver(), optimized = receiver();
    const stream = createSessionEventStream(optimized.callbacks);
    const both = (event: AgentSessionEvent) => {
      bridgeSessionEvents(event, baseline.callbacks);
      stream.observe(event);
    };
    const block = tool("A");
    const msg = message(text("Writing a file"), block);
    both(update("toolcall_start", msg, 1));
    const payload = "汉字-0123456789\n".repeat(5000);
    for (let i = 1; i <= 600; i++) {
      block.arguments = { content: payload.slice(0, Math.floor(payload.length * i / 600)) };
      both(update("toolcall_delta", msg, 1));
      vi.advanceTimersByTime(1);
    }
    both(update("toolcall_end", msg, 1));
    both(sdkEvent("message_end", { message: msg }));
    stream.close();
    const metrics = (events: PiChatEvent[]) => {
      const wire: PiChatEvent[] = [];
      ipc.windows.mockReturnValue([{ isDestroyed: () => false, webContents: {
        id: 1, isDestroyed: () => false, on: vi.fn(), once: vi.fn(),
        send: (channel: string, event: PiChatEvent) => {
          expect(channel).toBe("agent:stream");
          wire.push(event);
        },
      } }]);
      for (const event of events) broadcastDesktop("agent:stream", { ...event, sessionId: "s", chatId: "c" });
      const preload = desktopCodec();
      expect(values(preload.decode(wire.at(-1)!) as PiChatEvent)).toEqual([["A", payload]]);
      return {
        // Every update in this fixture has at least one block, so each bridge
        // conversion produces exactly one frame with blocks.
        conversions: events.filter(event => event.blocks?.length).length,
        events: wire.length,
        estimatedBytes: wire.reduce((sum, event) => sum + Buffer.byteLength(JSON.stringify(event)), 0),
      };
    };
    const before = metrics(baseline.sent), after = metrics(optimized.sent);
    expect(before.conversions).toBe(603);
    expect(after.conversions).toBeLessThan(35);
    expect(after.events).toEqual(after.conversions);
    expect(after.estimatedBytes).toBeLessThan(before.estimatedBytes / 10);
    expect(values(optimized.sent.at(-3))).toEqual([["A", payload]]);
    expect(optimized.sent.slice(-2)).toEqual(baseline.sent.slice(-2));
    expect(vi.getTimerCount()).toBe(0);
    console.info("Tool argument stream benchmark", { payload: Buffer.byteLength(payload), before, after });
  });

  it("drains before every lifecycle event, retaining tool stdout and replay settlement", () => {
    vi.useFakeTimers();
    const { sent, callbacks } = receiver();
    const stream = createSessionEventStream(callbacks);
    const a = tool("A"), b = tool("B");
    const msg = message(text("plan"));
    stream.observe(update("text_delta", msg));
    msg.content.push(a);
    stream.observe(update("toolcall_start", msg, 1));
    a.arguments = { content: "first" };
    stream.observe(update("toolcall_delta", msg, 1));
    a.arguments = { content: "last delta" };
    stream.observe(update("toolcall_delta", msg, 1));
    a.arguments = { content: "final A" };
    stream.observe(update("toolcall_end", msg, 1));
    stream.observe(sdkEvent("tool_execution_start", { toolCallId: "A", toolName: "write" }));
    stream.emit({ type: "waiting_user", sessionId: "", waiting: true });
    for (const output of ["stdout 1", "stderr 2"]) {
      stream.observe(sdkEvent("tool_execution_update", { toolCallId: "A", toolName: "write",
        partialResult: { content: [text(output)] } }));
    }
    stream.observe(sdkEvent("tool_execution_end", { toolCallId: "A", toolName: "write", isError: true }));
    stream.observe(sdkEvent("message_start", { message: { role: "toolResult", content: [text("failed")],
      toolCallId: "A", toolName: "write", isError: true } }));
    msg.content.push(b);
    stream.observe(update("toolcall_start", msg, 2));
    b.arguments = { content: "final B" };
    stream.observe(update("toolcall_delta", msg, 2));
    stream.observe(sdkEvent("message_end", { message: msg }));
    stream.observe(sdkEvent("agent_settled", { aborted: false }));
    stream.close();
    expect(sent.map(event => event.type)).toEqual([
      "message", "message", "message", "message", "message", "tool_progress", "waiting_user",
      "tool_progress", "tool_progress", "tool_done", "tool_result", "message", "message", "message",
    ]);
    expect(values(sent[3])).toEqual([["A", "last delta"]]);
    expect(values(sent[4])).toEqual([["A", "final A"]]);
    expect(sent.filter(event => event.deltaText).map(event => event.deltaText)).toEqual(["stdout 1", "stderr 2"]);
    expect(sent[10]?.isError).toBe(true);
    expect(values(sent.at(-1))).toEqual([["A", "final A"], ["B", "final B"]]);
    expect(sent.at(-1)?.partial).toBe(false);
    expect(callbacks.setPendingResult).toHaveBeenCalledOnce();
    const replay = new StreamReplay();
    sent.forEach((event, i) => replay.push("s", { ...event, sessionId: "s", eventSequence: i + 1 }));
    const restored = replay.get("s")!;
    expect(restored.at(-1)?.eventSequence).toBe(sent.length);
    expect(values(restored.at(-1))).toEqual(values(sent.at(-1)));
    expect(restored.filter(event => event.deltaText).map(event => event.deltaText)).toEqual(["stdout 1", "stderr 2"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("isolates interleaved tool IDs sharing the same timestamp, even if source blocks mutate", () => {
    vi.useFakeTimers();
    const { sent, callbacks } = receiver();
    const stream = createSessionEventStream(callbacks);
    const a = tool("A"), b = tool("B"), msg = message(a, b);
    for (const value of ["a1", "a2"]) {
      a.arguments = { content: value };
      stream.observe(update("toolcall_delta", msg));
    }
    b.arguments = { content: "b1" };
    stream.observe(update("toolcall_delta", msg, 1));
    b.arguments = { content: "b2" };
    stream.observe(update("toolcall_delta", msg, 1));
    a.arguments = { content: "a3" };
    stream.observe(update("toolcall_delta", msg));
    stream.close();
    expect(sent.map(event => values(event))).toEqual([
      [["A", "a1"], ["B", ""]], [["A", "a2"], ["B", ""]],
      [["A", "a2"], ["B", "b1"]], [["A", "a2"], ["B", "b2"]],
      [["A", "a3"], ["B", "b2"]],
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("contains a failed timer send and will accept the next turn after settlement", () => {
    vi.useFakeTimers();
    const { sent, callbacks } = receiver();
    const onError = vi.fn();
    let rejectSend = false;
    const stream = createSessionEventStream({ ...callbacks, onError, onEvent: event => {
      if (rejectSend) throw new Error("test delivery failure");
      callbacks.onEvent(event);
    } });
    const a = tool("A", "initial"), msg = message(a);
    stream.observe(update("toolcall_delta", msg));
    a.arguments = { content: "pending" };
    stream.observe(update("toolcall_delta", msg));
    rejectSend = true;
    expect(() => vi.advanceTimersByTime(24)).not.toThrow();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "test delivery failure" }));
    rejectSend = false;
    stream.observe(sdkEvent("agent_settled", { aborted: false }));
    stream.observe(update("toolcall_delta", message(tool("late", "ignore after settlement"))));
    expect(vi.getTimerCount()).toBe(0);
    stream.observe(sdkEvent("turn_start"));
    stream.observe(update("toolcall_delta", message(tool("next", "new turn"))));
    expect(values(sent.at(-1))).toEqual([["next", "new turn"]]);
    stream.close();
  });
});

describe("prompt-bound IPC lifecycle", () => {
  it.each(["abort", "error", "close"] as const)("flushes and detaches on %s", async outcome => {
    vi.useFakeTimers();
    ipc.send.mockImplementation(() => ({ sequence: ipc.send.mock.calls.length }));
    const abort = new AbortController();
    const unsubscribe = vi.fn();
    const host = { activePromptSessions: new Set(), memory: { frontActivity: vi.fn(), frontIdle: vi.fn() },
      bufferEvent: vi.fn(), consumeDeferredModelRefresh: () => false } as unknown as AgentPromptBridgeHost;
    const controller = new PromptBridgeController(host);
    let incoming!: (event: AgentSessionEvent) => void;
    let conclude!: () => void;
    const session = {
      subscribe: (listener: typeof incoming) => { incoming = listener; return unsubscribe; },
      prompt: () => new Promise<void>((resolve, reject) => {
        conclude = outcome === "error" ? () => reject(new Error("fixture error")) : resolve;
      }),
      getContextUsage: () => undefined,
      messages: [],
    } as unknown as AgentSession;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const done = controller.promptAndBridge(session, "s", "c", "", undefined, undefined, undefined, undefined, abort.signal);
    const msg = message(tool("A", "first"));
    const push = (value: string) => {
      msg.content[0]!.arguments = { content: value };
      incoming(update("toolcall_delta", msg));
    };
    incoming(update("toolcall_delta", msg));
    push("before external");
    controller.flushBeforeExternalEvent(session);
    ipc.send("agent:stream", { type: "waiting_user", sessionId: "s", waiting: true });
    expect(values(ipc.send.mock.calls.at(-2)?.[1])).toEqual([["A", "before external"]]);
    push("phase restart");
    push("before end");
    expect(vi.getTimerCount()).toBe(1);
    if (outcome === "abort") {
      abort.abort();
      expect(vi.getTimerCount()).toBe(0);
      expect(values(ipc.send.mock.lastCall?.[1])).toEqual([["A", "before end"]]);
      push("ignored late delta");
      incoming(sdkEvent("agent_settled", { aborted: true }));
    }
    conclude();
    await done;
    const events = ipc.send.mock.calls.map(([, event]) => event as PiChatEvent);
    expect(events.some(event => values(event)?.[0]?.[1] === "before end")).toBe(true);
    expect(events.some(event => values(event)?.[0]?.[1] === "ignored late delta")).toBe(false);
    if (outcome !== "close") {
      const terminal = events.findIndex(event => event.type === "error" || event.type === "turn_end");
      const snapshot = events.findIndex(event => values(event)?.[0]?.[1] === "before end");
      expect(terminal).toBeGreaterThan(snapshot);
    }
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
    const afterClose = ipc.send.mock.calls.length;
    push("stale subscriber");
    controller.flushBeforeExternalEvent(session);
    vi.runAllTimers();
    expect(ipc.send.mock.calls).toHaveLength(afterClose);
    expect(vi.getTimerCount()).toBe(0);
  });
});
