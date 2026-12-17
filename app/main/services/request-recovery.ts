import { net } from "electron";
import { channel } from "node:diagnostics_channel";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, AssistantMessage, AssistantMessageEvent, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { classifyApiError } from "../../shared/api-errors";
import { requestPolicy, type RequestPolicy } from "../../shared/request-policy";
import { pause, ProviderQueue, requestScope, retryAfter, type Outcome, type RecoveryUpdate } from "./request-scheduler";
import { activeToolMetrics, elapsed, modelError, writeMetric } from "./performance-metrics";

type Ai = typeof import("@earendil-works/pi-ai");
type Stream = ReturnType<ModelRuntime["streamSimple"]>;
type Controls = Pick<SimpleStreamOptions, "signal" | "maxRetries" | "onResponse" | "websocketConnectTimeoutMs">;
type Inputs = Controls & { reasoning?: unknown; sessionId?: string; maxTokens?: number; disableContinuation?: boolean };
type Start = (options: Controls) => Stream;
type ChatModel = Model<Api>;
type Preferences = Record<string, { requestPolicy?: RequestPolicy }>;
const managed = new WeakMap<ModelRuntime, Preferences>();
export const usesRequestScheduler = (runtime: ModelRuntime) => managed.has(runtime);

// Undici exposes the connection stage separately from waiting for response headers.
// Scope the watchdog to model traffic, leaving the application's proxy routing intact.
const connection = new AsyncLocalStorage<{ connecting(): void; connected(): void }>();
let watching = false;
function watchConnections() {
  if (watching) return;
  watching = true;
  channel("undici:client:beforeConnect").subscribe(() => connection.getStore()?.connecting());
  channel("undici:client:connected").subscribe(() => connection.getStore()?.connected());
  channel("undici:client:sendHeaders").subscribe(() => connection.getStore()?.connected());
}

function offline() {
  try { return net.isOnline() === false; } catch { return false; }
}

function failure(model: ChatModel, message: string, aborted = false, partial?: AssistantMessage): AssistantMessage {
  return {
    role: "assistant", api: model.api, provider: model.provider, model: model.id,
    timestamp: Date.now(), content: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    ...partial, stopReason: aborted ? "aborted" : "error", errorMessage: message,
  };
}

function verdict(ai: Ai, msg: AssistantMessage, status: number, contextWindow: number): Outcome {
  const code = classifyApiError(msg.errorMessage).code;
  if (msg.stopReason !== "error" || ai.isContextOverflow(msg, contextWindow)
    || ["quota", "authentication", "forbidden", "model_missing", "request_too_large", "context_limit", "certificate"].includes(code ?? "")
    || [400, 401, 402, 403, 404, 413, 422].includes(status)
    || /usage.limit|out of budget|available balance|freeusagelimiterror|gousagelimiterror|"code"\s*:\s*"?1308\b/i.test(msg.errorMessage ?? "")) return "neutral";
  if (status === 429 || code === "rate_limit") return "throttle";
  return status >= 500 || status === 408 || ai.isRetryableAssistantError(msg)
    || ["connection", "network", "timeout", "service_unavailable"].includes(code ?? "") ? "transient" : "neutral";
}

/** One physical request. A failed stream is only replayable before any output or tool call. */
async function attempt(model: ChatModel, start: Start, options: Inputs, signal: AbortSignal,
  deadline: number, emit: (event: AssistantMessageEvent) => void, latency: number, onProgress: () => void, measured: boolean) {
  const abort = new AbortController();
  const combined = AbortSignal.any([signal, abort.signal]);
  const began = Date.now();
  const dispatchedAt = measured ? performance.now() : 0;
  let firstTokenAt: number | null = null;
  const timing = () => ({
    firstTokenMs: firstTokenAt === null ? null : firstTokenAt - dispatchedAt,
    generationMs: firstTokenAt === null ? null : elapsed(firstTokenAt),
  });
  let settled = false, status = 0, delay = 0, responded = false, output = false, firstMs = 0;
  let partial: AssistantMessage | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const deep = !!options.reasoning && ["high", "xhigh", "max"].includes(String(options.reasoning));
  const responseMs = Math.max(30000, Math.min(60000, latency * 2));
  const arm = (ms: number) => {
    if (settled) return;
    clearTimeout(timer);
    const remaining = output ? ms : Math.min(ms, deadline - Date.now());
    timer = setTimeout(() => abort.abort(), Math.max(0, remaining));
  };
  const response = () => {
    if (responded) return;
    responded = true;
    arm((deep ? 120000 : Math.max(60000, latency * 2)) - (Date.now() - began));
  };
  const expired = () => failure(model, signal.aborted ? "Aborted" : "Request timeout", signal.aborted, partial);
  let notify!: () => void;
  const stopped = new Promise<AssistantMessage>(resolve => { notify = () => resolve(expired()); });
  combined.addEventListener("abort", notify, { once: true });
  const run = async () => {
    const stream = start({
      maxRetries: 0, websocketConnectTimeoutMs: 10000, signal: combined,
      onResponse: async (info, actual) => {
        if (combined.aborted) return;
        status = info.status;
        delay = retryAfter(info.headers);
        response();
        await options.onResponse?.(info, actual);
      },
    });
    const initial: AssistantMessageEvent[] = [];
    for await (const event of stream) {
      if (combined.aborted) return expired();
      if (event.type === "error") {
        if (output && partial && !event.error.content.length) return { ...event.error, content: partial.content };
        return event.error;
      }
      if (event.type === "done") {
        for (const pending of initial) emit(pending);
        return event.message;
      }
      response();
      partial = event.partial;
      if (measured && firstTokenAt === null && "delta" in event && event.delta) firstTokenAt = performance.now();
      if (!output && (event.type === "start" || event.type === "text_start" || event.type === "thinking_start"
        || ("delta" in event && !event.delta) || ("content" in event && !event.content))) {
        if (!("delta" in event)) initial.push(event);
        continue;
      }
      if (!output) {
        output = true;
        firstMs = Date.now() - began;
        onProgress();
        for (const pending of initial) emit(pending);
        initial.length = 0;
      }
      if (!("delta" in event) || event.delta) arm(event.type.startsWith("thinking") || deep ? 120000 : 45000);
      emit(event);
    }
    return failure(model, "Stream ended unexpectedly", false, partial);
  };
  const headers = () => { if (!responded && !combined.aborted) arm(responseMs - (Date.now() - began)); };
  headers();
  try {
    const result = await Promise.race([stopped, connection.run({
      connecting: () => { if (!responded && !combined.aborted) arm(Math.min(10000, responseMs - (Date.now() - began))); },
      connected: headers,
    }, run)]);
    return { result, output, status, delay, firstMs, ...timing() };
  } catch (error) {
    return { result: combined.aborted ? expired() : failure(model, error instanceof Error ? error.message : String(error), false, partial),
      output, status, delay, firstMs, ...timing() };
  } finally {
    settled = true;
    clearTimeout(timer!);
    combined.removeEventListener("abort", notify);
  }
}

export class RequestRecovery {
  private queues = new Map<string, ProviderQueue>();
  private latency = new Map<string, number>();
  constructor(private ai: Ai, private policyFor: (provider: string) => RequestPolicy,
    private isOffline = offline) {}

  stream(model: ChatModel, options: Inputs, start: Start): Stream {
    const stream = this.ai.createAssistantMessageEventStream();
    // Pi schedules one-token cache refreshes in the chat's async context.
    // Charge them to the same queue without retrying or changing the visible chat state.
    const warming = options.maxTokens === 1 && options.disableContinuation && options.maxRetries === 0;
    const scope = warming ? undefined : requestScope.getStore();
    // Auxiliary model work started by a tool belongs to its tool/review span.
    const metrics = activeToolMetrics.getStore() ? undefined : scope?.metrics;
    const requestId = metrics ? randomUUID() : undefined;
    const memoryLoadMs = metrics && !metrics.requestId ? metrics.memoryLoadMs : null;
    const contextBuildMs = metrics && !metrics.requestId ? Math.max(0, elapsed(metrics.started) - (memoryLoadMs ?? 0))
      : metrics?.contextTransformMs ?? null;
    if (metrics) {
      metrics.requestId = requestId;
      metrics.contextTransformMs = undefined;
    }
    let queueMs = 0;
    let firstTokenMs: number | null = null;
    let generationMs: number | null = null;
    let retryCount = 0;
    let responseStatus = 0;
    const signal = AbortSignal.any([options.signal, scope?.signal].filter((s): s is AbortSignal => !!s));
    const run = async () => {
      const configured = this.policyFor(model.provider);
      const policy = scope?.retryLimit === undefined ? configured :
        { ...configured, retries: Math.min(configured.retries, scope.retryLimit) };
      const queue = this.queues.get(model.provider) ?? new ProviderQueue();
      this.queues.set(model.provider, queue);
      const key = JSON.stringify([model.provider, model.id]);
      const budget = policy.recoverySeconds * 1000;
      const queueDeadline = Date.now() + budget;
      let deadline = Infinity, retry = 0, visible = false, lastNotice = "", waitingSince = Date.now();
      let last: AssistantMessage | undefined;
      let noticeTimer: ReturnType<typeof setTimeout> | undefined;
      const update = (event: RecoveryUpdate) => {
        try { scope?.update?.(event); } catch (error) { console.warn("[request] status update failed", error); }
      };
      const finish = (success: boolean) => {
        clearTimeout(noticeTimer);
        if (visible) update({ attempt: retry, maxAttempts: policy.retries, delayMs: 0, finished: true, success });
        visible = false;
      };
      const waiting = (ms: number) => {
        if (Date.now() - waitingSince < 2000) return;
        const id = retry + "/" + Math.ceil(ms / 1000);
        if (lastNotice === id) return;
        visible = true;
        lastNotice = id;
        update({ attempt: retry, maxAttempts: policy.retries, delayMs: ms });
      };
      const priority = warming ? 3 : scope?.priority ?? (options.sessionId ? 1 : 2);
      if (scope && priority === 0) scope.priority = 1;
      try {
        for (;;) {
          if (retry && Date.now() >= deadline) return last!;
          const queuedAt = metrics ? performance.now() : 0;
          const admission = queue.enter(policy, priority, retry ? deadline : queueDeadline, signal, waiting);
          const release = await (metrics ? admission.finally(() => { queueMs += elapsed(queuedAt); }) : admission);
          if (visible || retry) waiting(0);
          let wait = 0;
          try {
            signal.throwIfAborted();
            if (retry && Date.now() >= deadline) return last!;
            if (retry) {
              scope?.onRetry?.();
              if (!visible) noticeTimer = setTimeout(() => waiting(0), Math.max(0, waitingSince + 2000 - Date.now()));
            }
            const latency = this.latency.get(key) ?? 0;
            scope?.beforeDispatch?.();
            retryCount = retry;
            const { result, output, status, delay, firstMs, firstTokenMs: ttft, generationMs: generation } = await attempt(
              model, start, options, signal, deadline, event => stream.push(event), latency, () => finish(true), !!metrics);
            if (metrics) {
              responseStatus = status;
              firstTokenMs = ttft;
              generationMs = generation;
            }
            if (result.stopReason !== "error" && result.stopReason !== "aborted") {
              queue.record(policy, "ok");
              if (firstMs) this.latency.set(key, Math.min(60000, latency ? latency * .75 + firstMs * .25 : firstMs));
              finish(true);
              return result;
            }
            last = result;
            const outcome = verdict(this.ai, result, status, model.contextWindow);
            queue.record(policy, outcome, outcome === "neutral" ? 0 : delay);
            const partial = result.content.some(block => block.type === "text" ? block.text : block.type === "thinking" ? block.thinking : true);
            if (warming || scope?.singleAttempt || output || partial || outcome === "neutral" || retry >= policy.retries || signal.aborted) return result;
            if (!retry) {
              if (visible) finish(false);
              waitingSince = Date.now();
              deadline = waitingSince + budget;
            }
            wait = Math.max(delay, queue.retryDelay(policy), Math.min(15000, 1000 * 2 ** retry));
            if (Date.now() + wait >= deadline) return result;
            retry++;
          } finally {
            clearTimeout(noticeTimer);
            release();
          }
          const wake = Date.now() + wait;
          let disconnected = false;
          while (Date.now() < deadline) {
            const down = this.isOffline() && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(model.baseUrl);
            if (!down && (disconnected || Date.now() >= wake)) break;
            disconnected ||= down;
            waiting(down ? 0 : wake - Date.now());
            await pause(Math.min(250, deadline - Date.now(), down ? 250 : wake - Date.now()), signal);
          }
        }
      } catch (error) {
        if (signal.aborted) return failure(model, "Aborted", true);
        return last ?? failure(model, error instanceof Error ? error.message : String(error));
      } finally { finish(false); }
    };
    void run().catch(error => failure(model, String(error))).then(message => {
      if (metrics) try {
        for (const block of message.content) {
          if (block.type === "toolCall") metrics.toolRequests.set(block.id, requestId);
        }
        const failed = ["pending", "error", "aborted"].includes(message.stopReason);
        const { input = 0, cacheRead = 0, cacheWrite = 0, output = 0 } = message.usage ?? {};
        writeMetric("model_request_metrics", { sessionId: metrics.sessionId, turnId: metrics.turnId, requestId,
          queueMs, contextBuildMs, memoryLoadMs, firstTokenMs, generationMs, retryCount, contextWindow: model.contextWindow,
          tokensPerSecond: generationMs && output ? output * 1000 / generationMs : null,
          inputTokens: input + cacheRead + cacheWrite, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, outputTokens: output,
          errorCode: failed ? modelError(message.errorMessage, message.stopReason === "aborted", responseStatus) : undefined });
      } catch { /* The provider result must settle even if observation fails. */ }
      if (message.stopReason === "pending") {
        stream.push({ type: "error", reason: "error", error: failure(model, "Stream ended unexpectedly", false, message) });
      } else if (message.stopReason === "error" || message.stopReason === "aborted") {
        stream.push({ type: "error", reason: message.stopReason, error: message });
      } else stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
    });
    return stream;
  }
}

/** complete/completeSimple delegate to these exact methods. Virtual models re-enter after routing. */
export async function installRequestRecovery(runtime: ModelRuntime, preferences: Preferences) {
  if (managed.has(runtime)) { managed.set(runtime, preferences); return; }
  const recovery = new RequestRecovery(await import("@earendil-works/pi-ai"), id => requestPolicy(managed.get(runtime)?.[id]?.requestPolicy));
  watchConnections();
  const simple = runtime.streamSimple.bind(runtime);
  const raw = runtime.stream.bind(runtime);
  runtime.streamSimple = (model, context, options) => model.api === "pi-virtual" ? simple(model, context, options)
    : recovery.stream(model, options ?? {}, next => simple(model, context, { ...options, ...next }));
  runtime.stream = (model, context, options) => recovery.stream(model, options ?? {}, next => raw(model, context, { ...options, ...next } as typeof options));
  managed.set(runtime, preferences);
}
