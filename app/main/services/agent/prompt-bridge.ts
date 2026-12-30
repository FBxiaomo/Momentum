import { continuation, type ContinuationPayload } from "../../../shared/continuation";
import { record, traceFor } from "../diagnostic-log";
import { cancelBackgroundPrediction } from "../composer-prediction";
import { requestScope } from "../request-scheduler";
import { createTurnMetrics, modelError, writeMetric } from "../performance-metrics";
import { randomUUID } from "node:crypto";
import { broadcast, broadcastDesktop, broadcastEvent } from "../ipc-broadcast";
import { createMessageEntryTracker, createSessionEventStream, observeToolMetrics, type PiChatEvent } from "../event-bridge";
import type { AgentSession, AgentSessionEvent } from "../pi-sdk";
import type { MemoryService, MemorySessionContext } from "../memory/service";
import { classifyApiError, describeRequestFailure, normalizeApiError } from "../../../shared/api-errors";
import type { LastModelRequest } from "../../../shared/context-composition";
import { contextImageEntries } from "../../../shared/image-context";
import type { SystemMessagePayload } from "../../../shared/prompts";
import { autoNameSession, hasCustomTitle, renameSession } from "../session-service";
import type { TitleBackend } from "../session-title";
import type { ActiveChat } from "./session-types";
import type { SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import { beginTurnFileChanges } from "../turn-file-changes";
import { resetReviewStreak } from "../permission/auto-review";

export interface AgentPromptBridgeHost {
  getSessionBackend(id: string): Promise<TitleBackend>;
  activePromptSessions: Set<string>;
  memory: MemoryService;
  memoryContext(id: string, projectPath?: string): MemorySessionContext;
  bufferEvent(key: string, event: PiChatEvent, eventSequence: number): void;
  isShuttingDown(): boolean;
  consumeDeferredModelRefresh(): boolean;
  refreshActiveSessionsModel(): Promise<void>;
  broadcastPostCompactionUsage(chat: ActiveChat, estimatedAfter?: number): void;
  assertAcceptingWork(directory?:string): void;
  onPromptSettled(chat: ActiveChat, completed: boolean): void;
  onPersistedMessage(chat: ActiveChat, entry: SessionMessageEntry): boolean;
  isTrackedProject(projectPath: string): boolean;
}

export class PromptBridgeController {
  private readonly activeStreams = new WeakMap<AgentSession, () => void>();

  constructor(private host: AgentPromptBridgeHost) {}

  flushBeforeExternalEvent(session: AgentSession): void {
    this.activeStreams.get(session)?.();
  }

  /** 处理 prompt → 广播流事件到前端，含压缩追踪。 */
  async promptAndBridge(
    session: AgentSession,
    sessionId: string,
    chatId: string,
    text: string,
    chat?: ActiveChat,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    systemPayload?: SystemMessagePayload | ContinuationPayload,
    onAccepted?: () => void,
    workerSignal?: AbortSignal,
  ): Promise<boolean> {
    let pendingResult: PiChatEvent | null = null;
    let handled = false;
    const promptAbortSignal = chat?.abortController.signal ?? workerSignal;
    const metrics = createTurnMetrics(sessionId);
    let latest: { id?: string; snapshot: LastModelRequest } | undefined;
    metrics.reportRequest = snapshot => {
      latest = { id: metrics.requestId, snapshot };
      if (chat?.session === session) chat.lastModelRequest = snapshot;
    };
    if (chat) {
      chat.prediction = undefined;
      cancelBackgroundPrediction(sessionId);
    }
    this.host.activePromptSessions.add(sessionId);
    // 新一轮开始：只清「连续审查拒绝」计数，跨轮窗口统计保留（与 Codex 的口径一致）。
    resetReviewStreak(sessionId);
    this.host.memory.frontActivity();

    let lastCtxReport = 0;
    const reportCtxThrottled = () => {
      const now = Date.now();
      if (now - lastCtxReport < 5000) return;
      lastCtxReport = now;
      const usage = session.getContextUsage();
      if (usage) {
        broadcast("agent:context-usage", {
          sessionId, chatId, percentage: usage.percent ?? null,
          totalTokens: usage.tokens ?? 0, maxTokens: usage.contextWindow,
        });
      }
    };

    const isContinuation = systemPayload?.customType === continuation.customType;
    let continuationOfTurnId = isContinuation ? systemPayload.details.continuationOfTurnId : undefined;
    let continuationModelChange = isContinuation ? systemPayload.details.modelChange : undefined;
    const withTurn = (snapshot: PiChatEvent): PiChatEvent => ({
      ...snapshot, sessionId, chatId,
      ...(continuationOfTurnId || continuationModelChange ? { details: {
        ...snapshot.details, continuationOfTurnId,
        ...(continuationModelChange ? { continuationModelChange } : {}),
      } } : {}),
    });
    const sendSnapshot = (snapshot: PiChatEvent) => {
      const ev = withTurn(snapshot);
      if (ev.type === "error" && ev.operation !== "compaction" && ev.message && latest?.id && latest.id === metrics.requestId) {
        ev.message = describeRequestFailure(ev.message, latest.snapshot);
      }
      if (ev.type === "error" && classifyApiError(ev.message ?? "").kind === "request_too_large") {
        const retained = contextImageEntries(session.sessionManager.buildSessionProjection().entries);
        console.warn("[agent] 413 image payload:", {
          sessionId, provider: session.model?.provider, model: session.model?.id,
          retainedImages: retained.reduce((sum, entry) => sum + entry.imageCount, 0),
          retainedImageBase64Bytes: retained.reduce((sum, entry) => sum + entry.encodedBytes, 0),
          modelMaxRequestBytes: session.model?.inputLimits?.maxRequestBytes ?? null,
        });
      }
      const sent = broadcastEvent("agent:stream", ev, {
        ...ev, metricIds: { sessionId: metrics.sessionId, turnId: metrics.turnId, requestId: metrics.requestId },
      });
      this.host.bufferEvent(sessionId, ev, sent.sequence);
      try { reportCtxThrottled(); } catch (error) { console.warn("[agent] context snapshot unavailable", error); }
    };
    const { emit: emitEvent, observe, flush: flushStream, close: closeStream } = createSessionEventStream({
      getSession: () => session,
      setPendingResult: (event) => { pendingResult = event; },
      onEvent: sendSnapshot,
      onError: (error) => console.error("[agent] stream flush error:", error),
    }, promptAbortSignal);
    const projectPath = chat?.projectPath;
    const nameFirstMessage = () => {
      if (!chat?.firstUserMessage || systemPayload || promptAbortSignal?.aborted || this.host.isShuttingDown()) return;
      const firstMessage = chat.firstUserMessage;
      chat.firstUserMessage = "";
      void requestScope.exit(() => autoNameSession(sessionId, chat.projectPath, () => this.host.getSessionBackend(sessionId),
        { firstMessage, signal: chat.abortController.signal }));
    };
    const startFileChanges = () => {
      if (!projectPath) return;
      try {
        if (this.host.isTrackedProject(projectPath)) {
          return beginTurnFileChanges(session.sessionManager, chat?.executionPath ?? projectPath, () => {
            broadcastDesktop("turn-file-changes:changed", { projectPath, sessionId });
          });
        }
      } catch (error) {
        console.warn("[turn-file-changes] 无法开始记录本轮变更", error);
      }
    };
    let changeRun = startFileChanges();
    let changeAnchor: string | undefined;
    const changeWrites: Promise<void>[] = [];
    const finishFileChanges = () => {
      if (!changeRun) return;
      changeWrites.push(changeRun.finish(changeAnchor).catch(error => {
        console.warn("[turn-file-changes] 无法保存本轮变更", error);
      }));
      changeRun = undefined;
      changeAnchor = undefined;
    };
    const entryTracker = createMessageEntryTracker({
      getSession: () => session,
      emit: emitEvent,
      onPersistedMessage: chat ? entry => {
        flushStream();
        if (entry.message.role === "user") {
          // Pi can consume a real steering message within this same prompt.
          // The resumed reply ends at that boundary, after flushing its deltas.
          continuationOfTurnId = undefined;
          continuationModelChange = undefined;
          nameFirstMessage();
        }
        if (entry.message.role === "user" && changeAnchor) {
          // 提前发送的消息可能在同一个 SDK 运行中进入会话，文件记录仍按实际对话回合归属。
          finishFileChanges();
          changeRun = startFileChanges();
        } else if (changeRun && entry.message.role === "assistant" && entry.message.content.some(block =>
          block.type === "toolCall" || (block.type === "text" && block.text) || (block.type === "thinking" && block.thinking))) {
          changeAnchor = entry.id;
        }
        return this.host.onPersistedMessage(chat, entry);
      } : undefined,
    });

    let streamClosed = false;
    const onSessionEvent = (event: AgentSessionEvent) => {
      if (streamClosed) return;
      try {
        entryTracker.observe(event);
        observeToolMetrics(event, metrics);
        observe(event);

        if (chat && !chat.firstUsageLogged && event.type === "message_end"
          && event.message.role === "assistant" && event.message.usage) {
          chat.firstUsageLogged = true;
          try {
            const usage = event.message.usage;
            const active = new Set(session.getActiveToolNames());
            const definitions = session.getAllTools().filter((tool) => active.has(tool.name));
            const prompt = session.systemPrompt;
            const sectionChars = (name: string): number => {
              const open = `<${name}>`;
              const close = `</${name}>`;
              const start = prompt.indexOf(open);
              const end = start < 0 ? -1 : prompt.indexOf(close, start + open.length);
              return end < 0 ? 0 : end + close.length - start;
            };
            console.info("[agent] 首次请求输入体量", {
              sessionId, model: session.model?.id,
              inputTokens: (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0),
              cacheReadTokens: usage.cacheRead ?? 0,
              activeToolCount: definitions.length,
              mcpToolCount: definitions.filter((tool) => tool.name.startsWith("mcp__")).length,
              toolDefinitionChars: definitions.reduce((sum, tool) => sum + JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }).length, 0),
              systemPromptChars: prompt.length,
              projectContextChars: sectionChars("project_context"),
              skillCatalogChars: sectionChars("skills"),
            });
          } catch (e) {
            console.warn("[agent] 首次请求输入体量统计失败:", (e as Error).message);
          }
        }

        if (chat && event.type === "compaction_end") {
          if (event.result && !event.aborted && !event.willRetry) {
            chat.compactCount++;
            console.log(`[agent] compact #${chat.compactCount}: chatId=${chatId}`);
          }
          this.host.broadcastPostCompactionUsage(chat, event.result?.estimatedTokensAfter);
        }
      } catch (e) {
        console.error("[agent] bridge error:", e);
      }
    };

    let unsub: (() => void) | undefined;
    try {
      unsub = session.subscribe(onSessionEvent);
      this.activeStreams.set(session, flushStream);
      const scope = {
        metrics,
        priority: systemPayload ? 1 : 0,
        reconnectOnDisconnect: !!chat && (!systemPayload || isContinuation),
        chatReply: chat && (!systemPayload || isContinuation)
          ? { sessionId: session.sessionId, retried: false } : undefined,
        signal: promptAbortSignal,
        update: (state: import("../request-scheduler").RecoveryUpdate) => emitEvent({
          type: "retry_state", sessionId, retryPhase: state.finished ? "end" : "start",
          retryReason: state.reason, retryElapsedSeconds: state.elapsedSeconds,
          retryAttempt: state.attempt, retryMaxAttempts: state.maxAttempts, retryDelayMs: state.delayMs, retrySuccess: state.success,
        }),
      };
      const send = requestScope.run(scope, () => systemPayload
        ? session.sendCustomMessage({ ...systemPayload, details: { ...systemPayload.details, startsExecution: !isContinuation } }, { triggerTurn: true })
        : session.prompt(text, {
          ...(images ? { images } : {}),
          preflightResult: (accepted) => {
            if (accepted && (this.host.isShuttingDown() || promptAbortSignal?.aborted)) {
              queueMicrotask(() => { void session.abort().catch((e) => console.warn("[agent] 预处理后补打断失败:", e)); });
            } else if (accepted === "started" || accepted === "handled") {
              handled = accepted === "handled";
              onAccepted?.();
            }
          },
        }));
      await send;
      flushStream();
      if (chat) {
        const file = session.sessionManager.getSessionFile();
        if (file) void this.host.memory.capture(this.host.memoryContext(sessionId), file).catch(error => console.warn("[memory] 结论排队未完成:", (error as Error).message));
      }

      const pr = pendingResult as PiChatEvent | null;
      if (pr) {
        const completed = withTurn(pr);
        // 预测只随桌面实时帧发出，手机事件与历史重放不需要预测标识。
        let desktop = completed;
        if (chat && !systemPayload && pr.outcome === "completed" && !promptAbortSignal?.aborted && session.model) {
          const leaf = session.sessionManager.getLeafId?.();
          const id = metrics.turnId;
          if (leaf && id) {
            record("prediction.eligible", traceFor(sessionId)?.trace);
            // 后台窗口恢复会话、加载草稿可能较慢。领取期限不影响实际模型请求的超时。
            chat.prediction = { id, expires: Date.now() + 30_000, leaf, model: session.model.id, provider: session.model.provider };
            desktop = { ...completed, details: { ...completed.details, predictionId: id } };
          }
        }
        const sent = broadcastEvent("agent:stream", completed, desktop);
        this.host.bufferEvent(sessionId, completed, sent.sequence);
        broadcast("agent:exit", { runId: chatId, sessionId, code: 0 });

        setTimeout(() => {
          const usage = session.getContextUsage();
          if (usage) {
            broadcast("agent:context-usage", {
              sessionId, chatId,
              percentage: usage.percent ?? null,
              totalTokens: usage.tokens ?? 0,
              maxTokens: usage.contextWindow,
            });
          }
        }, 500);

        // Some providers settle without an observable user message_end.
        if (!systemPayload && pr.outcome === "completed") nameFirstMessage();
        if (systemPayload?.customType === "system_message" && chat?.firstUserMessage) {
          const firstMsg = chat.firstUserMessage;
          chat.firstUserMessage = "";
          void hasCustomTitle(sessionId, chat.projectPath).then(isNamed => {
            if (isNamed) return;
            return renameSession(sessionId, firstMsg, chat.projectPath);
          }).catch(e => { console.warn(`[agent] 自动命名未落盘：session=${sessionId}`, e); });
        }
      } else {
        broadcast("agent:exit", { runId: chatId, sessionId, code: 0 });
      }
      return (handled || pr?.outcome === "completed") && !promptAbortSignal?.aborted;
    } catch (err: unknown) {
      const code = modelError(err, promptAbortSignal?.aborted);
      if (!metrics.requestId) writeMetric("model_request_metrics", { sessionId: metrics.sessionId,
        turnId: metrics.turnId, requestId: randomUUID(), errorCode: code, memoryLoadMs: metrics.memoryLoadMs });
      const msg = normalizeApiError(err);
      const raw = err instanceof Error ? err.message : String(err);
      console.error("[agent] prompt error:", code);
      if (classifyApiError(raw).kind === "request_too_large") {
        const retained = contextImageEntries(session.sessionManager.buildSessionProjection().entries);
        console.warn("[agent] 413 image payload:", {
          sessionId, provider: session.model?.provider, model: session.model?.id,
          retainedImages: retained.reduce((sum, entry) => sum + entry.imageCount, 0),
          retainedImageBase64Bytes: retained.reduce((sum, entry) => sum + entry.encodedBytes, 0),
          modelMaxRequestBytes: session.model?.inputLimits?.maxRequestBytes ?? null,
        });
      }
      const compactionBlocked = raw.toLowerCase().includes("compaction");
      emitEvent({
        type: "error", sessionId, chatId,
        message: compactionBlocked ? "正在整理上下文，请稍候再试" : msg,
        canRetry: compactionBlocked,
      });
      emitEvent({ type: "turn_end", sessionId, chatId,
        outcome: promptAbortSignal?.aborted || classifyApiError(raw).code === "stopped" ? "cancelled" : "failed" });
      broadcast("agent:exit", { runId: chatId, sessionId, code: -1 });
      setTimeout(() => {
        const usage = session.getContextUsage();
        if (usage) {
          broadcast("agent:context-usage", {
            sessionId, chatId,
            percentage: usage.percent ?? null,
            totalTokens: usage.tokens ?? 0,
            maxTokens: usage.contextWindow,
          });
        }
      }, 500);
      return false;
    } finally {
      streamClosed = true;
      try {
        unsub?.();
        flushStream();
        entryTracker.flush();
      } finally {
        if (this.activeStreams.get(session) === flushStream) this.activeStreams.delete(session);
        closeStream();
      }
      finishFileChanges();
      if (changeWrites.length > 0) await Promise.all(changeWrites);
      if (chat) chat.waitingForUser = false;
      this.host.activePromptSessions.delete(sessionId);
      this.host.memory.frontIdle();
      if (this.host.consumeDeferredModelRefresh()) {
        void this.host.refreshActiveSessionsModel().catch((e) => console.warn("[agent] 回合结束补刷新失败:", (e as Error).message));
      }
    }
  }

  /** fire-and-forget 启动回合的统一收口。 */
  launchPrompt(
    session: AgentSession,
    sessionId: string,
    chatId: string,
    text: string,
    chat?: ActiveChat,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    systemPayload?: SystemMessagePayload | ContinuationPayload,
    onAccepted?: () => void,
  ): void {
    this.host.assertAcceptingWork(chat?.projectPath);
    if(chat?.executionPath)this.host.assertAcceptingWork(chat.executionPath);
    if (chat) {
      chat.leafBeforePrompt = session.sessionManager?.getLeafId?.() ?? null;
      chat.abortController = new AbortController();
    }
    const execution = this.promptAndBridge(session, sessionId, chatId, text, chat, images, systemPayload, onAccepted).catch((err: unknown) => {
      const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      console.error(`[agent] 回合启动失败(未预期) chatId=${chatId} sessionId=${sessionId}:`, raw);
      this.host.activePromptSessions.delete(sessionId);
      this.host.memory.frontIdle();
      const failureEvents: PiChatEvent[] = [
        { type: "error", sessionId, chatId, message: "请求未能成功启动，请重试", canRetry: true },
        { type: "turn_end", sessionId, chatId, outcome: chat?.abortController.signal.aborted ? "cancelled" : "failed" },
      ];
      for (const event of failureEvents) {
        const sent = broadcastEvent("agent:stream", event);
        this.host.bufferEvent(sessionId, event, sent.sequence);
      }
      broadcast("agent:exit", { runId: chatId, sessionId, code: -1 });
      return false;
    });
    const promptDone = execution.then(completed => {
      if (!chat || chat.promptDone !== promptDone) return;
      chat.promptDone = undefined;
      this.host.onPromptSettled(chat, completed && !chat.abortController.signal.aborted);
    });
    if (chat) chat.promptDone = promptDone;
  }
}
