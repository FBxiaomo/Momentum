import { shrinkRequestImages } from "./image-request";
import { channel } from "node:diagnostics_channel";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as ai from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { EMPTY_REPLY_MESSAGE } from "../../shared/empty-reply";
import { chatReplyContext, recoveryEffort } from "./chat-reply";
import { requestPolicy, type RequestPolicy } from "../../shared/request-policy";
import { RequestRecovery, transportFailure } from "./request-recovery";
import { ProviderQueue, requestScope, retryAfter } from "./request-scheduler";

vi.mock("electron", () => ({ net: { isOnline: () => true } }));
const model = { id: "demo", api: "openai-completions", baseUrl: "https://example.invalid", provider: "a", contextWindow: 10000 } as ai.Model<ai.Api>;
const clock = () => Date.now();
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const failed = (errorMessage = "503 Server busy") => {
  const stream = ai.createAssistantMessageEventStream();
  stream.push({ type: "error", reason: "error", error: fauxAssistantMessage([], { stopReason: "error", errorMessage }) });
  return stream;
};
const ok = () => {
  const stream = ai.createAssistantMessageEventStream();
  stream.push({ type: "done", reason: "stop", message: fauxAssistantMessage("ok") });
  return stream;
};
const scheduler = (policy: Partial<RequestPolicy> = {}, offline = () => false) =>
  new RequestRecovery(ai, () => requestPolicy(policy), offline);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:00Z")); });
afterEach(() => { vi.useRealTimers(); });

const chatScope = () => ({ priority: 0, chatReply: { sessionId: "chat", retried: false }, update: vi.fn() });
const chatOptions = { sessionId: "chat", reasoning: "high" };
const emptyStream = (reason: "length" | "stop" = "stop") => {
  const stream = ai.createAssistantMessageEventStream();
  const message = fauxAssistantMessage([fauxThinking("draft"), { type: "text", text: " \n\u200b" }], { stopReason: reason });
  stream.push({ type: "start", partial: message });
  stream.push({ type: "thinking_delta", contentIndex: 0, delta: "draft", partial: message });
  stream.push({ type: "done", reason, message });
  return stream;
};

it("limits recovery to one request per prompt, including subsequent tool turns", async () => {
  const scope = chatScope(), runtime = scheduler();
  const call = fauxAssistantMessage(fauxToolCall("read", { path: "a" }), { stopReason: "toolUse" });
  const start = vi.fn().mockImplementationOnce(() => emptyStream("length")).mockImplementationOnce(() => {
    const stream = ai.createAssistantMessageEventStream();
    stream.push({ type: "start", partial: call });
    stream.push({ type: "done", reason: "toolUse", message: call });
    return stream;
  }).mockImplementation(() => emptyStream());
  await requestScope.run(scope, async () => {
    const response = runtime.stream({ ...model, reasoning: true }, chatOptions, start);
    const events = [];
    for await (const event of response) events.push(event.type);
    expect(events).toEqual(["start", "thinking_delta", "done"]);
    expect((await response.result()).content).toEqual(call.content);
    expect(await runtime.stream(model, chatOptions, start).result()).toMatchObject({
      stopReason: "error", errorMessage: EMPTY_REPLY_MESSAGE,
    });
  });
  expect(start).toHaveBeenCalledTimes(3);
  expect(start.mock.calls[1]![0].reasoning).toBe("medium");
  expect(start.mock.calls[2]![0].reasoning).toBeUndefined();
  expect(chatOptions.reasoning).toBe("high");
  expect(vi.getTimerCount()).toBe(0);
});

it("never replays visible text or a started tool even when the final payload is empty", async () => {
  for (const tool of [false, true]) {
    const start = vi.fn(() => {
      const stream = ai.createAssistantMessageEventStream();
      const partial = fauxAssistantMessage(tool ? fauxToolCall("edit", {}) : "visible");
      stream.push({ type: "start", partial });
      if (tool) stream.push({ type: "toolcall_start", contentIndex: 0, partial });
      else stream.push({ type: "text_delta", contentIndex: 0, delta: "visible", partial });
      stream.push({ type: "done", reason: "stop", message: fauxAssistantMessage([]) });
      return stream;
    });
    const result = await requestScope.run(chatScope(), () => scheduler().stream(model, chatOptions, start).result());
    expect(result.stopReason).toBe("error");
    expect(start).toHaveBeenCalledOnce();
  }
});

it.each(["disabled", "veto", "single", "anotherSession", "warming"])("respects %s for empty replies", async mode => {
  const scope = { ...chatScope(), singleAttempt: mode === "single" };
  const options = mode === "anotherSession" ? { sessionId: "other" } : mode === "warming"
    ? { ...chatOptions, disableContinuation: true, maxTokens: 1, maxRetries: 0 } : chatOptions;
  const starts = vi.fn();
  const result = await requestScope.run(scope, () => scheduler({ retries: mode === "disabled" ? 0 : 3 }).stream(model, options, next => {
    starts();
    if (mode === "veto") void next.onResponse?.({ status: 200, headers: { "x-should-retry": "false" } }, model);
    return emptyStream();
  }).result());
  expect(result.stopReason).toBe(["anotherSession", "warming"].includes(mode) ? "stop" : "error");
  expect(starts).toHaveBeenCalledOnce();
  expect(scope.update).not.toHaveBeenCalled();
});

it.each([false, true])("limits the thinking-only retry even while deltas arrive, cancel=%s", async cancel => {
  const abort = new AbortController(), scope = chatScope();
  const stream = ai.createAssistantMessageEventStream();
  const start = vi.fn().mockImplementationOnce(() => emptyStream()).mockImplementation(() => stream);
  const result = requestScope.run(scope, () => scheduler({ recoverySeconds: 10 })
    .stream(model, { ...chatOptions, signal: abort.signal }, start).result());
  await advance(1000);
  const partial = fauxAssistantMessage(fauxThinking("draft"));
  for (let i = 0; i < 8; i++) {
    stream.push({ type: "thinking_delta", contentIndex: 0, delta: "draft", partial });
    await advance(1000);
  }
  if (cancel) abort.abort();
  await advance(1000);
  expect(await result).toMatchObject(cancel ? { stopReason: "aborted" } : { stopReason: "error", errorMessage: EMPTY_REPLY_MESSAGE });
  expect(scope.update).toHaveBeenLastCalledWith(expect.objectContaining({ finished: true, success: false }));
  expect(start).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("nudges repeated reads and long inspections without modifying the transcript or escalating effort", () => {
  const read = (offset: number) => fauxAssistantMessage(fauxToolCall("read", { path: "a", offset }), { stopReason: "toolUse" });
  const repeated = { messages: [read(1), read(1), read(1)] };
  expect(chatReplyContext(repeated, false).messages.at(-1)?.role).toBe("system");
  expect(repeated.messages).toHaveLength(3);
  const ranges = { messages: [read(1), read(2), read(3)] };
  expect(chatReplyContext(ranges, false)).toBe(ranges);
  const long = { messages: Array.from({ length: 12 }, (_, i) => read(i)) };
  expect(chatReplyContext(long, false).messages).toHaveLength(13);
  const changed = { messages: [...long.messages, fauxAssistantMessage(fauxToolCall("edit", {})), read(4)] };
  expect(chatReplyContext(changed, false)).toBe(changed);
  expect(recoveryEffort("high", ["off", "low", "high"])).toBe("low");
  expect(recoveryEffort("minimal", ["off", "low"])).toBeUndefined();
  expect(recoveryEffort(undefined, ["medium"])).toBeUndefined();
});

it("distinguishes a TLS reset from a rejected connection or a provider response", () => {
  expect(transportFailure("ECONNRESET Client network socket disconnected before secure TLS connection was established")).toBe("tlsReset");
  expect(transportFailure("read ECONNRESET")).toBe("reset");
  expect(transportFailure("connect ECONNREFUSED")).toBe("refused");
  expect(transportFailure("429 Too many requests")).toBeUndefined();
});

it("bounds consecutive retries, counts silent attempts and clears the final notice", async () => {
  const start = clock(), calls: number[] = [];
  const update = vi.fn(), onRetry = vi.fn();
  const result = requestScope.run({ priority: 0, update, onRetry }, () =>
    scheduler({ smart: false }).stream(model, {}, options => {
      expect(options.maxRetries).toBe(0);
      calls.push(clock() - start);
      return failed();
    }).result());
  await advance(1999);
  expect(update).not.toHaveBeenCalled();
  expect(onRetry).toHaveBeenCalledOnce();
  await advance(28001);
  expect((await result).stopReason).toBe("error");
  expect(calls).toEqual([0, 1000, 3000, 7000, 15000, 30000]);
  expect(onRetry).toHaveBeenCalledTimes(5);
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ finished: true, success: false }));
  expect(vi.getTimerCount()).toBe(0);
});

it("counts time in a stuck retry and cancels its transport at the recovery deadline", async () => {
  let signal: AbortSignal | undefined;
  const update = vi.fn();
  const result = requestScope.run({ priority: 1, update }, () =>
    scheduler({ recoverySeconds: 10 }).stream(model, {}, options => {
      if (!signal) { signal = options.signal; return failed(); }
      signal = options.signal;
      return ai.createAssistantMessageEventStream();
    }).result());
  await advance(9999);
  expect(update).toHaveBeenCalledWith({ attempt: 1, delayMs: 0, maxAttempts: 5, reason: "server" });
  expect(signal?.aborted).toBe(false);
  await advance(1);
  expect(signal?.aborted).toBe(true);
  expect((await result).errorMessage).toMatch(/timeout/i);
});

it("respects server dates, milliseconds, and delays beyond the recovery window", async () => {
  expect(retryAfter({ "Retry-After": new Date(clock() + 5000).toUTCString() })).toBe(5000);
  expect(retryAfter({ "retry-after-ms": "897" })).toBe(897);
  expect(retryAfter({ "retry-after": "n/a" })).toBe(0);
  const calls = vi.fn();
  const result = await scheduler().stream(model, {}, options => {
    calls();
    void options.onResponse?.({ status: 429, headers: { "retry-after": "61" } }, model);
    return failed("429");
  }).result();
  expect(result.errorMessage).toBe("429");
  expect(calls).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["401 Invalid API key", "403 Forbidden", "404 model not found", "429 insufficient_quota",
  "429 Monthly usage limit reached", "maximum context length exceeded"])("does not replay %s", async message => {
  const start = vi.fn(() => failed(message));
  const result = await scheduler().stream(model, {}, start).result();
  expect(result.errorMessage).toBe(message);
  expect(start).toHaveBeenCalledOnce();
});

it("resumes on network recovery and lets stop cancel a pending backoff immediately", async () => {
  let offline = true;
  const start = vi.fn().mockImplementationOnce(() => failed("fetch failed")).mockImplementation(ok);
  const result = scheduler({}, () => offline).stream(model, {}, start).result();
  await advance(200);
  offline = false;
  await advance(50);
  expect((await result).stopReason).toBe("stop");
  const controller = new AbortController();
  const retry = vi.fn(() => failed());
  const pending = scheduler().stream(model, { signal: controller.signal }, retry).result();
  await advance(300);
  controller.abort();
  expect((await pending).stopReason).toBe("aborted");
  expect(retry).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["text", "tool"])("keeps partial %s and never repeats it on a disconnect", async kind => {
  const partial = fauxAssistantMessage(kind === "text" ? "kept" : fauxToolCall("write", {}));
  const start = vi.fn(() => {
    const s = ai.createAssistantMessageEventStream();
    s.push({ type: "start", partial });
    if (kind === "text") s.push({ type: "text_delta", contentIndex: 0, delta: "kept", partial });
    else s.push({ type: "toolcall_start", contentIndex: 0, partial });
    s.push({ type: "error", reason: "error", error: { ...partial, stopReason: "error", errorMessage: "fetch failed" } });
    return s;
  });
  expect((await scheduler().stream(model, {}, start).result()).content).toEqual(partial.content);
  expect(start).toHaveBeenCalledOnce();
});

it("releases the recovery deadline on output and watches idle time during generation", async () => {
  const s = ai.createAssistantMessageEventStream();
  const partial = fauxAssistantMessage("kept");
  const start = vi.fn().mockImplementationOnce(() => failed()).mockImplementation(() => s);
  const result = scheduler({ recoverySeconds: 10 }).stream(model, {}, start).result();
  await advance(1100);
  s.push({ type: "text_delta", contentIndex: 0, delta: "kept", partial });
  await advance(179000);
  s.push({ type: "text_delta", contentIndex: 0, delta: "more", partial });
  await advance(180000);
  expect(await result).toMatchObject({ stopReason: "error", content: partial.content, errorMessage: "Request timeout" });
  expect(start).toHaveBeenCalledTimes(2);
});

it.each([["headers", 300000], ["output", 300000], ["deep", 480000]] as const)("times out stalled %s", async (mode, limit) => {
  const result = scheduler({ retries: 0 }).stream(model, { reasoning: mode === "deep" ? "high" : undefined }, options => {
    if (mode !== "headers") void options.onResponse?.({ status: 200, headers: {} }, model);
    return ai.createAssistantMessageEventStream();
  }).result();
  const done = vi.fn();
  void result.then(done);
  await advance(limit - 1);
  expect(done).not.toHaveBeenCalled();
  await advance(1);
  expect((await result).errorMessage).toMatch(/timeout/i);
});

it("accepts a cold 43s response and starts a separate first-output timer at the headers", async () => {
  const stream = ai.createAssistantMessageEventStream();
  const partial = fauxAssistantMessage("ok");
  const start = vi.fn((opts: ai.SimpleStreamOptions) => {
    setTimeout(() => void opts.onResponse?.({ status: 200, headers: {} }, model), 43_000);
    return stream;
  });
  const update = vi.fn();
  const result = requestScope.run({ priority: 0, update }, () => scheduler().stream(model, {}, start).result());
  await advance(30_000);
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ attempt: 0, reason: "waitingHeaders" }));
  await advance(312_999);
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ attempt: 0, reason: "waitingOutput" }));
  expect(start.mock.calls[0]![0].signal?.aborted).toBe(false);
  stream.push({ type: "text_delta", contentIndex: 0, delta: "ok", partial });
  stream.push({ type: "done", reason: "stop", message: partial });
  expect((await result).stopReason).toBe("stop");
  expect(start).toHaveBeenCalledOnce();
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ finished: true, success: true }));
  expect(vi.getTimerCount()).toBe(0);
});

it("reports sending, waiting for headers and waiting for output separately without replaying the request", async () => {
  const request = { method: "POST" };
  const update = vi.fn(), controller = new AbortController();
  const start = vi.fn(() => {
    channel("undici:request:create").publish({ request });
    channel("undici:client:sendHeaders").publish({ request });
    return ai.createAssistantMessageEventStream();
  });
  const result = requestScope.run({ priority: 0, update, signal: controller.signal }, () =>
    scheduler().stream(model, {}, start).result());
  await advance(30_000);
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ reason: "sendingRequest", elapsedSeconds: 30 }));
  channel("undici:request:bodySent").publish({ request: { method: "CONNECT" } });
  expect(update).toHaveBeenCalledOnce();
  channel("undici:request:bodySent").publish({ request });
  await advance(10_000);
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ reason: "requestSent", elapsedSeconds: 40 }));
  channel("undici:request:headers").publish({ request });
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ reason: "waitingOutput", elapsedSeconds: 40 }));
  controller.abort();
  expect((await result).stopReason).toBe("aborted");
  expect(start).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("limits a pending connection to 15s without cutting off an already connected request", async () => {
  const runtime = scheduler({ retries: 0 });
  const connected = ai.createAssistantMessageEventStream();
  const a = runtime.stream(model, {}, () => {
    channel("undici:client:beforeConnect").publish({});
    return ai.createAssistantMessageEventStream();
  }).result();
  const b = runtime.stream(model, {}, () => {
    channel("undici:client:beforeConnect").publish({});
    channel("undici:client:connected").publish({});
    return connected;
  }).result();
  const done = vi.fn();
  void a.then(done);
  await advance(14_999);
  expect(done).not.toHaveBeenCalled();
  await advance(1);
  expect((await a).errorMessage).toMatch(/timeout/i);
  await advance(30_000);
  connected.push({ type: "done", reason: "stop", message: fauxAssistantMessage("ok") });
  expect((await b).stopReason).toBe("stop");
});

it.each([429, 502, 504])("honors a provider veto on an otherwise retryable %s", async status => {
  const dispatch = vi.fn();
  const result = scheduler({ retries: 3 }).stream(model, {}, options => {
    dispatch();
    void options.onResponse?.({ status, headers: { "X-Should-Retry": "false" } }, model);
    return failed(status === 429 ? "rate_limit" : "getaddrinfo ENOTFOUND");
  }).result();
  await advance(60_000);
  expect((await result).stopReason).toBe("error");
  expect(dispatch).toHaveBeenCalledOnce();
});

it("keeps an eight-minute thinking allowance and never replays partial reasoning", async () => {
  const stream = ai.createAssistantMessageEventStream();
  const partial = fauxAssistantMessage([{ type: "thinking", thinking: "working" }]);
  const start = vi.fn(() => stream);
  const result = scheduler().stream(model, {}, start).result();
  stream.push({ type: "thinking_delta", contentIndex: 0, delta: "working", partial });
  await advance(479_999);
  expect(vi.getTimerCount()).toBe(1);
  await advance(1);
  expect(await result).toMatchObject({ stopReason: "error", content: partial.content });
  expect(start).toHaveBeenCalledOnce();
});

it("keeps a stoppable chat alive through an outage and restores the provider budget on reconnect", async () => {
  let offline = true;
  const update = vi.fn(), controller = new AbortController(), calls: number[] = [];
  const began = clock();
  const result = requestScope.run({ priority: 0, update, signal: controller.signal, reconnectOnDisconnect: true }, () =>
    scheduler({ retries: 1, recoverySeconds: 10 }, () => offline).stream(model, {}, () => {
      calls.push(clock() - began);
      if (offline) return failed("fetch failed");
      return calls.length === 6 ? failed("503 Service unavailable") : ok();
    }).result());
  await advance(80_000);
  expect(calls).toEqual([0, 5000, 15000, 35000, 75000]);
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ reason: "offline", attempt: 5, maxAttempts: 0, delayMs: 55000 }));
  offline = false;
  await advance(22_000);
  expect((await result).stopReason).toBe("stop");
  expect(calls).toHaveLength(7);
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ reason: "server", attempt: 1, maxAttempts: 1 }));
  expect(vi.getTimerCount()).toBe(0);
});

it("recovers a dropped 200 stream before the first token without replaying the empty start", async () => {
  let offline = true;
  const update = vi.fn(), controller = new AbortController();
  const start = vi.fn((opts: ai.SimpleStreamOptions) => {
    if (!offline) return ok();
    void opts.onResponse?.({ status: 200, headers: {} }, model);
    const stream = ai.createAssistantMessageEventStream();
    stream.push({ type: "start", partial: fauxAssistantMessage([]) });
    stream.push({ type: "error", reason: "error", error: fauxAssistantMessage([], {
      stopReason: "error", errorMessage: "ECONNRESET",
    }) });
    return stream;
  });
  const result = requestScope.run({ priority: 0, update, signal: controller.signal, reconnectOnDisconnect: true },
    () => scheduler({ retries: 1, recoverySeconds: 10 }, () => offline).stream(model, {}, start));
  await advance(12_000);
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ reason: "offline", attempt: 2 }));
  offline = false;
  await advance(250);
  const events = [];
  for await (const event of result) events.push(event.type);
  expect(events).toEqual(["done"]);
  expect(start).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("frees the queue during network recovery and cancels immediately even with no retry deadline", async () => {
  const controller = new AbortController(), update = vi.fn();
  const runtime = scheduler({ concurrency: 1 }, () => true);
  const start = vi.fn(() => failed("Network error"));
  const result = requestScope.run({ priority: 0, signal: controller.signal, update, reconnectOnDisconnect: true },
    () => runtime.stream(model, {}, start).result());
  await advance(2100);
  expect((await runtime.stream(model, {}, ok).result()).stopReason).toBe("stop");
  controller.abort();
  expect((await result).stopReason).toBe("aborted");
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ finished: true, success: false }));
  expect(start).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["disabled", "background", "local", "online reset", "limited", "unauthorized"])("keeps %s out of persistent recovery", async kind => {
  const start = vi.fn(() => failed(kind === "unauthorized" ? "401 Invalid API key" : "ECONNRESET"));
  const remote = kind === "local" ? { ...model, baseUrl: "http://127.0.0.1:8080" } : model;
  const result = requestScope.run({ priority: 0, signal: new AbortController().signal,
    retryLimit: kind === "limited" ? 1 : undefined, reconnectOnDisconnect: kind !== "background" },
    () => scheduler({ recoverySeconds: 10, retries: kind === "disabled" ? 0 : 1 }, () => kind !== "online reset")
      .stream(remote, {}, start).result());
  await advance(11_000);
  expect((await result).stopReason).toBe("error");
  expect(start.mock.calls.length).toBeLessThanOrEqual(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("shares the rolling RPM window across models but isolates providers", async () => {
  const runtime = scheduler({ rpm: 1, recoverySeconds: 90 });
  const start = vi.fn(ok);
  await runtime.stream(model, {}, start).result();
  const queued = runtime.stream({ ...model, id: "other" }, {}, start).result();
  await runtime.stream({ ...model, provider: "b" }, {}, start).result();
  await advance(59999);
  expect(start).toHaveBeenCalledTimes(2);
  await advance(1);
  expect((await queued).stopReason).toBe("stop");
  expect(start).toHaveBeenCalledTimes(3);
});

it("prioritizes foreground work, ages old tickets, and drops cancelled tickets", async () => {
  const queue = new ProviderQueue(), order: number[] = [];
  const enter = async (priority: number, controller = new AbortController()) => {
    const release = await queue.enter(requestPolicy({ concurrency: 1 }), priority, clock() + 30000, controller.signal, () => {});
    order.push(priority);
    return release;
  };
  const release = await enter(1);
  const background = enter(3), foreground = enter(0), controller = new AbortController();
  const cancelled = enter(0, controller);
  controller.abort();
  await expect(cancelled).rejects.toThrow();
  release();
  await advance(200);
  const next = await foreground;
  expect(order).toEqual([1, 0]);
  await advance(15000);
  const later = enter(0);
  next();
  await advance(200);
  (await background)();
  await advance(200);
  (await later)();
  expect(order).toEqual([1, 0, 3, 0]);
});

it("admits just one probe after four failures and gradually restores concurrency", async () => {
  const queue = new ProviderQueue(), policy = requestPolicy();
  const enter = () => queue.enter(policy, 0, clock() + 30000, new AbortController().signal, () => {});
  for (let i = 0; i < 4; i++) queue.record(policy, "transient");
  const first = enter(), second = enter(), admitted = vi.fn();
  void first.then(admitted); void second.then(admitted);
  await advance(9999);
  expect(admitted).not.toHaveBeenCalled();
  await advance(501);
  expect(admitted).toHaveBeenCalledOnce();
  queue.record(policy, "ok");
  (await first)();
  await advance(100);
  (await second)();
  expect(admitted).toHaveBeenCalledTimes(2);
});

it("isolates model cooldowns while keeping the account queue shared", async () => {
  const queue = new ProviderQueue(), policy = requestPolicy({ concurrency: 3 });
  queue.record(policy, "throttle", 5000, "model-a", "model");
  const b = await queue.enter(policy, 0, clock() + 30000, new AbortController().signal, () => {}, "model-b");
  b();
  const a = queue.enter(policy, 0, clock() + 30000, new AbortController().signal, () => {}, "model-a");
  await advance(4999);
  let admitted = false;
  void a.then(release => { admitted = true; release(); });
  expect(admitted).toBe(false);
  await advance(1);
  expect(admitted).toBe(true);
});

it.each([1, 2, 3])("同一服务商每分钟 %i 次时给下一条聊天保留一次，跨模型也生效", async rpm => {
  const runtime = scheduler({ concurrency: 1, rpm, smart: false });
  const predict = vi.fn(ok);
  const prediction = () => requestScope.run({ priority: 3, reserveForegroundRpm: true, singleAttempt: true },
    () => runtime.stream({ ...model, id: "small" }, {}, predict).result());
  for (let n = 0; n < rpm - 1; n++) expect((await prediction()).stopReason).toBe("stop");
  expect((await prediction()).stopReason).toBe("aborted");
  expect(predict).toHaveBeenCalledTimes(rpm - 1);
  expect((await requestScope.run(chatScope(), () => runtime.stream(model, chatOptions, ok).result())).stopReason).toBe("stop");
  await advance(60_001);
  expect((await prediction()).stopReason).toBe(rpm > 1 ? "stop" : "aborted");
});

it("单并发下，预测中止后立即释放服务商额度给主对话", async () => {
  const runtime = scheduler({ concurrency: 1, smart: false });
  const controller = new AbortController();
  const stalled = vi.fn(() => ai.createAssistantMessageEventStream());
  const prediction = requestScope.run({ priority: 3, reserveForegroundRpm: true, signal: controller.signal },
    () => runtime.stream(model, {}, stalled).result());
  await advance(0);
  expect(stalled).toHaveBeenCalledOnce();
  const start = vi.fn(ok);
  const prompt = requestScope.run(chatScope(), () => runtime.stream(model, chatOptions, start).result());
  await advance(0);
  expect(start).not.toHaveBeenCalled();
  controller.abort();
  await advance(0);
  expect(start).toHaveBeenCalledOnce();
  expect((await prediction).stopReason).toBe("aborted");
  expect((await prompt).stopReason).toBe("stop");
});

it("reserves one slot for a foreground request when background work is active", async () => {
  const queue = new ProviderQueue(), policy = requestPolicy({ smart: false, concurrency: 3 });
  const enter = (priority: number) => queue.enter(policy, priority, clock() + 30000, new AbortController().signal, () => {});
  const background = [await enter(3), await enter(3)];
  let foreground!: () => void;
  const pending = enter(3).then(release => { foreground = release; });
  await Promise.resolve();
  await advance(16_000); // Aged background work cannot take the reserved lane.
  const main = await enter(0);
  main();
  expect(foreground).toBeUndefined();
  background.forEach(release => release());
  await advance(200);
  await pending;
  foreground();
});

it("does not retry DNS or refused-address failures", async () => {
  for (const message of ["ENOTFOUND api.example", "ECONNREFUSED api.example"]) {
    const start = vi.fn(() => failed(message));
    const result = await scheduler().stream(model, {}, start).result();
    expect(result.errorMessage).toBe(message);
    expect(start).toHaveBeenCalledOnce();
  }
});

it("recovers a per-minute quota error without exposing empty starts or a brief retry", async () => {
  const update = vi.fn();
  const start = vi.fn().mockImplementationOnce(() => {
    const stream = ai.createAssistantMessageEventStream();
    stream.push({ type: "start", partial: fauxAssistantMessage([]) });
    stream.push({ type: "error", reason: "error", error: fauxAssistantMessage([], {
      stopReason: "error", errorMessage: "429 Quota exceeded for RequestsPerMinute",
    }) });
    return stream;
  }).mockImplementation(ok);
  const stream = requestScope.run({ priority: 0, update }, () => scheduler().stream(model, {}, start));
  await advance(1000);
  const events = [];
  for await (const event of stream) events.push(event.type);
  expect(events).toEqual(["done"]);
  expect(start).toHaveBeenCalledTimes(2);
  expect(update).not.toHaveBeenCalled();
});

it("shows the remaining server delay and stops the countdown when cancelled", async () => {
  const controller = new AbortController(), update = vi.fn();
  const result = requestScope.run({ priority: 0, update, signal: controller.signal }, () => scheduler().stream(model, {}, opts => {
    void opts.onResponse?.({ status: 429, headers: { "Retry-After": "5" } }, model);
    return failed("429");
  }).result());
  await advance(3100);
  expect(update.mock.calls.map(([event]) => event.delayMs)).toEqual([3000, 2000]);
  controller.abort();
  expect((await result).stopReason).toBe("aborted");
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ finished: true, success: false }));
  expect(vi.getTimerCount()).toBe(0);
});

it("does not turn a scheduled cache refresh into a chat retry", async () => {
  const start = vi.fn(() => failed());
  const result = await scheduler().stream(model, { maxTokens: 1, disableContinuation: true, maxRetries: 0 }, start).result();
  expect(result.stopReason).toBe("error");
  expect(start).toHaveBeenCalledOnce();
});

it("honors both a group retry ceiling and a provider disabling retries", async () => {
  for (const retries of [0, 4]) {
    const start = vi.fn(() => failed());
    const result = requestScope.run({ priority: 2, retryLimit: 1 }, () =>
      scheduler({ retries }).stream(model, {}, start).result());
    await advance(5000);
    expect((await result).stopReason).toBe("error");
    expect(start).toHaveBeenCalledTimes(retries ? 2 : 1);
  }
});

it("cancels the pending group retry when steering aborts an obsolete stage", async () => {
  const controller = new AbortController();
  const start = vi.fn(() => failed());
  const check = vi.fn();
  const result = requestScope.run({ priority: 2, retryLimit: 1, signal: controller.signal, beforeDispatch: check }, () =>
    scheduler().stream(model, {}, start).result());
  await advance(999);
  controller.abort();
  await advance(6000);
  expect((await result).stopReason).toBe("aborted");
  expect(start).toHaveBeenCalledOnce();
  expect(check).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("allows a child to wait beyond the retry budget for its first model slot", async () => {
  const runtime = scheduler({ smart: false, concurrency: 1, recoverySeconds: 10 });
  const held = ai.createAssistantMessageEventStream();
  const first = runtime.stream(model, {}, () => held).result();
  await advance(1);
  const start = vi.fn(ok);
  const update = vi.fn();
  const child = requestScope.run({ priority: 2, subagent: true, update },
    () => runtime.stream(model, {}, start).result());
  await advance(15_000);
  expect(start).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ reason: "queue" }));
  held.push({ type: "done", reason: "stop", message: fauxAssistantMessage("done") });
  await first;
  await advance(200);
  expect((await child).stopReason).toBe("stop");
  expect(start).toHaveBeenCalledOnce();
});

it("silently retries a rejected image request once only when the payload changed", async () => {
  for (const changed of [true, false]) {
    const reduce = vi.fn(async () => changed);
    const start = vi.fn(() => failed("413 Payload Too Large"));
    const response = scheduler().stream(model, {}, start, reduce);
    await advance(100);
    expect((await response.result()).stopReason).toBe("error");
    expect(start).toHaveBeenCalledTimes(changed ? 2 : 1);
    expect(reduce).toHaveBeenCalledTimes(1);
  }
});

it("recovers an HTTP 413 without surfacing a failed reply", async () => {
  let calls = 0;
  const response = scheduler().stream(model, {}, options => {
    if (calls++) return ok();
    void options.onResponse?.({ status: 413, headers: {} }, model);
    return failed("gateway");
  }, async () => true);
  await advance(100);
  expect((await response.result()).stopReason).toBe("stop");
  expect(calls).toBe(2);
});

it("keeps the original attachments and text when compressing the transport copy", async () => {
  const image = { type: "image" as const, data: "x".repeat(50000), mimeType: "image/png" };
  const context: ai.Context = { messages: [{ role: "user", timestamp: 1, content: [{ type: "text", text: "a" }, image] }] };
  const result = await shrinkRequestImages(context, new AbortController().signal, async () => ({
    data: "small", mimeType: "image/jpeg", originalHeight: 100, originalWidth: 100, width: 80, height: 80, wasResized: true,
  }));
  expect(result.messages[0].content).toEqual([{ type: "text", text: "a" }, { ...image, data: "small", mimeType: "image/jpeg" }]);
  expect(context.messages[0].content).toEqual([{ type: "text", text: "a" }, image]);
});

it("does not show a retry banner while the smaller request is pending", async () => {
  const scope = chatScope();
  const pending = ai.createAssistantMessageEventStream();
  let calls = 0;
  const response = requestScope.run(scope, () => scheduler().stream(model, {}, () =>
    calls++ ? pending : failed("413 Payload Too Large"), async () => true));
  await advance(3000);
  expect(scope.update).not.toHaveBeenCalled();
  pending.push({ type: "done", reason: "stop", message: fauxAssistantMessage("ok") });
  expect((await response.result()).stopReason).toBe("stop");
});
