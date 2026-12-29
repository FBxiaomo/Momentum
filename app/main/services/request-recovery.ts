import { record, traceFor } from "./diagnostic-log";
import { shrinkRequestImages } from "./image-request";
import { net } from "electron";
import { channel } from "node:diagnostics_channel";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, AssistantMessage, AssistantMessageEvent, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { classifyApiError } from "../../shared/api-errors";
import { EMPTY_REPLY_MESSAGE, hasVisibleText, isEmptyReply } from "../../shared/empty-reply";
import { chatReplyContext, recoveryEffort } from "./chat-reply";
import { requestPolicy, type RecoveryReason, type RequestPolicy } from "../../shared/request-policy";
import { ForegroundRpmReserved, pause, ProviderQueue, requestScope, retryAfter, type FailureScope, type Outcome, type RecoveryUpdate } from "./request-scheduler";
import { activeToolMetrics, elapsed, modelError, writeMetric } from "./performance-metrics";
import { fetchTrace, type FetchTrace } from "./system-proxy";
import { ModelTransport, type BodyTrace } from "./model-transport";

type Ai = typeof import("@earendil-works/pi-ai");
type Stream = ReturnType<ModelRuntime["streamSimple"]>;
type Controls = Pick<SimpleStreamOptions, "signal" | "maxRetries" | "onResponse" | "websocketConnectTimeoutMs" | "fetch" | "transport">;
type Inputs = Controls & { reasoning?: unknown; sessionId?: string; maxTokens?: number; disableContinuation?: boolean };
type Start = (options: Controls & Pick<SimpleStreamOptions, "reasoning">, chat?: "normal" | "recovery") => Stream;
type ChatModel = Model<Api>;
type Preferences = Record<string, { requestPolicy?: RequestPolicy }>;
const managed = new WeakMap<ModelRuntime, Preferences>();
const managedRevision = new WeakMap<ModelRuntime, string>();
const recoveries = new WeakMap<ModelRuntime, RequestRecovery>();
export const usesRequestScheduler = (runtime: ModelRuntime) => managed.has(runtime);

// Undici exposes the connection stage separately from waiting for response headers.
// Scope the watchdog to model traffic, leaving the application's proxy routing intact.
type WireStage = "sending" | "sent" | "headers";
type AttemptObserver = { connecting(): void; connected(): void; wire(stage: WireStage, bytes?: number): void };
const connection = new AsyncLocalStorage<AttemptObserver>();
// A pooled socket may emit later events in a different async context. Associate
// them with the originating POST without keeping URLs, headers or request data.
const requests = new WeakMap<object, AttemptObserver>();
let watching = false;
function watchConnections() {
  if (watching) return;
  watching = true;
  channel("undici:client:beforeConnect").subscribe(() => connection.getStore()?.connecting());
  channel("undici:client:connected").subscribe(() => connection.getStore()?.connected());
  channel("undici:request:create").subscribe(message => {
    const { request } = message as { request?: { method?: string } };
    const observer = connection.getStore();
    if (observer && request?.method === "POST") requests.set(request, observer);
  });
  for (const [name, stage] of [
    ["undici:client:sendHeaders", "sending"], ["undici:request:bodySent", "sent"], ["undici:request:headers", "headers"],
  ] as const) {
    channel(name).subscribe(message => {
      const { request } = message as { request?: { contentLength?: number } };
      const observer = request && requests.get(request);
      if (stage === "sending") (observer ?? connection.getStore())?.connected();
      observer?.wire(stage, request?.contentLength);
      if (request && stage === "headers") requests.delete(request);
    });
  }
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

function isGatewayError(status: number): boolean {
  return status === 502 || status === 504;
}

function verdict(ai: Ai, msg: AssistantMessage, status: number, contextWindow: number): Outcome {
  const code = classifyApiError(msg.errorMessage).code;
  if (msg.stopReason !== "error" || ai.isContextOverflow(msg, contextWindow)
    || ["quota", "authentication", "forbidden", "model_missing", "request_too_large", "context_limit", "certificate"].includes(code ?? "")
    || (code === "connection" && !isGatewayError(status))
    || [400, 401, 402, 403, 404, 413, 422].includes(status)
    || /usage.limit|out of budget|available balance|freeusagelimiterror|gousagelimiterror|"code"\s*:\s*"?1308\b/i.test(msg.errorMessage ?? "")) return "neutral";
  if (status === 429 || code === "rate_limit") return "throttle";
  return status >= 500 || status === 408 || LINK_DOWN.test(msg.errorMessage ?? "") || ai.isRetryableAssistantError(msg)
    || ["connection", "network", "timeout", "service_unavailable"].includes(code ?? "") ? "transient" : "neutral";
}

function failureScope(message: string, status: number, modelId: string): FailureScope {
  const lower = message.toLowerCase();
  const model = modelId.toLowerCase();
  // Providers that explicitly name a model in a rate-limit response give us enough
  // information to avoid stalling sibling models on the same account.
  if (model && lower.includes(model) && /rate|limit|capacity|busy|overload/.test(lower)) return "model";
  if (/model.{0,50}(rate|limit|capacity)|(?:rate|limit|capacity).{0,50}model/.test(lower)) return "model";
  // Generic 429 responses are conservatively treated as account-wide. Other
  // transient failures stay model-scoped and the endpoint itself is isolated by queue key.
  return status === 429 || classifyApiError(message).code === "rate_limit" ? "account" : "model";
}

const LINK_DOWN = /\b(?:ENETDOWN|ENETUNREACH|ERR_INTERNET_DISCONNECTED)\b/i;

function recoveryReason(message: string, outcome: Outcome, stage?: TimeoutStage): RecoveryReason {
  if (outcome === "throttle") return "rateLimit";
  if (stage === "connect" || stage === "headers" || stage === "firstOutput") return stage;
  const code = classifyApiError(message).code;
  if (code === "timeout") return "timeout";
  if (code === "network" || code === "connection" || LINK_DOWN.test(message)) return "network";
  return "server";
}

const CONNECT_MS = 15_000;
const HEADERS_MS = 300_000;
const DEEP_MS = 480_000;
type Phase = "connect" | "headers" | "firstOutput" | "idle";
type TimeoutStage = Phase | "budget";

export function transportFailure(message = "") {
  if (/ECONNRESET|socket hang up/i.test(message)) return /before secure TLS|before.*TLS connection/i.test(message) ? "tlsReset" : "reset";
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) return "dns";
  if (/ECONNREFUSED/i.test(message)) return "refused";
  if (/CERT_|TLS|SSL/i.test(message)) return "tls";
  if (LINK_DOWN.test(message)) return "offline";
  return undefined;
}

/** A transport failure is only replayable before any output. A clean but empty
 * completion has its own, stricter recovery path in the foreground scheduler. */
async function attempt(transport: ModelTransport, model: ChatModel, start: Start, options: Inputs, signal: AbortSignal,
  deadline: number, emit: (event: AssistantMessageEvent) => void, onProgress: () => void,
  onSlow?: (stage: RecoveryReason, elapsedSeconds: number) => void, recoveringReply = false) {
  const abort = new AbortController();
  const combined = AbortSignal.any([signal, abort.signal]);
  const began = performance.now();
  let connectStarted: number | undefined;
  let connectMs: number | null = null, headersMs: number | null = null;
  let sendStartMs: number | null = null, bodySentMs: number | null = null, wireHeadersMs: number | null = null;
  let requestBytes: number | undefined;
  let firstTokenMs: number | null = null, lastOutputMs: number | null = null, maxIdleMs: number | null = null;
  let timeoutStage: TimeoutStage | undefined;
  const trace: FetchTrace = {};
  const body: BodyTrace = {};
  const timing = () => {
    const totalMs = elapsed(began);
    return {
      actionable, totalMs, connectMs: connectMs ?? (connectStarted === undefined ? null : totalMs - connectStarted),
      sendStartMs, bodySentMs, wireHeadersMs, headersMs, firstTokenMs, timeoutStage, route: trace.route,
      requestBytes: requestBytes ?? body.requestBytes, requestEncoding: body.encoding, uncompressedBytes: body.uncompressedBytes,
      maxIdleMs: lastOutputMs === null ? null : Math.max(maxIdleMs ?? 0, totalMs - lastOutputMs),
      generationMs: firstTokenMs === null ? null : totalMs - firstTokenMs,
    };
  };
  let settled = false, status = 0, delay = 0, responded = false, output = false, retryAllowed = true;
  let actionable = false;
  // Long prefills should remain visible without suggesting a second request was sent.
  let slow = false;
  const report = () => {
    if (!slow || output || settled || combined.aborted) return;
    const stage = responded || wireHeadersMs !== null ? "waitingOutput" : bodySentMs !== null ? "requestSent"
      : sendStartMs !== null ? "sendingRequest" : "waitingHeaders";
    onSlow?.(stage, Math.floor(elapsed(began) / 1000));
  };
  let slowTimer = onSlow && setTimeout(() => {
    slow = true;
    report();
    if (!output && !settled && !combined.aborted) slowTimer = setInterval(report, 10_000);
  }, 30_000);
  let partial: AssistantMessage | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const deep = ["high", "xhigh", "max"].includes(String(options.reasoning));
  // A late header must not consume the first-output allowance. A provider's
  // configured recovery deadline still caps retried attempts until output.
  const arm = (phase: Phase, ms: number) => {
    if (settled || combined.aborted) return;
    clearTimeout(timer);
    // A second thinking-only stream cannot keep its recovery window alive indefinitely.
    const budget = (recoveringReply ? actionable : output) ? Infinity : deadline - Date.now();
    timer = setTimeout(() => {
      timeoutStage = budget < ms ? "budget" : phase;
      abort.abort();
    }, Math.max(0, Math.min(ms, budget)));
  };
  const response = () => {
    if (responded) return;
    responded = true;
    if (wireHeadersMs === null) report();
    arm("firstOutput", deep ? DEEP_MS : 300_000);
  };
  const expired = () => failure(model, signal.aborted ? "Aborted" : "Request timeout", signal.aborted, partial);
  let notify!: () => void;
  const stopped = new Promise<AssistantMessage>(resolve => { notify = () => resolve(expired()); });
  combined.addEventListener("abort", notify, { once: true });
  const run = async () => {
    const stream = start({
      ...transport.options(model, options, body),
      maxRetries: 0, websocketConnectTimeoutMs: CONNECT_MS, signal: combined,
      onResponse: async (info, actual) => {
        if (settled || combined.aborted) return;
        headersMs ??= elapsed(began);
        status = info.status;
        // Pi's internal retry loop is disabled. Carry the provider's explicit
        // veto across to our scheduler, including plain-body fallback on 415.
        retryAllowed = new Headers(info.headers).get("x-should-retry")?.toLowerCase() !== "false";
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
      if (!actionable && (event.type.startsWith("toolcall_") || (event.type === "text_delta" && hasVisibleText(event.delta))
          || (event.type === "text_end" && hasVisibleText(event.content)))) {
        actionable = true;
        if (recoveringReply) onProgress();
      }
      if (!output && (event.type === "start" || event.type === "text_start" || event.type === "thinking_start"
        || ("delta" in event && !event.delta) || ("content" in event && !event.content))) {
        if (!("delta" in event)) initial.push(event);
        continue;
      }
      if (!output) {
        output = true;
        clearTimeout(slowTimer);
        firstTokenMs = elapsed(began);
        if (!recoveringReply) onProgress();
        for (const pending of initial) emit(pending);
        initial.length = 0;
      }
      if (!("delta" in event) || event.delta) {
        const now = elapsed(began);
        if (lastOutputMs !== null) maxIdleMs = Math.max(maxIdleMs ?? 0, now - lastOutputMs);
        lastOutputMs = now;
        arm("idle", event.type.startsWith("thinking") || deep ? DEEP_MS : 180_000);
      }
      emit(event);
    }
    return failure(model, "Stream ended unexpectedly", false, partial);
  };
  arm("headers", HEADERS_MS);
  try {
    const result = await Promise.race([stopped, connection.run({
      wire: (stage, bytes) => {
        if (settled || combined.aborted || output || responded) return;
        const now = elapsed(began);
        if (stage === "sending") {
          requestBytes = typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : undefined;
          sendStartMs = now;
          bodySentMs = wireHeadersMs = null;
        } else if (stage === "sent") bodySentMs = now;
        else wireHeadersMs = now;
        report();
      },
      connecting: () => {
        if (responded || settled || combined.aborted || connectStarted !== undefined) return;
        connectStarted = elapsed(began);
        arm("connect", CONNECT_MS);
      },
      connected: () => {
        if (responded || settled || combined.aborted || connectStarted === undefined || connectMs !== null) return;
        connectMs = elapsed(began) - connectStarted;
        arm("headers", HEADERS_MS);
      },
    }, () => fetchTrace.run(trace, run))]);
    return { result, output, status, delay, retryAllowed, ...timing() };
  } catch (error) {
    return { result: combined.aborted ? expired() : failure(model, error instanceof Error ? error.message : String(error), false, partial),
      output, status, delay, retryAllowed, ...timing() };
  } finally {
    settled = true;
    clearTimeout(slowTimer);
    clearTimeout(timer!);
    combined.removeEventListener("abort", notify);
  }
}

export class RequestRecovery {
  private queues = new Map<string, ProviderQueue>();
  private transport = new ModelTransport();
  constructor(private ai: Ai, private policyFor: (provider: string) => RequestPolicy,
    private isOffline = offline) { watchConnections(); }

  reset() { this.queues.clear(); this.transport.clear(); }

  stream(model: ChatModel, options: Inputs, start: Start, reduceImages?: (signal: AbortSignal) => Promise<boolean>): Stream {
    const stream = this.ai.createAssistantMessageEventStream();
    // Pi schedules one-token cache refreshes in the chat's async context.
    // Charge them to the same queue without retrying or changing the visible chat state.
    const warming = options.maxTokens === 1 && options.disableContinuation && options.maxRetries === 0;
    const scope = warming ? undefined : requestScope.getStore();
    const reply = scope?.chatReply && options.sessionId === scope.chatReply.sessionId &&
      !options.disableContinuation && !activeToolMetrics.getStore() ? scope.chatReply : undefined;
    // Auxiliary model work started by a tool belongs to its tool/review span.
    const metrics = activeToolMetrics.getStore() ? undefined : scope?.metrics;
    const requestId = metrics ? randomUUID() : undefined;
    const projection = metrics?.projection;
    const memoryLoadMs = metrics && !metrics.requestId ? metrics.memoryLoadMs : null;
    const contextBuildMs = metrics && !metrics.requestId ? Math.max(0, elapsed(metrics.started) - (memoryLoadMs ?? 0))
      : metrics?.contextTransformMs ?? null;
    if (metrics) {
      metrics.requestId = requestId;
      metrics.contextTransformMs = undefined;
      metrics.projection = undefined;
    }
    let queueMs = 0;
    let firstTokenMs: number | null = null;
    let generationMs: number | null = null;
    let retryCount = 0;
    const diagnosticTrace = traceFor(options.sessionId || metrics?.sessionId || "")?.trace;
    let responseStatus = 0;
    let lastGatewayStatus: number | undefined;
    const signal = AbortSignal.any([options.signal, scope?.signal].filter((s): s is AbortSignal => !!s));
    const run = async () => {
      const configured = this.policyFor(model.provider);
      const policy = scope?.retryLimit === undefined ? configured :
        { ...configured, retries: Math.min(configured.retries, scope.retryLimit) };
      // Provider IDs are stable account identifiers. Include protocol and endpoint
      // so replacing an endpoint starts with a clean health state.
      const queueKey = [model.provider, model.api, model.baseUrl].join("\u0000");
      const queue = this.queues.get(queueKey) ?? new ProviderQueue();
      this.queues.set(queueKey, queue);
      const modelKey = model.id;
      const remote = !/^https?:\/\/(localhost|127(?:\.\d+){3}|\[::1\])(:|\/|$)/i.test(model.baseUrl);
      const canReconnect = remote && scope?.reconnectOnDisconnect && scope.signal && !activeToolMetrics.getStore()
        && scope.retryLimit === undefined && policy.retries > 0;
      let reason: RecoveryReason | undefined;
      let networkRetries = 0, providerRetries = 0;
      let providerDeadline = Infinity;
      const budget = policy.recoverySeconds * 1000;
      // Several long generations may precede a child. Keep cancellation and provider retry deadlines independent.
      const queueDeadline = Date.now() + (scope?.subagent && !warming ? Math.max(budget, 15 * 60_000) : budget);
      let deadline = Infinity, retry = 0, visible = false, lastNotice = "", waitingSince = Date.now();
      let last: AssistantMessage | undefined;
      let imageRetryAttempt = -1;
      let recoveringReply = false;
      let startedAt: number | undefined;
      // The SDK appends a transcript row for every start. Keep both attempts in
      // one row and let the retry's cumulative snapshots replace the first draft.
      const emit = (event: AssistantMessageEvent) => {
        if (event.type === "start") {
          if (startedAt !== undefined) return;
          startedAt = event.partial.timestamp;
        }
        if (recoveringReply && startedAt !== undefined && "partial" in event) {
          stream.push({ ...event, partial: { ...event.partial, timestamp: startedAt } });
        } else stream.push(event);
      };
      let noticeTimer: ReturnType<typeof setTimeout> | undefined;
      const update = (event: RecoveryUpdate) => {
        try { scope?.update?.(event); } catch (error) { console.warn("[request] status update failed", error); }
      };
      const progress = () => networkRetries
        ? { attempt: networkRetries, maxAttempts: 0 }
        : { attempt: providerRetries, maxAttempts: policy.retries };
      const finish = (success: boolean) => {
        clearTimeout(noticeTimer);
        if (visible) update({ ...progress(), delayMs: 0, finished: true, success });
        visible = false;
      };
      const waiting = (ms: number, admission: "queue" | "cooldown" = "queue") => {
        if (retry === imageRetryAttempt || Date.now() - waitingSince < 2000) return;
        if (admission === "queue" && !reason) reason = "queue";
        if (admission === "cooldown" && !reason) reason = "rateLimit";
        const id = reason + "/" + retry + "/" + Math.ceil(ms / 1000);
        if (lastNotice === id) return;
        visible = true;
        lastNotice = id;
        update({ ...progress(), delayMs: ms, ...(reason && { reason }) });
      };
      // Cache warming is strictly lower priority than memory/background jobs and foreground chats.
      const priority = warming ? 4 : scope?.priority ?? (options.sessionId ? 1 : 2);
      if (scope && priority === 0) scope.priority = 1;
      try {
        for (;;) {
          if (retry && Date.now() >= deadline) return last!;
          const queuedAt = metrics ? performance.now() : 0;
          const admission = queue.enter(policy, priority, retry ? deadline : queueDeadline, signal, waiting, modelKey);
          const release = await (metrics ? admission.finally(() => { queueMs += elapsed(queuedAt); }) : admission);
          if (scope?.subagent && visible && reason === "queue") finish(true);
          else if (visible || retry) waiting(0);
          let wait = 0;
          try {
            signal.throwIfAborted();
            if (retry && Date.now() >= deadline) return last!;
            if (retry) {
              scope?.onRetry?.();
              if (!visible && retry !== imageRetryAttempt) noticeTimer = setTimeout(() => waiting(0), Math.max(0, waitingSince + 2000 - Date.now()));
            }
            record(retry ? "request.retry" : "request.start", diagnosticTrace, retry);
            scope?.beforeDispatch?.();
            signal.throwIfAborted();
            retryCount = retry;
            const effort = recoveringReply ? recoveryEffort(options.reasoning, this.ai.getSupportedThinkingLevels(model)) : undefined;
            const dispatch: Start = reply ? next => start(effort ? { ...next, reasoning: effort } : next,
              recoveringReply ? "recovery" : "normal") : start;
            const physical = await attempt(this.transport, model, dispatch, options, signal, deadline, emit,
              () => finish(true), scope?.update ? (stage, elapsedSeconds) => {
                visible = true;
                update({ ...progress(), delayMs: 0, reason: stage, elapsedSeconds });
              } : undefined, recoveringReply);
            const { output, status, delay, timeoutStage } = physical;
            const result = recoveringReply && startedAt !== undefined
              ? { ...physical.result, timestamp: startedAt } : physical.result;
            record("request.response", diagnosticTrace, status);
            if (physical.connectMs != null) record("request.connectMs", diagnosticTrace, Math.round(physical.connectMs));
            if (physical.headersMs != null) record("request.headersMs", diagnosticTrace, Math.round(physical.headersMs));
            if (queueMs) record("request.queueMs", diagnosticTrace, Math.round(queueMs));
            if (result.usage?.input) record("request.inputTokens", diagnosticTrace, result.usage.input);
            if (physical.firstTokenMs != null) record("request.firstTokenMs", diagnosticTrace, Math.round(physical.firstTokenMs));
            if (result.usage?.output) record("request.outputTokens", diagnosticTrace, result.usage.output);
            const empty = reply && isEmptyReply(result);
            if (metrics) {
              responseStatus = status;
              firstTokenMs = physical.firstTokenMs;
              generationMs = physical.generationMs;
              if (isGatewayError(status)) lastGatewayStatus = status;
              const interrupted = result.stopReason === "error" && output;
              writeMetric("model_attempt_metrics", {
                sessionId: metrics.sessionId, turnId: metrics.turnId, requestId, attempt: retry + 1,
                outputTokens: result.usage?.output, reasoningTokens: result.usage?.reasoning,
                httpStatus: status || null, connectMs: physical.connectMs, headersMs: physical.headersMs,
                sendStartMs: physical.sendStartMs, bodySentMs: physical.bodySentMs, wireHeadersMs: physical.wireHeadersMs,
                requestBytes: physical.requestBytes, uncompressedBytes: physical.uncompressedBytes, requestEncoding: physical.requestEncoding,
                firstTokenMs, maxIdleMs: physical.maxIdleMs, totalMs: physical.totalMs, timeoutStage,
                route: physical.route, localEndpoint: !remote, interrupted,
                // Error bodies from a gateway can contain its own DNS/socket errors.
                transportFailure: result.stopReason === "error" && !status && !output ? transportFailure(result.errorMessage) : undefined,
                errorCode: empty ? "MODEL_EMPTY_REPLY" : result.stopReason === "error" || result.stopReason === "aborted"
                  ? modelError(result.errorMessage, result.stopReason === "aborted", status) : undefined,
              });
              if (projection && metrics.reportRequest && metrics.requestId === requestId) {
                const { sendStartMs, bodySentMs, wireHeadersMs, requestBytes } = physical;
                try {
                  metrics.reportRequest({
                    ...projection, requestBytes, requestEncoding: physical.requestEncoding, route: physical.route,
                    localEndpoint: !remote, httpStatus: status || undefined, lastGatewayStatus,
                    interrupted, firstOutputMs: firstTokenMs ?? undefined,
                    uploadMs: bodySentMs !== null && sendStartMs !== null && bodySentMs >= sendStartMs
                      ? bodySentMs - sendStartMs : undefined,
                    waitForHeadersMs: wireHeadersMs !== null && bodySentMs !== null && wireHeadersMs >= bodySentMs
                      ? wireHeadersMs - bodySentMs : undefined,
                  });
                } catch { /* An unavailable stats view cannot change the request outcome. */ }
              }
            }
            if (reply && empty) {
              if (signal.aborted) return failure(model, "Aborted", true, result);
              last = failure(model, EMPTY_REPLY_MESSAGE, false, result);
              if (reply.retried || physical.actionable || !physical.retryAllowed || scope?.singleAttempt ||
                  providerRetries >= policy.retries || status >= 400) return last;
              deadline = Math.min(providerDeadline, Date.now() + budget);
              if (Date.now() + delay >= deadline) return last;
              reply.retried = true;
              recoveringReply = true;
              reason = "emptyReply";
              waitingSince = Date.now();
              visible = true;
              providerRetries++;
              retry++;
              queue.record(policy, "neutral", delay, modelKey, "model");
              update({ ...progress(), reason, delayMs: delay });
              continue;
            }
            if (recoveringReply && timeoutStage === "budget" && !physical.actionable && !signal.aborted) {
              return failure(model, EMPTY_REPLY_MESSAGE, false, result);
            }
            if (result.stopReason !== "error" && result.stopReason !== "aborted") {
              if (!warming) queue.record(policy, "ok", 0, modelKey, "model");
              finish(true);
              return result;
            }
            last = result;
            const rejectedEncoding = status === 415 && !!physical.requestEncoding && result.stopReason === "error";
            const outcome = verdict(this.ai, result, status, model.contextWindow);
            const message = result.errorMessage ?? "";
            const disconnected = canReconnect && outcome === "transient" && !output
              && (!status || (status >= 200 && status < 300)) && (LINK_DOWN.test(message) || this.isOffline());
            // A dropped socket may already have received 200 headers but no usable output.
            // A local outage tells us nothing about the provider's capacity.
            if (!warming && !disconnected && !rejectedEncoding) {
              queue.record(policy, outcome, outcome === "neutral" ? 0 : delay, modelKey,
                failureScope(message, status, model.id));
            }
            const partial = result.content.some(block => block.type === "text" ? block.text : block.type === "thinking" ? block.thinking : true);
            const oversized = status === 413 || (!status && classifyApiError(message).code === "request_too_large");
            if (oversized && reduceImages && imageRetryAttempt < 0 && !warming && !recoveringReply && !scope?.singleAttempt
                && physical.retryAllowed && !output && !partial && !physical.actionable && !signal.aborted
                && providerRetries < policy.retries && Date.now() < deadline) {
              if (!providerRetries) providerDeadline = Date.now() + budget;
              if (!await reduceImages(signal).catch(() => false) || Date.now() >= providerDeadline) return result;
              signal.throwIfAborted();
              imageRetryAttempt = retry + 1;
              deadline = providerDeadline;
              providerRetries++;
              retry++;
              waitingSince = Date.now();
              continue;
            }
            if (warming || recoveringReply || scope?.singleAttempt || !physical.retryAllowed || output || partial || (outcome === "neutral" && !rejectedEncoding) || signal.aborted
              || (!disconnected && providerRetries >= policy.retries)) return result;
            if (!retry) {
              if (visible) finish(false);
              waitingSince = Date.now();
            }
            reason = isGatewayError(status) && outcome === "transient" ? "server" : recoveryReason(message, outcome, timeoutStage);
            // Keep genuine outages separate from a slow endpoint, invalid DNS,
            // proxy errors and server resets. Those still honor provider limits.
            if (disconnected) {
              reason = "offline";
              deadline = Infinity;
              wait = Math.min(60_000, 5000 * 2 ** Math.min(networkRetries, 4));
              networkRetries++;
            } else {
              networkRetries = 0;
              if (!providerRetries) providerDeadline = Date.now() + budget;
              deadline = providerDeadline;
              wait = delay || (rejectedEncoding ? 0 : Math.min(15_000, 1000 * 2 ** providerRetries));
              providerRetries++;
            }
            wait = Math.max(wait, queue.retryDelay(policy, modelKey));
            if (Date.now() + wait >= deadline) return result;
            retry++;
          } finally {
            clearTimeout(noticeTimer);
            release();
          }
          const wake = Date.now() + wait;
          let wasOffline = false;
          while (Date.now() < deadline) {
            const down = remote && this.isOffline();
            // Probe periodically even if Electron's connectivity hint is stale.
            // ProviderQueue still enforces Retry-After when the link comes back.
            if ((!down && wasOffline) || (Date.now() >= wake && (!down || networkRetries > 0))) break;
            wasOffline ||= down;
            waiting(Math.max(0, wake - Date.now()));
            await pause(Math.min(250, deadline - Date.now(), down ? 250 : wake - Date.now()), signal);
          }
        }
      } catch (error) {
        if (signal.aborted || error instanceof ForegroundRpmReserved) return failure(model, "Aborted", true);
        if (error instanceof Error && error.message.startsWith("本地排队")) return failure(model, error.message);
        return last ?? failure(model, error instanceof Error ? error.message : String(error));
      } finally { finish(false); }
    };
    void run().catch(error => failure(model, String(error))).then(message => {
      if (message.stopReason === "error") record("request.failed", diagnosticTrace);
      if (metrics) try {
        for (const block of message.content) {
          if (block.type === "toolCall") metrics.toolRequests.set(block.id, requestId);
        }
        const failed = ["pending", "error", "aborted"].includes(message.stopReason);
        const { input = 0, cacheRead = 0, cacheWrite = 0, output = 0 } = message.usage ?? {};
        writeMetric("model_request_metrics", { sessionId: metrics.sessionId, turnId: metrics.turnId, requestId, ...projection,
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
export async function installRequestRecovery(runtime: ModelRuntime, preferences: Preferences, revision?: string) {
  if (managed.has(runtime)) {
    if (revision && managedRevision.get(runtime) && managedRevision.get(runtime) !== revision) recoveries.get(runtime)?.reset();
    managed.set(runtime, preferences);
    if (revision) managedRevision.set(runtime, revision);
    return;
  }
  const recovery = new RequestRecovery(await import("@earendil-works/pi-ai"), id => requestPolicy(managed.get(runtime)?.[id]?.requestPolicy));
  const simple = runtime.streamSimple.bind(runtime);
  const raw = runtime.stream.bind(runtime);
  function imageRecovery(context: import("@earendil-works/pi-ai").Context) {
    return {
      get current() { return context; },
      async reduce(signal: AbortSignal) {
        const next = await shrinkRequestImages(context, signal);
        if (next === context) return false;
        context = next;
        return true;
      },
    };
  }
  runtime.streamSimple = (model, context, options) => {
    if (model.api === "pi-virtual") return simple(model, context, options);
    const images = imageRecovery(context);
    return recovery.stream(model, options ?? {}, (next, chat) =>
      simple(model, chat ? chatReplyContext(images.current, chat === "recovery") : images.current, { ...options, ...next }), images.reduce);
  };
  runtime.stream = (model, context, options) => {
    const images = imageRecovery(context);
    return recovery.stream(model, options ?? {}, next =>
      raw(model, images.current, { ...options, ...next } as typeof options), images.reduce);
  };
  managed.set(runtime, preferences);
  if (revision) managedRevision.set(runtime, revision);
  recoveries.set(runtime, recovery);
}
