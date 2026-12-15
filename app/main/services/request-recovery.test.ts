import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as ai from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { requestPolicy, type RequestPolicy } from "../../shared/request-policy";
import { RequestRecovery } from "./request-recovery";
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
  expect(update).toHaveBeenCalledWith({ attempt: 1, delayMs: 0, maxAttempts: 5 });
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
  await advance(44000);
  s.push({ type: "text_delta", contentIndex: 0, delta: "more", partial });
  await advance(45000);
  expect(await result).toMatchObject({ stopReason: "error", content: partial.content, errorMessage: "Request timeout" });
  expect(start).toHaveBeenCalledTimes(2);
});

it.each([["headers", 30000], ["output", 60000], ["deep", 120000]] as const)("times out stalled %s", async (mode, limit) => {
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
