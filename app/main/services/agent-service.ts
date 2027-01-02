import { bindWorkspace, readWorkspaceBinding, resolveSessionWorkspacePath } from "./project-workspace-bindings";
import { existingWorkspacePath } from "./history-workspaces";
import { ensureGitBinary } from "./windows-toolchain";
import { continuation, type ContinuationModel, type ContinuationPayload } from "../../shared/continuation";
import os from "node:os";
import { StreamReplay } from "./stream-pipeline";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { BrowserWindow } from "electron";
import type { UserMessage } from "@earendil-works/pi-ai";
import type { SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import {
  systemMessage,
  SYSTEM_MESSAGE_LABELS,
  type SystemMessageKind,
  type SystemMessagePayload,
} from "../../shared/prompts";
import type { ContextImageEntry } from "../../shared/image-context";
import type { ChatQueueAction, ChatQueueDraft, ChatQueueSubmission } from "../../shared/chat-message-queue";
import { resolveHome, emHome } from "../utils/paths";
import { waitForUserEnv } from "../utils/user-path";
import { broadcast, broadcastDesktop, broadcastEvent } from "./ipc-broadcast";
import { ChatMessageQueue, type QueuedChatMessage } from "./chat-message-queue";
import { Store } from "./store";
import { creationSessionReady, finishCreationOwnership, releaseCreationOwnership } from "./project-service";
import { resolvePerformanceProfile } from "../../shared/performance-profile";
import { waitForAbortSettlement, settleSessionIdle } from "./abort-settlement";
import { getNativeConfig } from "./native-config";
import { createPiSession, resumePiSession, findPiSessionFile, disposePiSession, steerWithReceipt } from "./pi-session";
import { createWithPermissionGate, withSessionCreationLock } from "./session-permission-gate";
import { waitForSessionPermissionTransition } from "./session-permission-transition";
import { syncPermissionTools, toolAvailable } from "./permission/tool-availability";
import { desktopAudience, isSessionInUse, isSessionOpenElsewhere } from "./session-visibility";
import { discoverSessionsOnSend } from "./memory/tool-sessions";
import { MemoryService, type MemorySessionContext } from "./memory/service";
import { estimateMemoryTokens } from "./memory/context";
import {
  registerSessionIdMapping, releaseSessionMapping,
  abortDelegations,
  abortTask,
  getRunningSummary,
  getRunningDelegations,
  getOwnedSessionIds,
  resolveParentSessionId,
  hasRunningProjectDelegations,
} from "./task/registry";
import { checkpointDir, loadCheckpoint } from "./task/checkpoint";
import { getPiSessionDir } from "./pi-session-dir";
import type { AgentProgress, TaskStatus } from "./task/types";
import { formatShellResult, formatHumanAction } from "./background-shell/tool";
import type { HumanAction } from "./background-shell/human-action";
import { backgroundShellRegistry, type BackgroundShell } from "./background-shell/registry";
import { closeMcpContexts } from "./mcp-runtime";
import { stopOwnedWindowsCommands } from "./sandbox/windows-command";
import { revokeWindowsExecutionOwners } from "./sandbox/windows-execution-manager";
import { getWindowsSessionPrewarm, hasWindowsSessionPrewarm, stopWindowsSessionPrewarm } from "./sandbox/windows-session-prewarm";
import { bridgeSessionEvents, type PiChatEvent } from "./event-bridge";
import type { AgentSession, AgentSessionEvent } from "./pi-sdk";
import { readCache, writeCache, deleteCache } from "./session-cache";
import { isPermissionModeTightening, normalizePermissionMode } from "./permission/execution-context";
import { sessionAgentTypes, saveSessionTypes, type ActiveChat, type ActiveRun } from "./agent/session-types";
import { clearPendingAsks, getPendingAskSnapshots, respondAsk } from "./agent/pending-ask";
import { AgentToolFactory, buildSystemPrompt } from "./agent/tools";
import { MlinSettingsCoordinator, sameSelection, type SettingsHost, type Selection } from "./mlin-coordination/settings";
import { ModelController } from "./agent/model-control";
import { ContextEditingController, type ImageMutationResult } from "./agent/context-editing";
import { UsageStats } from "./agent/usage-stats";
import { PromptBridgeController } from "./agent/prompt-bridge";
import { isMlinWorkspace } from "./mlin-service";
import {
  createMlinCoordinationToolset,
  createMlinIsolatedCanUseTool,
  isMlinToolAllowed,
  type MlinCoordinationProjection,
  type MlinCoordinationStore,
} from "./mlin-coordination";
import { t } from "./ui-language";

export { getDesignSessionIds, removeSessionTypes } from "./agent/session-types";
export { createAskUserTool } from "./agent/tools";
export { getPendingAskSnapshots, respondAsk };

// 思考等级判定见 app/shared/thinking-levels.ts（主进程与渲染层共用）

/** 系统消息 kind → 首条会话标题(SDK 列表优先读 session_info.name,custom 首条时兜底) */
const SYSTEM_KIND_TITLES: Record<string, string> = {
  "project-created": "项目初始化",
  flow: "流程指令",
  summary: "上下文摘要",
  delegation: "SubAgent",
  shell: "后台命令",
  learn: "经验沉淀",
};

/** 停止最多等待 SDK 与本轮 prompt 完成；超时后不触碰仍可能在写入的会话树。 */
const ABORT_SETTLEMENT_TIMEOUT_MS = 8_000;

/** 运行中委派快照项（agent:delegations IPC 返回，渲染层播种刷新后消失的委派卡片） */
interface RunningDelegationSnapshotItem {
  delegationId: string;
  /** join activeChats 反查的 chatId（委派事件按 chatId 过滤，播种后凭它绑定门卫恢复事件流） */
  chatId?: string;
  startedAt: number;
  tasks: Array<{
    index: number;
    agent: string;
    task: string;
    title?: string;
    description?: string;
    prompt?: string;
    status: TaskStatus;
    waitingFor?: AgentProgress["waitingFor"];
  }>;
}





export class AgentService {
  readonly memory: MemoryService;
  private readonly modelControl: ModelController;
  private readonly toolFactory: AgentToolFactory;
  private readonly contextEditing: ContextEditingController;
  private readonly usageStats: UsageStats;
  private readonly promptBridge: PromptBridgeController;

  constructor(private store: Store) {
    this.modelControl = new ModelController(store, {
      findActiveChat: id => this.findActiveChat(id),
      getActiveChats: () => this.activeChats.values(),
      isPromptActive: id => this.activePromptSessions.has(id),
      deferRefresh: () => { this._deferredRefreshNeeded = true; },
      frontActivity: () => this.memory.frontActivity(),
    });
    this.memory = new MemoryService(store, {
      changed: settings => broadcast("memory:changed", { settings }),
      discoverSessions: projectPath => discoverSessionsOnSend({ home: os.homedir(), projectPath }),
      getBackend: sessionId => this.getSessionBackend(resolveParentSessionId(sessionId)),
      // Task children may outlive their parent's active chat entry.
      busy: () => this.activePromptSessions.size > 0 || this.activeRuns.size > 0 || getRunningSummary().count > 0,
      getSession: id => { const chat = this.findActiveChat(id); return chat?.session ? { entries: chat.session.sessionManager.getEntries(), file: chat.session.sessionManager.getSessionFile() } : undefined; },
    });
    this.toolFactory = new AgentToolFactory({
      store,
      memory: this.memory,
      findActiveChat: id => this.findActiveChat(id),
      memoryContext: (id, projectPath) => this.memoryContext(id, projectPath),
      getAgentDir: () => this.getAgentDir(),
      injectSystemMessage: (id, text, kind, opts) => this.injectSystemMessage(id, text, kind, opts),
      switchModelForSkill: (id, modelName) => this.switchModelForSkill(id, modelName),
    });
    this.contextEditing = new ContextEditingController({
      findActiveChat: id => this.findActiveChat(id),
      activateSession: (id, projectPath) => this.activateSession(id, projectPath),
      isSessionRunning: id => this.isSessionRunning(id),
      mutatingSessions: this.mutatingSessions,
      startingSessions: this.startingSessions,
      activePromptSessions: this.activePromptSessions,
      sourceChanged: (id, projectPath, entries) => this.memory.sourceChanged(id, projectPath, entries),
      broadcastPostCompactionUsage: (chat, estimatedAfter) => this.modelControl.broadcastPostCompactionUsage(chat, estimatedAfter),
    }, ABORT_SETTLEMENT_TIMEOUT_MS);
    this.usageStats = new UsageStats({ findActiveChat: id => this.findActiveChat(id) });
    this.promptBridge = new PromptBridgeController({
      getSessionBackend: id => this.getSessionBackend(id),
      activePromptSessions: this.activePromptSessions,
      memory: new Proxy(this.memory, {
        get: (target, prop, receiver) => {
          // 屏蔽 Mlin 隔离工作区回写共享记忆库。
          if (prop === "capture") {
            return (context: MemorySessionContext, file: string) => (
              isMlinWorkspace(context.projectPath) ? Promise.resolve() : target.capture(context, file)
            );
          }
          const value: unknown = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
      memoryContext: (id, projectPath) => this.memoryContext(id, projectPath),
      bufferEvent: (key, event, sequence) => this.bufferEvent(key, event, sequence),
      isShuttingDown: () => this.shuttingDown,
      consumeDeferredModelRefresh: () => {
        const needed = this._deferredRefreshNeeded;
        this._deferredRefreshNeeded = false;
        return needed;
      },
      refreshActiveSessionsModel: () => this.refreshActiveSessionsModel(),
      broadcastPostCompactionUsage: (chat, estimatedAfter) => this.modelControl.broadcastPostCompactionUsage(chat, estimatedAfter),
      assertAcceptingWork: directory => this.assertAcceptingWork(directory),
      onPromptSettled: (chat, completed) => {
        chat.lastActiveAt = Date.now();
        this.settleChatQueueAfterPrompt(chat, completed);
      },
      onPersistedMessage: (chat, entry) => this.confirmGuidedDelivery(chat, entry),
      isTrackedProject: projectPath => this.store.getProjects?.().some(project => path.resolve(resolveHome(project.path)) === projectPath) ?? false,
    });
    void this.memory.initialize().catch(error => console.warn("[memory] 初始化未完成:", (error as Error).message));
  }
  memoryContext(id: string, projectPath?: string): MemorySessionContext {
    const sessionId = resolveParentSessionId(id), chat = this.findActiveChat(sessionId);
    if (!chat?.session) throw new Error("当前会话尚未就绪");
    const session = chat.session, projection = session.sessionManager.buildSessionProjection();
    const usage = session.getContextUsage();
    const window = usage?.contextWindow ?? session.model?.contextWindow;
    const tokens = usage?.tokens ?? estimateMemoryTokens(JSON.stringify(projection.messages) + session.systemPrompt) + 2048;
    return { sessionId, projectPath: projectPath ?? chat.projectPath, current: () => this.memoryContext(sessionId, projectPath), entries: session.sessionManager.getEntries(), projection: projection.entries,
      ...(window ? { usage: { tokens, contextWindow: window } } : {}) };
  }
  /** 输出期间被跳过重绑的会话存在 → 回合结束后补一次 refreshActiveSessionsModel */
  private _deferredRefreshNeeded = false;
  private activeRuns: Map<string, ActiveRun> = new Map();
  private activeChats: Map<string, ActiveChat> = new Map();
  private closingChats = new Map<string, { projectPath: string; promise: Promise<void> }>();
  /** 同一历史会话同时打开时只创建一个最小 SDK 实例，避免两个 SessionManager 同写一个文件。 */
  private activationPromises = new Map<string, { projectPath: string; promise: Promise<string | null> }>();
  private readonly removingProjects = new Set<(directory: string) => boolean>();
  /** 会话树修改与新回合启动互斥；并发操作保守拒绝，避免两窗口同时改写同一 JSONL 分支。 */
  private mutatingSessions = new Set<string>();
  private startingSessions = new Set<string>();
  private startingSessionPromises = new Map<string, Promise<void>>();
  private dispatchingQueueSessions = new Map<string, Promise<unknown>>();
  private pendingSends = new Map<Promise<void>, {owner:string;execution:string}>();
  private shuttingDown = false;
  private shutdownPromise: Promise<void> | undefined;
  /** EM 侧正在进行的回合（promptAndBridge 进行中）——steer 区分真运行 vs isStreaming 残留 */
  private activePromptSessions: Set<string> = new Set();
  private readonly chatQueue = new ChatMessageQueue();
  private readonly queuedPrompts = new WeakMap<ActiveChat, QueuedChatMessage>();
  private readonly pendingQueueGuidance = new WeakMap<ActiveChat, ReturnType<AgentSession["steer"]>>();
  private readonly guidedDrafts = new WeakMap<ActiveChat, { item: QueuedChatMessage; message?: UserMessage }>();
  private runCounter = 0;
  private chatCounter = 0;
  onWorkerComplete: ((projectPath: string) => void) | null = null;
  private streamBuffer = new StreamReplay();
  private mlinSettings?: MlinSettingsCoordinator;
  private readonly mlinTurns = new Map<string, number>();
  private readonly mlinApplying = new Set<string>();
  private mlinCoordination?: { store: MlinCoordinationStore; projection: MlinCoordinationProjection };

  /** 注入 Mlin 协调存储与无副作用只读投影实例（由主进程装配层单次接入）。 */
  configureMlinCoordination(deps: { store: MlinCoordinationStore; projection: MlinCoordinationProjection;
    confirm?: SettingsHost["confirm"]; configRevision?: () => string | undefined }): void {
    this.mlinCoordination = deps;
    if (!deps.confirm || !deps.configRevision) return;
    this.mlinSettings = new MlinSettingsCoordinator(deps.store, {
      resolve: (project, session, grant) => deps.projection.resolveSettingsTarget(project, session, grant),
      confirm: deps.confirm,
      snapshot: target => {
        const id = target.sessionId;
        const chat = this.findActiveChat(id);
        const cached = readCache(id);
        const revision = deps.configRevision?.();
        if (!revision || !cached?.provider || !cached.model || !cached.thinkingLevel || this.shuttingDown ||
            (chat && (chat.sessionId !== id || path.relative(target.projectPath, chat.projectPath) !== "" ||
            this.closingChats.has(chat.chatId))) || this.isMlinSession(id)) throw Error("会话设置不可用");
        const current = { provider: cached.provider, model: cached.model, thinkingLevel: cached.thinkingLevel };
        const live = chat?.session;
        if (!this.mlinApplying.has(id) && live && (live.model?.provider !== current.provider ||
            live.model.id !== current.model || live.thinkingLevel !== current.thinkingLevel)) throw Error("当前设置存在冲突");
        const busy = this.getBusyState(id);
        return { current, revision: revision + "/" + (cached.settingsRevision ?? 0),
          turn: this.mlinTurns.get(id) ?? 0, busy: busy.busy || busy.waiting || busy.pendingAsks.length > 0 || !!chat?.promptDone };
      },
      models: async () => {
        const config = await getNativeConfig(this.store);
        const runtime = await config.getRuntime();
        const result = [];
        for (const [provider, cfg] of Object.entries(this.store.getSettings().apiProviders?.configs ?? {})) {
          if (!runtime.hasConfiguredAuth(provider)) continue;
          for (const model of new Set(cfg.models ?? [])) {
            const exact = runtime.getModel(provider, model);
            if (!exact || exact.provider !== provider || exact.id !== model) continue;
            const levels = await this.getModelThinkingSupport(model, provider);
            if (levels?.length) result.push({ provider, model, levels });
          }
        }
        return result;
      },
      apply: async (target, next, guard, atSend) => {
        const id = target.sessionId;
        if (this.mutatingSessions.has(id) || this.startingSessions.has(id) !== atSend) throw Error("会话正在切换");
        this.mutatingSessions.add(id);
        try {
          guard();
          if (!this.findActiveChat(id)?.session && !atSend) await this.activateSession(id, target.projectPath);
          const chat = this.findActiveChat(id);
          guard();
          if (!chat?.session || this.isMlinSession(id)) throw Error("无法确认目标会话");
          this.mlinApplying.add(id);
          return await this.modelControl.applyCoordinatedSettings(chat, next, () => {
            if (this.findActiveChat(id) !== chat) throw Error("会话已关闭");
            guard();
          });
        } finally { this.mlinApplying.delete(id); this.mutatingSessions.delete(id); }
      },
    });
  }
  /** 委派完成通知积压：Mint 忙碌时记下,回合结束后以新回合发送 */

  // ── 内部辅助 ──────────────────────────────────────

  private getAgentDir(): string {
    return path.join(emHome(), "agent");
  }

  private async getModel(_store: Store, preferredModel?: string, provider?: string): ReturnType<ModelController["getModel"]> {
    return this.modelControl.getModel(preferredModel, provider);
  }

  /** 独立文本请求沿用目标会话的供应商和模型，无需激活会话。 */
  async getSessionBackend(id: string) {
    const config = await getNativeConfig(this.store);
    const selection = () => {
      const active = this.findActiveChat(id)?.session?.model;
      return active ? { model: active.id, provider: active.provider } : readCache(id);
    };
    const preferred = selection();
    const revision = config.modelConfigRevision();
    const routeRevision = config.modelConfigRevision(false);
    const runtime = await config.getRuntime();
    return {
      runtime, model: await this.getModel(this.store, preferred?.model, preferred?.provider),
      isCurrent: (beforeRequest: boolean) => {
        const now = selection();
        return config.modelConfigRevision(beforeRequest) === (beforeRequest ? revision : routeRevision)
          && now?.model === preferred?.model && now?.provider === preferred?.provider;
      },
    };
  }

  private async buildExtraTools(
    projectPath: string,
    sessionId: string,
    chatId?: string,
    opts?: Parameters<AgentToolFactory["buildExtraTools"]>[3],
  ): ReturnType<AgentToolFactory["buildExtraTools"]> {
    return this.toolFactory.buildExtraTools(projectPath, sessionId, chatId, opts);
  }

  private buildSystemPrompt(projectPath: string): string {
    return buildSystemPrompt(projectPath);
  }

  private async promptAndBridge(
    session: AgentSession,
    sessionId: string,
    chatId: string,
    text: string,
    chat?: ActiveChat,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    systemPayload?: SystemMessagePayload | ContinuationPayload,
    workerSignal?: AbortSignal,
  ): ReturnType<PromptBridgeController["promptAndBridge"]> {
    return this.promptBridge.promptAndBridge(session, sessionId, chatId, text, chat, images, systemPayload, undefined, workerSignal);
  }

  private launchPrompt(
    session: AgentSession,
    sessionId: string,
    chatId: string,
    text: string,
    chat?: ActiveChat,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    systemPayload?: SystemMessagePayload | ContinuationPayload,
    queuedDelivery?: QueuedChatMessage,
  ): void {
    if (systemPayload?.customType === continuation.customType && session.model) {
      const branch = session.sessionManager.getBranch().slice().reverse();
      // Ignore model/effort settings written after the last message of the interrupted run.
      const boundary = branch.findIndex(entry => entry.type === "message" &&
        (entry.message.role === "assistant" || entry.message.role === "user"));
      if (boundary >= 0) {
        const previous = branch[boundary]!;
        const preceding = branch.slice(boundary);
        const recordedModel = preceding.find(entry => entry.type === "model_change");
        const recordedThinking = preceding.find(entry => entry.type === "thinking_level_change");
        const assistant = previous.type === "message" && previous.message.role === "assistant" ? previous.message : undefined;
        const from: ContinuationModel = {
          model: assistant?.model ?? recordedModel?.modelId,
          provider: assistant?.provider ?? recordedModel?.provider,
          thinkingLevel: recordedThinking?.thinkingLevel ?? "off",
        };
        const to = { model: session.model.id, provider: session.model.provider, name: session.model.name,
          thinkingLevel: session.thinkingLevel };
        if ((from.model && from.model !== to.model) || (from.provider && from.provider !== to.provider) ||
          from.thinkingLevel !== to.thinkingLevel) {
          const aliases = from.provider ? this.store.getSettings().apiProviders?.configs[from.provider]?.extraModels : undefined;
          const alias = aliases?.find(entry => typeof entry !== "string" && entry.id === from.model);
          const previousModel = from.model && from.provider ? session.modelRuntime?.getModel(from.provider, from.model) : undefined;
          from.name = (typeof alias === "object" ? alias.name : undefined) ?? previousModel?.name ?? from.model;
          systemPayload = { ...systemPayload, details: { ...systemPayload.details, modelChange: { id: randomUUID(), from, to } } };
        }
      }
    }
    if (queuedDelivery && chat) this.queuedPrompts.set(chat, queuedDelivery);
    if (this.mlinSettings && sessionId) this.mlinTurns.set(sessionId, (this.mlinTurns.get(sessionId) ?? 0) + 1);
    this.promptBridge.launchPrompt(session, sessionId, chatId, text, chat, images, systemPayload,
      queuedDelivery && chat ? () => {
        this.queuedPrompts.delete(chat);
        this.publishQueuedDelivery(chat, queuedDelivery);
      } : undefined);
  }

  private ensureSessionModel(chat: ActiveChat, choice?: { model: string; provider: string }): Promise<void> {
    return this.modelControl.ensureSessionModel(chat, choice?.model, choice?.provider);
  }

  private applyThinkingLevel(chat: ActiveChat, level: string): void {
    return this.modelControl.applyThinkingLevel(chat, level);
  }

  private broadcastThinkingLevel(chat: ActiveChat): void {
    return this.modelControl.broadcastThinkingLevel(chat);
  }

  private async switchModelForSkill(sessionId: string, modelName: string): Promise<boolean> {
    return this.modelControl.switchModelForSkill(sessionId, modelName);
  }


  private onExtensionPrompt(sessionId: string, waiting: boolean, manager: object): void {
    const chat = this.findActiveChat(resolveParentSessionId(sessionId));
    if (!chat?.session || chat.session.sessionManager !== manager) return;
    this.promptBridge.flushBeforeExternalEvent(chat.session);
    chat.waitingForUser = waiting;
    const event: PiChatEvent = { type: "waiting_user", sessionId: chat.sessionId, chatId: chat.chatId, waiting };
    const sent = broadcastEvent("agent:stream", event);
    this.bufferEvent(chat.sessionId, event, sent.sequence);
  }


  // ── Worker（one-shot，接口保持） ──────────────────

  async runWorker(
    projectPath: string,
    prompt: string,
    _mainWindow?: BrowserWindow,
  ): Promise<{ runId: string }> {
    this.assertAcceptingWork(projectPath);
    const runId = `run-${++this.runCounter}`;
    const abortController = new AbortController();
    const resolvedPath = path.resolve(resolveHome(projectPath));
    const run: ActiveRun = { runId, projectPath: resolvedPath, session: null, abortController };
    this.activeRuns.set(runId, run);

    run.completion = (async () => {
      try {
        const model = await this.getModel(this.store, );
        this.assertAcceptingWork();
        if (!model) {
          broadcast("agent:stderr", { runId, data: "未配置 AI 模型，请在设置中配置 API", timestamp: Date.now() });
          broadcast("agent:exit", { runId, code: -1 });
          this.activeRuns.delete(runId);this.memory.frontIdle();
          return;
        }

        const { tools: extraTools, canUseTool } = await this.buildExtraTools(resolvedPath, runId, undefined, { worker: true });
        this.assertAcceptingWork();
        const session = await createPiSession({
          cwd: resolvedPath,
          agentDir: this.getAgentDir(),
          model,
          thinkingLevel: "medium",
          store: this.store,
          systemPrompt: this.buildSystemPrompt(resolvedPath),
          deliveryMode: "task",
          extraTools,
          canUseTool,
          permissionMode: "standard",
          executionOwner: runId,
          onExtensionError: (error) => broadcast("pi-extension:error", error),
        });
        run.session = session;
        if(this.shuttingDown || abortController.signal.aborted){await session.abort();return;}

        await this.promptAndBridge(session, "", runId, prompt, undefined, undefined, undefined, abortController.signal);

        broadcast("agent:exit", { runId, code: 0 });
        if (this.onWorkerComplete) this.onWorkerComplete(projectPath);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        broadcast("agent:stderr", { runId, data: msg, timestamp: Date.now() });
        broadcast("agent:exit", { runId, code: -1 });
      } finally {
        if (run.abortDone) await run.abortDone;
        if (run.session) await disposePiSession(run.session);
        this.activeRuns.delete(runId);this.memory.frontIdle();
      }
    })().catch((e) => {
      console.error("[agent] runWorker 未预期错误:", (e as Error).message);
    });

    return { runId };
  }

  /** 中止回合。opts.clearQueue（用户意图的打断：停止按钮 / 重发前兜底）清掉尚未投递的插话
   *  （丢弃、不回填输入框；丢弃内容随 queue_dropped 事件给渲染层出可见提示）；
   *  opts.rewind 且本轮无产出时把分支退回本轮起点（消息退出上下文）。
   *  内部中止（切模型、压缩、超时）不传 opts——不该丢用户刚插的话，也不该撤回历史。 */
  async abort(runId: string, opts?: { clearQueue?: boolean; rewind?: boolean; allowContinue?: boolean }): Promise<{ rewound: boolean; stopTimedOut?: boolean; resumable?: boolean }> {
    const run = this.activeRuns.get(runId);
    if (run) {
      run.abortController.abort();
      run.session?.abort().catch(() => {});
      this.activeRuns.delete(runId);this.memory.frontIdle();
    }
    // chat 会话：打断按钮只停主会话回合,子 Agent 继续后台执行(用户通过 ProcessBar 单独停止)
    // runId 可能是 chatId（前端打断按钮）或 sessionId（steer/其他）——先按 sessionId 查，再按 chatId 兜底
    let chat = this.findActiveChat(runId);
    if (!chat) {
      for (const [, c] of this.activeChats) {
        if (c.chatId === runId) { chat = c; break; }
      }
    }
    if (!chat) {
      console.warn(`[agent] abort 未找到 chat（runId=${runId}）——撤回与清队列均跳过`);
      return { rewound: false };
    }
    const hadCurrentPrompt = this.activePromptSessions.has(chat.sessionId) || !!chat.promptDone;
    chat.abortController.abort();
    // 先清队列、再 abort：SDK 的回合后循环用「队列里还有消息」作为 agent.continue() 的依据
    // （agent-session 的 hasQueuedMessages）——反过来做会留竞态窗口：循环已看到消息 →
    // 自己起新回合去应答它，表现就是「打断后自动重发、又进 busy」
    let dropped: string[] = [];
    if (opts?.clearQueue) {
      const cleared = chat.session?.clearQueue?.();
      const queued = this.chatQueue.clear(chat.sessionId);
      this.guidedDrafts.delete(chat);
      if (queued.length > 0) this.publishChatQueue(chat.sessionId);
      dropped = [...(cleared?.steering ?? []), ...(cleared?.followUp ?? []), ...queued]
        .filter((t): t is string => typeof t === "string" && t.trim().length > 0);
    }
    if (dropped.length > 0) {
      console.log(`[agent] 打断：丢弃 ${dropped.length} 条未投递插话（不退回输入框——回填后容易被回车误发）`);
      // 丢弃必须让用户看得见：插话气泡已经乐观留在界面上，不提示就会被当成"还在队里、已被模型读到"。
      // 走 agent:stream（与 retry_state 同类的事件载荷），不注入系统消息——它是界面状态，不进模型上下文
      broadcast("agent:stream", {
        type: "queue_dropped", sessionId: chat.sessionId, chatId: chat.chatId, queueDropped: dropped,
      });
    }
    // session.abort() 在 SDK 异步预处理期间会把 idle 误当成已停；promptDone 等到
    // 预处理后补打断、消息落盘和回合退出都完成。若请求挂死，停止须按时返回，
    // 且不能在 SDK 仍可能写入时撤回分支。
    const guidance = this.pendingQueueGuidance.get(chat);
    const pending = guidance ? Promise.allSettled([chat.promptDone, guidance]) : chat.promptDone;
    const settled = await waitForAbortSettlement(
      chat.session?.abort() ?? Promise.resolve(), pending, ABORT_SETTLEMENT_TIMEOUT_MS,
    );
    if (!settled || this.activePromptSessions.has(chat.sessionId) || (opts?.allowContinue && chat.session?.isStreaming)) {
      console.warn(`[agent] 停止未在 ${ABORT_SETTLEMENT_TIMEOUT_MS}ms 内确认完成，跳过撤回：session=${chat.sessionId}`);
      return { rewound: false, stopTimedOut: true };
    }
    if (hadCurrentPrompt && (opts?.rewind || opts?.allowContinue)) {
      const rewound = !!opts.rewind && await this.contextEditing.rewindIfNoOutput(chat, opts.allowContinue);
      return !rewound && opts.allowContinue ? { rewound, resumable: true } : { rewound };
    }
    if (opts?.rewind) return { rewound: false }; // 界面残留忙碌态不能撤掉上一轮已结束的提问
    if (!hadCurrentPrompt) return { rewound: false };
    console.log(`[agent] 打断未请求撤回（runId=${runId}）：编辑重发/关闭等路径，消息保留在上下文`);
    return { rewound: false };
  }

  /** 权限收紧时撤销主会话及其后代仍在运行的旧权限执行上下文。 */
  sandboxSessionIdentity(sessionId: string): AgentSession | undefined {
    return process.platform === "win32" ? this.findActiveChat(sessionId)?.session ?? undefined : undefined;
  }

  async stopSandboxPrewarm(sessionId: string): Promise<void> {
    const session = this.sandboxSessionIdentity(sessionId);
    if (session) await stopWindowsSessionPrewarm(session);
  }

  async refreshPermissionMcp(sessionId: string): Promise<void> {
    await closeMcpContexts([sessionId]);
  }

  hasSandboxPrewarm(sessionId: string): boolean {
    const session = this.findActiveChat(sessionId)?.session;
    return !!session && hasWindowsSessionPrewarm(session);
  }

  getSandboxPrewarm(sessionId: string): ReturnType<typeof getWindowsSessionPrewarm> {
    const session = this.findActiveChat(sessionId)?.session;
    return session ? getWindowsSessionPrewarm(session) : undefined;
  }

  async revokeElevatedExecution(sessionId: string): Promise<void> {
    const parentId = resolveParentSessionId(sessionId);
    const chat = this.findActiveChat(sessionId);
    const ids = [...new Set([
      sessionId,
      parentId,
      chat?.sessionId,
      chat?.tempSessionId,
    ].filter((id): id is string => !!id))];
    const ownedIds = new Set(ids);
    for (const id of ids) {
      for (const owned of getOwnedSessionIds(id)) ownedIds.add(owned);
    }
    for (const id of ownedIds) backgroundShellRegistry.stopBySession(id);
    abortDelegations(parentId, "revoke");
    await Promise.all([closeMcpContexts([...ownedIds]), stopOwnedWindowsCommands([...ownedIds])]);
    // 切档不中止主会话正在跑的回合——用户 2026-09-18 明确要求「切换权限不打断回答」。
    // 这里曾按「降级后继续跑等于绕过刚做的收紧」在中止一行（原判据 chat.status !== "idle" 因字段恒 idle 从未生效），
    // 已按用户口径移除；不要加回来。旧权限执行上下文的撤销仍由下面 revokeWindowsExecutionOwners 与停后台任务承担。
    await revokeWindowsExecutionOwners([...ownedIds]);
  }


  async rewindToNode(
    sessionId: string,
    targetEntryId: string,
    opts?: { target?: "entry" | "prompt"; projectPath?: string },
  ): Promise<{ ok: true; promptEntryId?: string } | { ok: false; error: string }> {
    return this.contextEditing.rewindToNode(sessionId, targetEntryId, opts);
  }

  async setEntryInContext(
    sessionId: string,
    targetEntryId: string,
    inContext: boolean,
    projectPath?: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    return this.contextEditing.setEntryInContext(sessionId, targetEntryId, inContext, projectPath);
  }




  async getImageRetryCandidates(
    sessionId: string,
    failedEntryId: string,
    projectPath?: string,
  ): Promise<{ ok: true; candidates: ContextImageEntry[] } | { ok: false; error: string }> {
    return this.contextEditing.getImageRetryCandidates(sessionId, failedEntryId, projectPath);
  }

  async getContextImageStats(sessionId: string, projectPath?: string): Promise<{ ok: true; candidates: ContextImageEntry[]; encodedBytes: number; maxRequestBytes?: number } | { ok: false; error: string }> {
    return this.contextEditing.getContextImageStats(sessionId, projectPath);
  }

  async removeContextImages(sessionId: string, selectedEntryIds: string[], projectPath?: string): Promise<ImageMutationResult> {
    return this.contextEditing.removeContextImages(sessionId, selectedEntryIds, projectPath);
  }

  async prepareImageRetry(
    sessionId: string,
    failedEntryId: string,
    selectedEntryIds: string[],
    omitCurrentImages: boolean,
    projectPath?: string,
  ): Promise<ImageMutationResult> {
    return this.contextEditing.prepareImageRetry(sessionId, failedEntryId, selectedEntryIds, omitCurrentImages, projectPath);
  }




// ── Chat（长生命周期会话） ─────────────────────────

  private async waitForSessionStart(sessionId: string): Promise<void> {
    while (this.dispatchingQueueSessions.has(sessionId) || this.startingSessionPromises.has(sessionId)) {
      const pendingDispatch = this.dispatchingQueueSessions.get(sessionId);
      if (pendingDispatch) await pendingDispatch.catch(() => null);
      const pendingStart = this.startingSessionPromises.get(sessionId);
      if (pendingStart) await pendingStart.catch(() => null);
    }
  }

  /**
   * 发送聊天消息。如果 resumeSessionId 对应的会话已活跃 → 继续在该 session 上 prompt；
   * 否则创建新会话。
   */
  async sendMessage(
    projectPath: string,
    message: string,
    resumeSessionId: string | null,
    permissionMode: string | undefined,
    origin: BrowserWindow | "mobile" | undefined,
    model?: string | { model: string; provider: string },
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    thinkingLevel?: string,
    systemPayload?: SystemMessagePayload | ContinuationPayload,
    /** 前端发起发送的 tab id(透传回 chat-session 广播,前端精确绑定 tab,防多新 tab 错配) */
    tabId?: string,
    memoryMode?: import("../../shared/memory").MemoryMode,
    /** Host-only durable creation handoff, before publishing identity or starting a turn. */
    onSessionReady?:()=>void,
    sandboxDraftKey?: string,
    sandboxStatusToOrigin?: (data: { sessionId: string; tabId?: string; state: import("./sandbox/windows-session-prewarm").WindowsPreparationStatus; error?: string; preparationId: string }) => void,
    queuedDelivery?: QueuedChatMessage,
    requireIdle = false,
    firstWorkspaceKey?: string,
  ): Promise<{ chatId: string; sessionId: string }> {
    if (process.platform !== "win32") await waitForUserEnv();
    if (resumeSessionId) {
      await waitForSessionPermissionTransition(resumeSessionId);
      if (!queuedDelivery) await this.waitForSessionStart(resumeSessionId);
      const sleeping = this.sleepingSessions.get(resumeSessionId);
      if (sleeping) await sleeping;
    }
    this.assertAcceptingWork(projectPath);
    if (queuedDelivery) this.checkQueuedDelivery(resumeSessionId, queuedDelivery);
    const resolvedPath = path.resolve(resolveHome(projectPath));
    if (firstWorkspaceKey && resumeSessionId) throw Error("An existing conversation cannot change workspace");
    const executionPath=firstWorkspaceKey ? await existingWorkspacePath(resolvedPath,firstWorkspaceKey,await ensureGitBinary()) : await resolveSessionWorkspacePath(resolvedPath,resumeSessionId);
    const isMlin = isMlinWorkspace(resolvedPath) || isMlinWorkspace(executionPath);
    let coordinated: Selection | undefined;
    if (resumeSessionId) {
      const live = this.findActiveChat(resumeSessionId);
      if (live && (isMlin !== this.isMlinSession(resumeSessionId) || (isMlin && path.relative(live.projectPath, resolvedPath) !== "")))
        throw Error("会话所属工作区已变化");
    }
    if (isMlin) {
      // Mlin 会话严格与普通项目权限档位隔离，忽略透传权限模式与记忆模式。
      permissionMode = undefined;
      memoryMode = undefined;
      sandboxDraftKey = undefined;
    }
    this.assertAcceptingWork(executionPath);
    if (systemPayload?.customType === continuation.customType) {
      if (!resumeSessionId) throw new Error("接续需要已有会话");
      const checkpoint = systemPayload.details?.taskCheckpointId;
      const id = systemPayload.details?.continuationOfTurnId;
      const details = { ...continuation.details, ...(typeof id === "string" && id.trim() ? { continuationOfTurnId: id } : {}) };
      systemPayload = { ...continuation, details };
      if (checkpoint !== undefined) {
        const saved = loadCheckpoint(checkpointDir(getPiSessionDir(executionPath), resumeSessionId), checkpoint);
        const cachedMode = readCache(resumeSessionId)?.permissionMode;
        const mode = normalizePermissionMode(process.platform === "win32" ? cachedMode ?? permissionMode : permissionMode ?? cachedMode);
        if (!toolAvailable("task", mode)) throw new Error("当前会话无法使用 task 恢复子代理");
        systemPayload = {
          ...continuation,
          content: `请调用 task，参数 resumeId 为 ${saved.id}，先核对已完成内容，继续未完成的阶段。`,
          details: { ...details, taskCheckpointId: saved.id },
        };
      }
    }
    const syncContinuationTools = (session: AgentSession) => {
      if (systemPayload?.customType !== continuation.customType) return;
      syncPermissionTools(session);
      if (systemPayload.details.taskCheckpointId && !session.getActiveToolNames().includes("task")) {
        throw new Error("当前会话无法使用 task 恢复子代理");
      }
    };
    if (resumeSessionId) {
      if (this.startingSessions.has(resumeSessionId) || this.mutatingSessions.has(resumeSessionId)) {
        if (queuedDelivery) return { chatId: this.findActiveChat(resumeSessionId)?.chatId ?? "", sessionId: resumeSessionId };
        throw new Error("会话正在处理另一项操作，请稍后重试");
      }
      this.startingSessions.add(resumeSessionId);
    }
    let finishSend!: () => void;
    const sending = new Promise<void>(resolve => { finishSend = resolve; });
    this.pendingSends.set(sending, {owner:resolvedPath,execution:executionPath});
    if (resumeSessionId) this.startingSessionPromises.set(resumeSessionId, sending);
    try {
      const ready=onSessionReady ?? creationSessionReady({finishCreation:(...args)=>finishCreationOwnership(this.store,...args)},resolvedPath,resumeSessionId,systemPayload);
      const handoff=()=>{if(ready)ready();else releaseCreationOwnership(this.store,resolvedPath);};
      // 无项目时 cwd 是 workspace 兜底目录——确保存在(不存在则 Pi 会话创建失败)
      if (!fs.existsSync(resolvedPath)) fs.mkdirSync(resolvedPath, { recursive: true });

      // 已有活跃会话 → 直接用
      if (resumeSessionId) {
        await this.activationPromises.get(resumeSessionId)?.promise.catch(() => null);
        this.assertAcceptingWork();
        if ((requireIdle || systemPayload?.customType === continuation.customType) && this.isSessionRunning(resumeSessionId)) {
          throw new Error("目标会话正在回复，请稍后重新执行");
        }
        const inFlight = this.findActiveChat(resumeSessionId);
        const guidance = inFlight && this.pendingQueueGuidance.get(inFlight);
        if (guidance && inFlight?.abortController?.signal.aborted) {
          const settled = await waitForAbortSettlement(Promise.resolve(), guidance, ABORT_SETTLEMENT_TIMEOUT_MS);
          if (!settled) throw new Error("上一轮仍未结束，请稍后重试");
        }
        if (!queuedDelivery && inFlight?.session && !inFlight.minimal && !this.closingChats.has(inFlight.chatId)
          && !inFlight.abortController?.signal.aborted && inFlight.session.isStreaming && this.activePromptSessions.has(resumeSessionId)) {
          // 手动发送在途遇到队列刚启动的回合 → 转为插话，避免拒发或挤掉消息
          await this.steerDuringPrompt(inFlight.session, message, images);
          return { chatId: inFlight.chatId, sessionId: inFlight.sessionId };
        }
        if (inFlight?.promptDone && this.activePromptSessions.has(resumeSessionId)) {
          if (queuedDelivery) {
            return { chatId: inFlight.chatId, sessionId: resumeSessionId };
          }
          // sendMessage 是新回合入口；运行中的插话走单独的 steer IPC。
          // 等上轮完整结算（含预处理期的补中止），避免两个 prompt 抢同一会话。
          const settled = await waitForAbortSettlement(Promise.resolve(), inFlight.promptDone, ABORT_SETTLEMENT_TIMEOUT_MS);
          if (!settled) throw new Error("上一轮仍未结束，请稍后重试");
        }
        // 插话、系统通知和自动接续均不消费待应用选择。队列与手动发送共用启动锁。
        if (!isMlin && !systemPayload && !requireIdle && this.mlinSettings?.hasPending(resumeSessionId)) {
          coordinated = await this.mlinSettings.beforeSend(resumeSessionId, resolvedPath);
          if (coordinated) {
            model = { provider: coordinated.provider, model: coordinated.model };
            thinkingLevel = coordinated.thinkingLevel;
          }
        }
        // Windows mode changes are committed separately. A queued message may
        // still carry a snapshot from a renderer that hasn't received the change.
        if (!isMlin && process.platform === "win32") permissionMode = readCache(resumeSessionId)?.permissionMode ?? permissionMode;
        if (!isMlin && permissionMode) {
          const previous = readCache(resumeSessionId)?.permissionMode;
          const before = normalizePermissionMode(previous);
          const after = normalizePermissionMode(permissionMode);
          if (before !== after) {
            writeCache(resumeSessionId, { permissionMode });
            this.refreshPermissionTools(resumeSessionId);
            if (isPermissionModeTightening(previous, permissionMode)) await this.revokeElevatedExecution(resumeSessionId);
            if (before === "full" || after === "full") {
              const active = this.findActiveChat(resumeSessionId);
              if (active) await this.killChat(active.chatId);
            } else if (before === "readonly" || (before === "standard" && after === "auto-review")) {
              this.schedulePermissionToolRebuild(resumeSessionId);
            }
          }
        }
        const existing = this.findActiveChat(resumeSessionId);
        if (existing?.rebuildToolsOnNextMessage && existing.session && !existing.session.isStreaming) {
          await disposePiSession(existing.session);
          releaseSessionMapping(existing.tempSessionId);
          this.unregisterChat(existing.chatId);
          console.log(`[agent] 权限从只读放宽，重建会话工具集 ${resumeSessionId}`);
        }
        // 按需激活的历史操作会话（minimal，无工具/系统提示）不能用于对话——丢弃后用完整配置重建
        else if (existing?.minimal) {
          if (existing.session) await disposePiSession(existing.session);
          releaseSessionMapping(existing.tempSessionId);
          this.unregisterChat(existing.chatId);
          console.log(`[agent] 丢弃按需激活的会话 ${existing.chatId}，按完整配置重建`);
        } else if (existing && existing.session) {
          const choice = typeof model === "object" ? model : undefined;
          await this.ensureSessionModel(existing, choice);
          syncContinuationTools(existing.session);
          this.assertAcceptingWork();
          // 应用思考等级(prompt 前同步设置,与新建分支一致)——前端切等级不再立即 IPC,
          // 等级统一随发送应用,消除"切等级 IPC 与发送 IPC 并发"的 SDK 竞态窗口
          if (thinkingLevel) {
            this.applyThinkingLevel(existing, thinkingLevel);
          }
          // 防卡死：isStreaming 残留但 EM 无进行中回合(超时中断等)→ 强制复位再正常发送，
          // 否则 SDK prompt() 抛 "Agent is already processing" → 消息发不出、不调 API
          if (existing.session.isStreaming && !this.activePromptSessions.has(resumeSessionId)) {
            console.warn(`[agent] sendMessage: session ${resumeSessionId} isStreaming 残留，强制复位`);
            if (!await settleSessionIdle(existing.session, ABORT_SETTLEMENT_TIMEOUT_MS)) {
              throw new Error("会话尚未停止，请稍后重试或关闭会话后重新打开");
            }
          }
          this.assertAcceptingWork();
          if (queuedDelivery) this.checkQueuedDelivery(resumeSessionId, queuedDelivery);
          if (coordinated && (!sameSelection(readCache(resumeSessionId) ?? {}, coordinated) ||
              !sameSelection({ provider: existing.session.model?.provider, model: existing.session.model?.id,
                thinkingLevel: existing.session.thinkingLevel }, coordinated))) throw Error("会话设置已变化，请核对后再发送");
          handoff();
          this.launchPrompt(existing.session, resumeSessionId, existing.chatId, message, existing, images, systemPayload, queuedDelivery);
          return { chatId: existing.chatId, sessionId: existing.sessionId };
        }
      }

      // 新会话
      const chatId = `chat-${++this.chatCounter}`;
      const cached = resumeSessionId ? readCache(resumeSessionId) : null;
      const provider = typeof model === "object" ? model.provider : cached?.provider;
      const preferred = typeof model === "object" ? model.model : model ?? cached?.model;
      this.assertAcceptingWork();
      const piModel = await this.getModel(this.store, preferred, provider);
      this.assertAcceptingWork();
      if (!piModel) {
        if (provider) throw new Error("本会话的供应商或模型不可用，请重新选择模型");
        throw new Error(resumeSessionId ? "当前供应商没有可用模型，请在设置里配置" : "未配置 AI 模型，请在设置中配置 API");
      }

      // 新会话用临时 ID（task 工具绑定它），真实 sessionId 在 createPiSession 返回后更新
      const newSessionId = randomUUID();

      // 前端权限模式 → 写入会话缓存：canUseTool 每次调用实时读 readCache(sessionId)。
      // 前端在发首条消息前切的模式写的是 __new_xxx 临时缓存，主进程的 sessionId 是 randomUUID，
      // 读不到 → 新会话首条消息前切的「完全访问」会被忽略（一直按标准跑）。随发送落盘修正。
      if (!isMlin && permissionMode && !(process.platform === "win32" && resumeSessionId && readCache(resumeSessionId)?.permissionMode)) {
        const cacheId = resumeSessionId ?? newSessionId;
        const previousMode = readCache(cacheId)?.permissionMode;
        writeCache(resumeSessionId ?? newSessionId, { permissionMode });
        if (isPermissionModeTightening(previousMode, permissionMode)) {
          await this.revokeElevatedExecution(cacheId);
        }
      }

      if (!isMlin && memoryMode && !resumeSessionId) writeCache(newSessionId, { memoryMode });
      // 创建期间的维护可能清掉尚无SDK日志的临时缓存，保留已接受的初始选择用于真实身份落盘。
      let creationCache = resumeSessionId ? null : readCache(newSessionId);
      const readCreationCache = () => {
        const current = readCache(resumeSessionId ?? newSessionId);
        if(!resumeSessionId && current)creationCache=current;
        return current ?? creationCache;
      };

      // Mlin 工作区走隔离工具集；普通项目维持既有构建逻辑。
      // 聊天模型永不获得 desktop-window 特权审批主体。
      const desktop = origin && origin !== "mobile" ? origin : undefined;
      const mlinPrincipal = () => ({ kind: desktop ? "desktop-tab" as const : "mobile-app" as const });
      const mlinSourceCurrent = () => !!desktop && !desktop.isDestroyed() && !this.shuttingDown;
      const { tools: extraTools, canUseTool, isolatedToolset } = isMlin
        ? {
          tools: [],
          isolatedToolset: await createMlinCoordinationToolset({
            getPrincipal: mlinPrincipal,
            settings: desktop ? this.mlinSettings : undefined,
            isCurrent: mlinSourceCurrent,
            store: this.mlinCoordination?.store,
            projection: this.mlinCoordination?.projection,
          }),
          canUseTool: createMlinIsolatedCanUseTool({
            getPrincipal: mlinPrincipal,
            settings: desktop ? this.mlinSettings : undefined,
            isCurrent: mlinSourceCurrent,
            store: this.mlinCoordination?.store,
            projection: this.mlinCoordination?.projection,
          }),
        }
        : {
          ...(await this.buildExtraTools(
            executionPath,
            resumeSessionId ?? newSessionId,
            chatId,
            { ownerRoot: resolvedPath },
          )),
          isolatedToolset: undefined,
        };

      // 后台 shell 退出 → 结果注入主会话(临时 ID 解析为真实 ID,同 task 委派)
      // 每条 shell 通知都开回合让 Mint 回应:shell 命令是独立工作(无批次关联),
      // 退出通知 = 该工作的最终通知,对应 agent 单任务委派=汇总必回应的原则
      // (命令跑得久,退出时回合已结束;不开回合则 Mint 永远不会读到并回应)
      const shellExitInject = (shell: BackgroundShell): void => {
        const sid = resolveParentSessionId(resumeSessionId ?? newSessionId);
        this.injectSystemMessage(sid, formatShellResult(shell), "shell", { triggerTurn: true });
      };

      // 命令输出出现「需要人操作」信号(授权链接/输入提示) → 立即注入所属会话。
      //
      // triggerTurn 必须为 false：这条只是给用户看的交接，不是命令结果。
      // 开回合会让 Mint 在用户还没点链接时就抢答一轮，且后台命令此刻**仍在运行**，
      // 结果以退出通知为准。用户点完链接命令自己往下走，不需要模型介入。
      const shellHumanActionInject = (command: string, action: HumanAction): void => {
        const sid = resolveParentSessionId(resumeSessionId ?? newSessionId);
        this.injectSystemMessage(sid, formatHumanAction(command, action), "human-action");
      };

      // 会话创建+登记与权限提交共用一把互斥锁（session-permission-gate.withSessionCreationLock）：
      // await loader.reload() 内部「模块 import → 工厂执行」没有可插入检查的同步点，主防线是把
      // 「创建+登记」与「切档提交」串行化——创建期间到达的提交排队到登记之后，
      // schedulePermissionToolRebuild 一定能找到会话安排关闭（waitForIdle 后 killChat，不打断输出），
      // 不再出现「提交落在 reload 中途、既无法撤销已执行的工厂、关闭安排又落空」的窗口。
      // buildSession 内的实时门禁与下方 createWithPermissionGate 是锁失效时的纵深防御。
      const chat = await withSessionCreationLock(async (): Promise<ActiveChat> => {
        this.assertAcceptingWork();
        const createSessionWithMode = async (modeForCreation: string | undefined): Promise<AgentSession> => {
          this.assertAcceptingWork();
          if (resumeSessionId) {
            const sessionFile = await findPiSessionFile(resolvedPath, resumeSessionId);
            this.assertAcceptingWork();
            if (sessionFile) {
              return resumePiSession({
                cwd: executionPath, ownerRoot: resolvedPath,
                agentDir: this.getAgentDir(),
                model: piModel ?? undefined,
                thinkingLevel: thinkingLevel as Parameters<typeof resumePiSession>[0]["thinkingLevel"],
                store: this.store,
                resumeSessionFile: sessionFile,
                systemPrompt: this.buildSystemPrompt(executionPath),
                ...(isMlin
                  ? { isolatedToolset, canUseTool, permissionMode: "readonly" }
                  : {
                    getMemoryReference: prompt => this.memory.reference(this.memoryContext(resumeSessionId, resolvedPath), prompt),
                    extraTools,
                    canUseTool,
                    permissionMode: modeForCreation,
                    sandboxDraftKey,
                    onSandboxPreparation: (sessionId, state, error, preparationId) => {
                      const data = { sessionId, state, error, preparationId };
                      broadcast("agent:sandbox-preparation", data);
                      sandboxStatusToOrigin?.({ ...data, tabId });
                    },
                    getPermissionMode: () => readCache(resolveParentSessionId(resumeSessionId))?.permissionMode,
                    onShellExit: shellExitInject,
                    onShellHumanAction: shellHumanActionInject,
                  }),
                deliveryMode: "conversation",
                executionOwner: resumeSessionId,
                onUiPrompt: (waiting, manager) => this.onExtensionPrompt(resumeSessionId, waiting, manager),
                onExtensionError: (error) => broadcast("pi-extension:error", error),
              });
            }
            if (systemPayload?.customType === continuation.customType) throw new Error("找不到要接续的会话");
            if (readWorkspaceBinding(resolvedPath,resumeSessionId)) throw Error("Workspace conversation not found");
            console.warn(`[agent] resume NOT found: ${resumeSessionId}——将新建会话`);
          }
          return createPiSession({
            cwd: executionPath, ownerRoot: resolvedPath,
            agentDir: this.getAgentDir(),
            model: piModel ?? undefined,
            store: this.store,
            systemPrompt: this.buildSystemPrompt(executionPath),
            ...(isMlin
              ? { isolatedToolset, canUseTool, permissionMode: "readonly" }
              : {
                getMemoryReference: prompt => this.memory.reference(this.memoryContext(newSessionId, resolvedPath), prompt),
                extraTools,
                canUseTool,
                permissionMode: modeForCreation,
                sandboxDraftKey,
                onSandboxPreparation: (sessionId, state, error, preparationId) => {
                  const data = { sessionId, state, error, preparationId };
                  broadcast("agent:sandbox-preparation", data);
                  sandboxStatusToOrigin?.({ ...data, tabId });
                },
                getPermissionMode: () => readCache(resolveParentSessionId(newSessionId))?.permissionMode,
                onShellExit: shellExitInject,
                onShellHumanAction: shellHumanActionInject,
              }),
            deliveryMode: "conversation",
            executionOwner: newSessionId,
            onUiPrompt: (waiting, manager) => this.onExtensionPrompt(newSessionId, waiting, manager),
            onExtensionError: (error) => broadcast("pi-extension:error", error),
          });
        };
        // 创建期间权限收紧的纵深防御（正常时序下提交已被锁推迟到登记之后）：
        // 若锁外路径（或未来回归）让 standard 在创建中生效，登记前复核并按收紧后的模式重建。
        const session: AgentSession = isMlin
          ? await createSessionWithMode("readonly")
          : await createWithPermissionGate<AgentSession>({
            initialMode: readCreationCache()?.permissionMode ?? permissionMode,
            readLiveMode: () => readCreationCache()?.permissionMode,
            create: createSessionWithMode,
            dispose: (stale) => disposePiSession(stale),
            onStale: () => console.warn(`[agent] 会话创建期间权限从完全访问收紧，弃用已建会话重建 ${resumeSessionId ?? newSessionId}`),
          });
        if(this.shuttingDown){await session.abort();await disposePiSession(session);this.assertAcceptingWork();}

        // 手机没有桌面 tab 的首条消息缓存回填。先让 SDK 对齐档位，再和真实会话一起保存。
        if (origin === "mobile") {
          try { this.modelControl.restoreMobileThinking(session, thinkingLevel ?? cached?.thinkingLevel); }
          catch (error) { await disposePiSession(session); throw error; }
        }

        // 注册临时 ID → 真实 ID 映射：task 委派创建时解析,按真实 ID 建子会话目录
        if (!resumeSessionId) {
          registerSessionIdMapping(newSessionId, session.sessionId);
          // 会话缓存迁移：首条消息前 sendMessage 把权限模式/思考等级落盘在临时 key（newSessionId），
          // 而 canUseTool 解析到真实 sid 后、前端补写前读的是真实 key——这里同步迁移，消除竞态窗口
          const tmp = readCreationCache();
          const migrate: Record<string, unknown> = {};
          if (!isMlin && tmp?.permissionMode !== undefined) migrate.permissionMode = tmp.permissionMode;
          if (origin === "mobile") migrate.thinkingLevel = session.thinkingLevel;
          else if (tmp?.thinkingLevel !== undefined) migrate.thinkingLevel = tmp.thinkingLevel;
          if (!isMlin && tmp?.memoryMode !== undefined) migrate.memoryMode = tmp.memoryMode;
          const selected = session.model ?? piModel;
          writeCache(session.sessionId, { ...migrate, model: selected.id, provider: selected.provider });
        }

        const created: ActiveChat = {
          chatId,
          sessionId: resumeSessionId ?? session.sessionId,
          tempSessionId: resumeSessionId ? undefined : newSessionId,
          session,
          abortController: new AbortController(),
          projectPath: resolvedPath, executionPath,
          agentType: undefined,
          // 系统消息(custom payload)作为首条时,用 kind 中文标签作标题——
          // SDK 的 buildSessionInfo 过滤 custom 角色消息,不兜底会显示 "(no messages)"
          firstUserMessage: resumeSessionId || isMlinWorkspace(resolvedPath) ? "" : systemPayload
            ? (SYSTEM_KIND_TITLES[systemPayload.details.kind as string] ?? "系统消息")
            : message,
          assistantUuid: randomUUID(),
          eventBuffer: [],
          compactCount: 0,
          // 会话绑定供应商（缺省用全局当前），供「按模型思考等级」查表
          provider: session.model?.provider,
          currentModel: session.model?.id,
          ...(origin === "mobile" ? { thinkingLevel: session.thinkingLevel } : {}),
        };

        if(firstWorkspaceKey) {
          try{bindWorkspace(resolvedPath,session.sessionId,firstWorkspaceKey,executionPath,null)}catch(error){await disposePiSession(session);throw error}
        }
        this.registerChat(created);
        return created;
      });
      const session = chat.session as AgentSession; // 锁内刚创建并登记，必不为空

      try{
        if (systemPayload?.customType === continuation.customType) {
          await this.ensureSessionModel(chat, typeof model === "object" ? model : undefined);
          syncContinuationTools(session);
        }
        this.assertAcceptingWork();
        if (queuedDelivery) this.checkQueuedDelivery(chat.sessionId, queuedDelivery);
        handoff();
      }
      catch(error){
        try{await this.killChat(chatId);}
        finally{if(!resumeSessionId){deleteCache(newSessionId);if(chat.sessionId!==newSessionId)deleteCache(chat.sessionId);}}
        throw error;
      }

      // 旧版会话可能没有 EM 缓存。以 SDK 从 JSONL 恢复出的真值补建缓存，之后 UI 才能
      // 显示并显式传递会话选择；首次恢复绝不能先用全局默认覆盖这两个值。
      if (resumeSessionId) {
        writeCache(resumeSessionId, {
          ...(session.model ? { model: session.model.id, provider: session.model.provider } : {}),
          thinkingLevel: session.thinkingLevel,
        });
        if (session.model) {
          broadcast("agent:model-changed", { sessionId: resumeSessionId, provider: session.model.provider, model: session.model.id });
        }
        this.broadcastThinkingLevel(chat);
      }

      // 记录 agent 类型
      if (chat.agentType && chat.sessionId) {
        sessionAgentTypes.set(chat.sessionId, chat.agentType);
        saveSessionTypes(sessionAgentTypes);
      }

      // 广播 session_id（前端需要）；projectPath 供前端校验会话归属（旁路 workspace 会话不绑项目空 tab）
      if (chat.sessionId) {
        broadcast("agent:chat-session", {
          chatId, sessionId: chat.sessionId, tabId, projectPath: chat.projectPath,
          ...(origin === "mobile" ? { source: "mobile" } : {}),
        });
      }

      // 手机已在首次登记前同步；恢复会话也已在上方广播实际值。
      if (origin === "mobile") {
        if (!resumeSessionId) this.broadcastThinkingLevel(chat);
      } else if (thinkingLevel) {
        this.applyThinkingLevel(chat, thinkingLevel);
      }

      // 发起第一轮对话
      this.launchPrompt(session, chat.sessionId, chatId, message, chat, images, systemPayload, queuedDelivery);

      return { chatId, sessionId: chat.sessionId };
    } finally {
      this.pendingSends.delete(sending);
      if (resumeSessionId) {
        if (this.startingSessionPromises.get(resumeSessionId) === sending) {
          this.startingSessionPromises.delete(resumeSessionId);
        }
        this.startingSessions.delete(resumeSessionId);
      }
      finishSend();
    }
  }

  findActiveChat(sessionId: string): ActiveChat | undefined {
    for (const [, chat] of this.activeChats) {
      // 双键匹配：task 工具绑定的 EM 临时 ID（tempSessionId）与对外 Pi 真实 ID（sessionId）
      if (chat.sessionId === sessionId || chat.tempSessionId === sessionId) return chat;
    }
    return undefined;
  }

  /** 会话是否有进行中的回合。
   *  判据是 EM 自己的 activePromptSessions 而不是 SDK 的 session.isStreaming——后者在超时中断
   *  等异常路径上会残留 true（见 promptAndBridge/steer 处的残留复位），拿它当运行态会误报。 */
  isSessionRunning(sessionId: string): boolean {
    const chat = this.findActiveChat(sessionId);
    return !!chat && this.activePromptSessions.has(chat.sessionId);
  }

  /** 刷新时一次取回需要立即恢复的会话，后台空闲标签不必逐个读取历史。 */
  getRunningSessionIds(): string[] {
    return [...this.activeChats.values()]
      .filter(chat => this.activePromptSessions.has(chat.sessionId) || chat.session?.isCompacting || chat.waitingForUser)
      .map(chat => chat.sessionId);
  }

  /** 会话状态（IPC agent:chatStatus 与远程快照共用）。
   *  实时从运行态推导，不缓存成字段：缓存字段没有维护点，历史实现里它恒为 "idle"，
   *  远程快照据此判定永远空闲（手机重开会话看不到运行中）。 */
  getChatStatus(sessionId: string): "running" | "idle" {
    return this.isSessionRunning(sessionId) ? "running" : "idle";
  }

  /** 忙碌态查询（渲染层忙碌态兜底的「主进程为准」）：渲染层的 busy 由事件推演，事件丢失或
   *  登记未清时会卡在忙碌态，这里给一个可以随时问的真相源。
   *
   *  - busy 用 isSessionRunning 而不是裸 activePromptSessions.has：前者把 id 归一到 chat.sessionId，
   *    且会话已被回收时判空闲——残留登记配着已回收的会话会让界面永远卡住，正是本兜底要救的场景。
   *  - 压缩计入 busy：自动压缩在回合收尾或下次请求前进行，界面由 compacting 事件置为忙碌态；
   *    不计入的话兜底会在压缩中途把界面误清成空闲，而「停止」按钮仍可取消长压缩
   *    （SDK abort() 内含 abortCompaction）。
   *  - sdkIdle 只用于日志/排查，不参与判定（它的取值语义见 SDK agent-session 的 isIdle：
   *    无运行中回合且无压缩）。 */
  getBusyState(sessionId: string): import("../../shared/agent-status").AgentBusyState {
    const chat = this.findActiveChat(sessionId);
    return {
      busy: this.isSessionRunning(sessionId) || chat?.session?.isCompacting === true,
      running: this.isSessionRunning(sessionId),
      // 会话未加载（无活实例）时取真：主进程没有它的 SDK 会话＝必然空闲。该字段不进判定，取值不影响行为
      sdkIdle: chat?.session?.isIdle ?? true,
      chatId: chat?.chatId,
      compacting: chat?.session?.isCompacting === true,
      waiting: chat?.waitingForUser === true,
      pendingAsks: getPendingAskSnapshots(chat?.sessionId ?? sessionId),
    };
  }

  private bufferEvent(key: string, event: PiChatEvent, eventSequence: number): void {
    this.streamBuffer.push(key, { ...event, eventSequence });
    const chat = this.activeChats.get(key) ?? this.findActiveChat(key);
    if (chat) chat.lastActiveAt = Date.now();
  }

  getBufferedStream(sessionId: string): unknown[] {
    const events: unknown[] = this.streamBuffer.get(sessionId) ?? [];
    this.streamBuffer.delete(sessionId);
    const chat = this.findActiveChat(sessionId);
    if (chat) {
      const chatEvents = this.streamBuffer.get(chat.chatId) ?? [];
      this.streamBuffer.delete(chat.chatId);
      events.push(...chatEvents);
    }
    return events;
  }

  /** 远程终端快照读取：不消费缓冲，避免影响桌面渲染进程恢复。 */
  peekBufferedStream(sessionId: string): unknown[] {
    const events: unknown[] = [...(this.streamBuffer.get(sessionId) ?? [])];
    const chat = this.findActiveChat(sessionId);
    if (chat) events.push(...(this.streamBuffer.get(chat.chatId) ?? []));
    return events;
  }

  async refreshActiveSessionsModel(): Promise<void> {
    return this.modelControl.refreshActiveSessionsModel();
  }

  async getModelThinkingSupport(modelId: string, provider?: string, intrinsic = false): Promise<string[] | null> {
    return this.modelControl.getModelThinkingSupport(modelId, provider, intrinsic);
  }

  getThinkingInfo(sessionId: string): { level?: string; available?: string[] } | null {
    return this.modelControl.getThinkingInfo(sessionId);
  }

  async setModel(sessionId: string, modelName: string, provider?: string, guard?: () => void): Promise<void> {
    if (this.mutatingSessions.has(sessionId)) throw new Error("会话正在处理另一项操作，请稍后重试");
    if (!guard && !this.mlinSettings) return this.modelControl.setModel(sessionId, modelName, provider);
    if (this.startingSessions.has(sessionId) || this.findActiveChat(sessionId)?.session?.isCompacting) {
      throw new Error("会话正在处理另一项操作，请稍后重试");
    }
    this.mutatingSessions.add(sessionId);
    try { await this.modelControl.setModel(sessionId, modelName, provider, guard); }
    finally { this.mutatingSessions.delete(sessionId); }
  }

  async killChat(chatId: string): Promise<void> {
    const closing = this.closingChats.get(chatId);
    if (closing) return closing.promise;
    const chat = this.activeChats.get(chatId);
    if (!chat) return;
    if (this.mutatingSessions.has(chat.sessionId)) throw new Error("会话正在处理另一项操作，请稍后重试");
    this.mutatingSessions.add(chat.sessionId);
    const work = (async () => {
      // Callers may delete the transcript after closing. Only confirm closure once
      // preflight, abort and final SDK writes have actually settled.
      const stopped = await this.abort(chatId, { clearQueue: true });
      if (stopped.stopTimedOut) throw new Error("会话尚未停止，已保留会话，请稍后重试");
      this.unregisterChat(chatId);
      this.cancelReclaim(chat.sessionId);
      releaseSessionMapping(chat.tempSessionId);
      if (chat.session) await disposePiSession(chat.session);
      clearPendingAsks(chat.sessionId);
      // 会话已关，没人再读这份补看缓冲——留着等于把工具结果正文永久压在内存里
      this.streamBuffer.delete(chat.sessionId);
      this.streamBuffer.delete(chatId);
      broadcast("agent:chat-closed", { sessionId: chat.sessionId });
    })().finally(() => {
      this.closingChats.delete(chatId);
      this.mutatingSessions.delete(chat.sessionId);
    });
    this.closingChats.set(chatId, { projectPath: chat.projectPath, promise: work });
    return work;
  }

  /** 按 sessionId 立即结束会话（删除会话前收尾；用户明确操作，不做延迟回收） */
  async killSession(sessionId: string): Promise<void> {
    const chat = this.findActiveChat(sessionId);
    if (chat) await this.killChat(chat.chatId);
  }

  /** 关闭 tab 后的会话回收记录(按 sessionId 防重复) */
  private reclaims = new Map<string, ReturnType<typeof setTimeout>>();
  /** 空闲休眠与低内存压力巡检定时器 */
  private idleSweepTimer?: ReturnType<typeof setInterval>;
  /** 只等待自动休眠，不把用户明确删除的会话重新打开。 */
  private sleepingSessions = new Map<string, Promise<void>>();

  private performanceProfile() {
    return resolvePerformanceProfile(this.store.getPerformanceMode(), os.totalmem());
  }

  private hasPendingWork(chat: ActiveChat): boolean {
    const { sessionId, session } = chat;
    if (this.activePromptSessions.has(sessionId) || chat.promptDone || session?.isStreaming || session?.isCompacting
      || chat.waitingForUser || getPendingAskSnapshots(sessionId).length || this.startingSessions.has(sessionId)
      || this.activationPromises.has(sessionId) || this.mutatingSessions.has(sessionId)
      || this.dispatchingQueueSessions.has(sessionId) || this.chatQueue.has(sessionId)
      || this.pendingQueueGuidance.has(chat) || session?.agent?.hasQueuedMessages()
      || getRunningDelegations(sessionId).length) return true;
    const owned = getOwnedSessionIds(sessionId);
    if (chat.tempSessionId) owned.add(chat.tempSessionId);
    return backgroundShellRegistry.list().some(shell => !!shell.sessionId && owned.has(shell.sessionId));
  }

  private sleepChat(chat: ActiveChat): void {
    const { sessionId } = chat;
    const sleeping = this.killChat(chat.chatId).finally(() => this.sleepingSessions.delete(sessionId));
    this.sleepingSessions.set(sessionId, sleeping);
    void sleeping.catch(error => console.warn(`[agent] 空闲会话释放失败：session=${sessionId}`, error));
  }

  private unregisterChat(chatId: string): void {
    this.activeChats.delete(chatId);
    if (!this.activeChats.size) this.stopIdleSweep();
  }

  private stopIdleSweep(): void {
    clearInterval(this.idleSweepTimer);
    this.idleSweepTimer = undefined;
  }

  private registerChat(chat: ActiveChat): void {
    chat.lastActiveAt = Date.now();
    this.activeChats.set(chat.chatId, chat);
    this.startIdleSweep();
  }

  private startIdleSweep(): void {
    if (this.idleSweepTimer || this.shuttingDown) return;
    this.idleSweepTimer = setInterval(() => {
      if (this.shuttingDown || this.activeChats.size === 0) return;
      const profile = this.performanceProfile();
      const underPressure = os.freemem() < 400 * 1024 * 1024;
      const maxIdleMs = underPressure ? Math.min(profile.sessionIdleSleepMs ?? 60_000, 60_000) : profile.sessionIdleSleepMs;
      if (maxIdleMs === null) return;
      const now = Date.now();
      for (const chat of [...this.activeChats.values()]) {
        if (!chat.session || (chat.lastActiveAt ?? 0) > now - maxIdleMs) continue;
        if (isSessionInUse(chat.sessionId, now - maxIdleMs) || this.hasPendingWork(chat)) continue;
        this.sleepChat(chat);
      }
    }, 15_000);
    this.idleSweepTimer.unref?.();
  }


  /** 关闭标签后按当前性能档位延迟回收；运行中的回合、委派和后台命令完成后才回收。 */
  reclaimChat(sessionId: string): void {
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session || this.shuttingDown) return;
    if (this.reclaims.has(sessionId)) return;
    const delayMs = this.performanceProfile().sessionReclaimDelayMs;
    const timer = setTimeout(() => this.finishReclaim(sessionId), delayMs);
    this.reclaims.set(sessionId, timer);
  }

  cancelReclaim(sessionId: string): void {
    const t = this.reclaims.get(sessionId);
    if (t) {
      clearTimeout(t);
      this.reclaims.delete(sessionId);
    }
  }

  private finishReclaim(sessionId: string): void {
    this.cancelReclaim(sessionId);
    const chat = this.findActiveChat(sessionId);
    if (!chat) return;
    if (isSessionOpenElsewhere(sessionId)) {
      // 其他桌面窗口仍打开时交回空闲巡检，最终关页会再次登记。手机租约到期没有关页事件。
      if (desktopAudience(sessionId).size) return;
      this.reclaims.set(sessionId, setTimeout(() => this.finishReclaim(sessionId), 30_000));
      return;
    }
    if (this.hasPendingWork(chat)) {
      this.reclaims.set(sessionId, setTimeout(() => this.finishReclaim(sessionId), 5_000));
      return;
    }
    this.sleepChat(chat);
  }

  onSessionRenamed(sessionId: string): void {
    const chat = this.findActiveChat(sessionId);
    if (chat) chat.firstUserMessage = "";
  }

  /** 获取会话统计（token 消耗、费用等）——活跃会话走内存，磁盘会话直接读 JSONL */
  async getSessionStats(sessionId: string, projectPath?: string): Promise<Record<string, unknown> | null> {
    return this.usageStats.getSessionStats(sessionId, projectPath);
  }


  // ── Pi 原生支持的操作 ─────────────────────────────

  /** 注入引导消息（中断当前回合并插话） */
  /** 停止委派中的单个任务(ProcessBar 点击停止) */
  async stopDelegationTask(delegationId: string, taskIndex: number): Promise<void> {
    // 来源记 user：此入口来自前端按钮(渲染层点停止 → IPC),停止通知文案按此显示「已由用户中止」
    abortTask(delegationId, taskIndex, "user");
    broadcast("agent:delegation-count", getRunningSummary());
  }

  /**
   * 刷新/重连后委派快照(agent:delegations IPC)：返回某会话名下运行中委派的完整状态(含任务行)。
   *
   * 渲染层刷新(Cmd+R)后委派卡片状态随事件流丢失,主进程任务仍在跑——渲染层启动时
   * 拉此快照播种缺失卡片。委派记录没有 chatId(只有 parentSessionId/tempParentSessionId),
   * 而委派事件按 chatId 过滤 → join activeChats 反查 chatId 一并返回:播种后渲染层凭它
   * 绑定 chatId 门卫,后续委派进度事件才能恢复实时更新(否则刷新后卡片成静态快照)。
   * 只含运行中的委派:已完成/中止的走「结果注入会话历史」,前端按 delegation-count 对账清除残留。
   */
  getRunningDelegationsSnapshot(sessionId: string): RunningDelegationSnapshotItem[] {
    const records = getRunningDelegations(sessionId);
    if (records.length === 0) return [];
    // join activeChats 反查 chatId(sessionId 双键匹配,与 findActiveChat 一致)
    let chatId: string | undefined;
    for (const [, chat] of this.activeChats) {
      if (chat.sessionId === sessionId || chat.tempSessionId === sessionId) {
        chatId = chat.chatId;
        break;
      }
    }
    return records.map((r) => ({
      delegationId: r.delegationId,
      chatId,
      startedAt: r.startedAt,
      tasks: r.tasks.map((t, i) => ({
        index: i,
        agent: t.agent || "coder",
        task: t.task,
        // 标题回退与 delegation-init 广播一致(播种与实时初始化构建同款任务行)
        title: t.title || (t.task.split("\n")[0] ?? "").replace(/^##\s*任务[:：]\s*/, "").slice(0, 60),
        description: t.description,
        prompt: t.prompt,
        waitingFor: r.taskWaits[i],
        status: r.taskStatuses[i] ?? ("pending" as TaskStatus),
      })),
    }));
  }

  /** 运行面板「让 Mint 修复」：找该项目最近注册的 Mint 主会话并注入修复请求（无匹配会话返回 false）。
   *  失败归因交给 Mint（判断类逻辑留模型）——按钮只负责把错误上下文送达对话 */
  steerProjectRepair(projectPath: string, text: string): boolean {
    let target: ActiveChat | undefined;
    for (const [, chat] of this.activeChats) {
      if (chat.projectPath !== projectPath) continue;
      if (chat.agentType && chat.agentType !== "mint") continue;
      target = chat; // Map 插入序迭代，最后一个匹配 = 最近创建
    }
    if (!target) return false;
    this.steer(target.sessionId, text).catch((e) => console.error("[agent] repair steer failed:", e));
    return true;
  }

  async steer(sessionId: string, text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>): Promise<void> {
    // 若队列自动发送或新回合启动正在准备中，先等它完成 launchPrompt，避免抢占并挤掉在途消息
    await this.waitForSessionStart(sessionId);
    // 插话 = 软打断：Mint 响应新消息,运行中的子 Agent 继续后台执行（对齐 cc 实测行为）
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session) return;
    if (this.closingChats.has(chat.chatId)) throw new Error("会话正在关闭，请稍后重试");
    if (chat.abortController.signal.aborted && this.pendingQueueGuidance.has(chat)) {
      throw new Error("上一轮仍未结束，请稍后重试");
    }
    // 会话实际空闲时 steer 只入队不落盘(Pi agent core 的 steering 队列仅在回合循环内消费,
    // 空闲入队永不投递→"消息发出去了但 SDK 没落盘没响应")→ 改走正常发送路径
    if (!chat.session.isStreaming) {
      if (!this.activePromptSessions.has(sessionId)) {
        this.launchPrompt(chat.session, chat.sessionId, chat.chatId, text, chat, images);
        return;
      }
      // 回合刚启动（preflight）或刚收尾（finally）：等待收尾确认，绝不与 activePromptSessions 并发 launchPrompt
      await Promise.race([chat.promptDone ?? Promise.resolve(), new Promise(resolve => setTimeout(resolve, 50))]);
      if (!this.activePromptSessions.has(sessionId) && !chat.session.isStreaming) {
        this.launchPrompt(chat.session, chat.sessionId, chat.chatId, text, chat, images);
        return;
      }
    }
    // isStreaming=true 但 EM 无进行中回合 → SDK 残留（如超时中断后 isStreaming 未复位，
    // 实际回合已死）→ 强制 abort 复位，再走正常发送，避免消息入队永不消费
    if (!this.activePromptSessions.has(sessionId)) {
      console.warn(`[agent] steer: session ${sessionId} isStreaming 残留(无进行中回合)，强制复位`);
      if (!await settleSessionIdle(chat.session, ABORT_SETTLEMENT_TIMEOUT_MS)) {
        throw new Error("会话尚未停止，请稍后重试或关闭会话后重新打开");
      }
      this.launchPrompt(chat.session, chat.sessionId, chat.chatId, text, chat, images);
      return;
    }
    await this.steerDuringPrompt(chat.session, text, images);
  }

  private async steerDuringPrompt(session: AgentSession, text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>): Promise<void> {
    try {
      await session.steer(text, images as any);
    } finally {
      // Desktop and remote callers publish their steer receipt after this returns.
      this.promptBridge.flushBeforeExternalEvent(session);
    }
  }

  /**
   * 注入系统消息（委派完成/后台 shell 通知）
   * **唯一落盘入口——用前先自问：这份内容在会话里还有别的载体吗？**
   *   有（如摘要已在 compaction 条目里）→ 不该走这里：去让显示层渲染那条已有记录，
   *   否则同一份内容会存两遍，每轮请求都多带一遍（用户明确要求：不重复落盘）。
   *   没有（委派/后台命令结果只以事件形式存在）→ 才注入。
   * 默认 triggerTurn: false——立即落盘 + 立即 message_start/end 事件,不开回合。
   * 通知独立即时显示(按完成时序),不等待回合、不挂靠消息;Mint 回合由
   * 后续消息/活动驱动,通知已在上下文中自然读到。
   * opts.triggerTurn: true 用于委派收尾的汇总通知——开回合让 Mint 自动响应总结
   * (最后一条通知,无后续排队;委派过程通知保持 false 即时显示不打断)。
   */
  injectSystemMessage(sessionId: string, text: string, kind: SystemMessageKind = "delegation", opts?: { triggerTurn?: boolean }): void {
    if(this.shuttingDown)return;
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session || this.closingChats.has(chat.chatId)) return;
    // content 保留 [系统消息] 前缀(模型侧识别);结构身份走 customType/kind(JSONL/事件/前端)
    // 第二段按 kind 取标签——非委派消息不该顶着「Agent执行结果」抬头(单一来源见 SYSTEM_MESSAGE_LABELS)
    const payload = systemMessage(kind, `[系统消息]-[${SYSTEM_MESSAGE_LABELS[kind]}]\n${text}`, { startsExecution: false });
    if (opts?.triggerTurn) {
      if (this.activePromptSessions.has(chat.sessionId)) {
        if (chat.session.isStreaming) {
          // The existing bridge owns this run; SDK queues the message into that same run.
          void chat.session.sendCustomMessage(payload, { triggerTurn: true }).catch(e => {
            console.error("[agent] queued system message failed:", e);
          });
        } else {
          // Settlement/title work may still own the prompt registration. Start the next
          // bridge only after its finally block releases it, avoiding two owners of one run.
          const signal = chat.abortController.signal;
          void chat.promptDone?.then(() => {
            if (!signal.aborted && this.findActiveChat(sessionId) === chat) this.injectSystemMessage(sessionId, text, kind, opts);
          });
        }
      } else {
        this.launchPrompt(chat.session, chat.sessionId, chat.chatId, "", chat, undefined, payload);
      }
      return;
    }
    // 一次性事件桥:sendCustomMessage 的 message_start/end 事件同步触发,
    // 广播到前端(custom_event);无回合,广播完即退订
    const unsub = chat.session.subscribe((event: AgentSessionEvent) => {
      try {
        bridgeSessionEvents(event, {
          onEvent: (ev) => {
            // 不开回合的通知注入（triggerTurn:false）：过滤回合边界事件——
            // SDK 对 custom 消息也 emit turn_start，前端收到会 setBusy 且无 turn_end 清除
            // （custom 注入无真实回合），导致状态栏残留「正在请求」。通知只需 custom_event 气泡
            if (!opts?.triggerTurn && (ev.type === "turn_start" || ev.type === "turn_end")) return;
            ev.sessionId = sessionId;
            ev.chatId = chat.chatId;
            const sent = broadcastEvent("agent:stream", ev);
            this.bufferEvent(sessionId, ev, sent.sequence);
          },
          getSession: () => chat.session,
          setPendingResult: () => {},
        });
      } catch (e) {
        console.error("[agent] system message bridge error:", e);
      }
    });
    chat.session.sendCustomMessage(payload, opts?.triggerTurn ? { triggerTurn: true } : undefined).catch((e) => {
      console.error("[agent] sendCustomMessage failed:", (e as Error).message);
    }).finally(() => unsub());
  }

  /** 注入跟进消息（当前回合结束后发送） */
  async followUp(sessionId: string, text: string): Promise<void> {
    const chat = this.findActiveChat(sessionId);
    await chat?.session?.followUp(text);
  }

  getChatQueue(sessionId: string) {
    return this.chatQueue.list(sessionId);
  }

  private publishChatQueue(sessionId: string, failed = false): void {
    broadcastDesktop("agent:chat-queue", { sessionId, items: this.getChatQueue(sessionId), failed });
  }

  enqueueChatMessage(sessionId: string, message: ChatQueueSubmission, id?: string): boolean {
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session || this.shuttingDown || this.closingChats.has(chat.chatId)
      || chat.abortController.signal.aborted || this.isRemovingProject(chat.projectPath)) return false;
    this.chatQueue.add(chat.sessionId, chat.projectPath, message, id);
    this.publishChatQueue(chat.sessionId);
    // The renderer may have submitted just as the old run settled.
    if (!chat.promptDone && !this.activePromptSessions.has(chat.sessionId)) this.advanceChatQueue(chat.sessionId);
    return true;
  }

  async actOnQueuedMessage(sessionId: string, id: string, action: ChatQueueAction): Promise<ChatQueueDraft | boolean> {
    if (action === "guide") {
      const item = this.chatQueue.reserve(sessionId, id);
      return item ? this.dispatchQueuedMessage(sessionId, item, true) : false;
    }
    const item = this.chatQueue.take(sessionId, id);
    if (!item) return false;
    this.publishChatQueue(sessionId);
    return action === "edit" ? { text: item.text, attaches: item.attaches } : true;
  }

  private advanceChatQueue(sessionId: string): void {
    if (this.shuttingDown) return;
    const item = this.chatQueue.reserve(sessionId);
    if (item) void this.dispatchQueuedMessage(sessionId, item, false);
  }

  private settleChatQueueAfterPrompt(chat: ActiveChat, completed: boolean): void {
    const undelivered = this.queuedPrompts.get(chat);
    if (undelivered) {
      this.queuedPrompts.delete(chat);
      if (this.chatQueue.settle(chat.sessionId, undelivered, false)) {
        this.publishChatQueue(chat.sessionId, true);
        return;
      }
    }
    const submitting = this.pendingQueueGuidance.get(chat);
    if (submitting) {
      // 扩展仍在处理输入时，等 SDK 确认是否接纳插话，再检查队列归属。
      const settle = () => {
        if (!chat.promptDone) this.settleChatQueueAfterPrompt(chat, completed);
      };
      void submitting.then(settle, settle);
      return;
    }
    const guided = this.guidedDrafts.get(chat);
    if (guided) {
      // SDK 仍持有消息时不能重发，否则下一轮可能收到两份。
      if (guided.message && chat.session?.agent.hasQueuedMessages()) return;
      this.guidedDrafts.delete(chat);
      if (this.chatQueue.settle(chat.sessionId, guided.item, false)) {
        this.publishChatQueue(chat.sessionId, true);
        return;
      }
    }
    if (completed && !chat.abortController.signal.aborted) this.advanceChatQueue(chat.sessionId);
  }

  private checkQueuedDelivery(sessionId: string | null, item: QueuedChatMessage): void {
    if (!sessionId || !this.chatQueue.owns(sessionId, item)) throw new Error("待发消息已移出队列");
  }

  private confirmGuidedDelivery(chat: ActiveChat, entry: SessionMessageEntry): boolean {
    const guided = this.guidedDrafts.get(chat);
    if (!guided?.message || guided.message !== entry.message) return false;
    this.guidedDrafts.delete(chat);
    return this.publishQueuedDelivery(chat, guided.item, entry.id);
  }

  private publishQueuedDelivery(chat: ActiveChat, item: QueuedChatMessage, entryId?: string): boolean {
    if (!this.chatQueue.settle(chat.sessionId, item, true)) return false;
    const { sessionId, chatId } = chat;
    const details = { messageId: item.id, queuedDraft: { attaches: item.attaches } };
    const event = {
      type: "user_message", sessionId, chatId, entryId, text: item.text.trim(), timestamp: Date.now(),
      details: { ...details, queuedDraft: { attaches: item.attaches.map(({ dataUrl: _dataUrl, ...file }) => file) } },
    };
    broadcastEvent("agent:stream", event, { ...event, details });
    this.publishChatQueue(sessionId);
    return true;
  }

  private dispatchQueuedMessage(sessionId: string, item: QueuedChatMessage, guide: boolean): Promise<boolean> {
    const task = this.runDispatchQueuedMessage(sessionId, item, guide);
    if (!guide) {
      this.dispatchingQueueSessions.set(sessionId, task);
      void task.finally(() => {
        if (this.dispatchingQueueSessions.get(sessionId) === task) {
          this.dispatchingQueueSessions.delete(sessionId);
        }
      });
    }
    return task;
  }

  private async runDispatchQueuedMessage(sessionId: string, item: QueuedChatMessage, guide: boolean): Promise<boolean> {
    this.publishChatQueue(sessionId);
    try {
      await waitForSessionPermissionTransition(sessionId);
      this.assertAcceptingWork();
      this.checkQueuedDelivery(sessionId, item);
      const chat = this.findActiveChat(sessionId);
      if (!chat || chat.projectPath !== item.projectPath || this.closingChats.has(chat.chatId)) {
        throw new Error("待发消息所属的会话已关闭");
      }
      if (guide && chat.session?.isStreaming && this.activePromptSessions.has(sessionId)) {
        const controller = chat.abortController;
        if (controller.signal.aborted) throw new Error("当前回合正在停止");
        const session = chat.session;
        const guided: { item: QueuedChatMessage; message?: UserMessage } = { item };
        this.guidedDrafts.set(chat, guided);
        const guidance = steerWithReceipt(session, item.prompt, item.images, message => { guided.message = message; }).finally(() => {
          // SDK 输入钩子可能在停止后才返回。清掉迟到的插话，再允许新回合启动。
          if (controller.signal.aborted && chat.abortController === controller && !this.chatQueue.owns(sessionId, item)) {
            session.clearQueue();
          }
          this.pendingQueueGuidance.delete(chat);
        });
        this.pendingQueueGuidance.set(chat, guidance);
        try {
          const disposition = await guidance;
          if (disposition === "handled" && this.guidedDrafts.get(chat) === guided) {
            this.guidedDrafts.delete(chat);
            if (this.chatQueue.settle(sessionId, item, true)) this.publishChatQueue(sessionId);
          }
          return !controller.signal.aborted;
        } catch (error) {
          if (this.guidedDrafts.get(chat) === guided) this.guidedDrafts.delete(chat);
          throw error;
        }
      }
      await this.sendMessage(
        item.projectPath, item.prompt, sessionId, undefined, undefined, undefined, item.images,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, item,
      );
      const nextChat = this.findActiveChat(sessionId);
      if (this.chatQueue.owns(sessionId, item) && (!nextChat || this.queuedPrompts.get(nextChat) !== item)) {
        // 手动发送抢先占用了新回合 → 退回队列，等待本轮结束后再自动发送
        if (this.chatQueue.settle(sessionId, item, false)) this.publishChatQueue(sessionId, false);
        return false;
      }
      return true;
    } catch (error) {
      if (this.chatQueue.settle(sessionId, item, false)) {
        console.warn("[agent] 待发消息投递失败:", error);
        this.publishChatQueue(sessionId, true);
      }
      return false;
    }
  }

  /** 按需恢复会话为活跃 chat（重启后未发过消息的会话不在 activeChats——压缩/撤回等操作需要）。
   *  最小恢复：只加载历史 + 模型，不注入工具/系统提示、不发起对话；返回 chatId。 */
  async activateSession(sessionId: string, projectPath: string): Promise<string | null> {
    const sleeping = this.sleepingSessions.get(sessionId);
    if (sleeping) await sleeping;
    this.assertAcceptingWork(projectPath);
    const existing = this.findActiveChat(sessionId);
    if (existing?.session) return existing.chatId;
    if (this.startingSessions.has(sessionId)) return null; // 完整会话正在启动，不能并行创建最小实例
    const pending = this.activationPromises.get(sessionId);
    if (pending) return pending.promise;
    const activation = this.activateSessionInner(sessionId, projectPath);
    const operation = { projectPath, promise: activation };
    this.activationPromises.set(sessionId, operation);
    try {
      return await activation;
    } finally {
      if (this.activationPromises.get(sessionId) === operation) this.activationPromises.delete(sessionId);
    }
  }

  private async activateSessionInner(sessionId: string, projectPath: string): Promise<string | null> {
    const sessionFile = await findPiSessionFile(projectPath, sessionId);
    this.assertAcceptingWork();
    if (!sessionFile) {
      console.warn(`[agent] 按需激活失败:未找到会话 ${sessionId}（${projectPath}）`);
      return null;
    }
    const cached = readCache(sessionId);
    const piModel = await this.getModel(this.store, cached?.model, cached?.provider);
    this.assertAcceptingWork();
    // 历史编辑操作（撤回/移出上下文）不应因原供应商已删除而无法打开会话。
    // SDK 的 summarize:false 树导航可在无模型会话上运行；真正重发时再由 sendMessage 校验模型。
    const executionPath=await resolveSessionWorkspacePath(projectPath,sessionId);
    this.assertAcceptingWork(executionPath);
    const isMlin = isMlinWorkspace(projectPath) || isMlinWorkspace(executionPath);
    const session = await resumePiSession({
      cwd: executionPath, ownerRoot: projectPath,
      agentDir: this.getAgentDir(),
      model: piModel ?? undefined,
      store: this.store,
      resumeSessionFile: sessionFile,
      deliveryMode: "conversation",
      permissionMode: isMlin ? "readonly" : "standard",
      ...(isMlin ? { isolatedToolset: [], canUseTool: createMlinIsolatedCanUseTool() } : {}),
      onExtensionError: (error) => broadcast("pi-extension:error", error),
    });
    if (this.shuttingDown) {
      try { await session.abort(); }
      finally { await disposePiSession(session); }
      this.assertAcceptingWork();
    }
    const chat: ActiveChat = {
      chatId: `chat-${++this.chatCounter}`,
      sessionId,
      session,
      minimal: true, executionPath,
      abortController: new AbortController(),
      projectPath,
      currentModel: cached?.model,
      provider: cached?.provider,
      firstUserMessage: "",
      assistantUuid: randomUUID(),
      eventBuffer: [],
      compactCount: 0,
    };
    this.registerChat(chat);
    console.log(`[agent] 按需激活会话 ${sessionId} → ${chat.chatId}`);
    return chat.chatId;
  }

  /** 手动压缩上下文（详情面板按钮） */
  async compact(sessionId: string): Promise<void> {
    return this.contextEditing.compact(sessionId);
  }

  /** 切换思考级别 */
  setThinkingLevel(sessionId: string, level: string): void {
    if (this.mlinApplying.has(sessionId)) throw Error("会话正在切换模型");
    return this.modelControl.setThinkingLevel(sessionId, level);
  }

  /** 循环切换模型 */
  async cycleModel(sessionId: string, direction: "forward" | "backward" = "forward"): Promise<void> {
    if (this.mlinApplying.has(sessionId)) throw Error("会话正在切换模型");
    return this.modelControl.cycleModel(sessionId, direction);
  }

  refreshPermissionTools(sessionId: string): void {
    const session = this.findActiveChat(sessionId)?.session;
    if (!session) return;
    // A failed SDK prompt rebuild must not prevent revocation of old execution contexts.
    try { syncPermissionTools(session); }
    catch (error) {
      this.schedulePermissionToolRebuild(sessionId);
      console.error("[agent] 权限切换后刷新工具失败，将重建会话", error);
    }
  }

  /** 判断会话是否归属 Mlin 隔离工作区。 */
  isMlinSession(sessionId: string): boolean {
    const chat = this.findActiveChat(sessionId);
    if (!chat) return false;
    return isMlinWorkspace(chat.projectPath) || (!!chat.executionPath && isMlinWorkspace(chat.executionPath));
  }

  /** 运行时切换活跃工具集（Mlin 隔离会话严禁越出窄白名单）。 */
  setActiveTools(sessionId: string, toolNames: string[]): void {
    const chat = this.findActiveChat(sessionId);
    if (this.isMlinSession(sessionId)) {
      if (toolNames.some(name => !isMlinToolAllowed(name))) {
        throw new Error("Mlin 隔离会话禁止启用非白名单工具");
      }
    }
    chat?.session?.setActiveToolsByName(toolNames);
  }

  /** 只读会话创建时不会连接 MCP；放宽后在下一条消息前重建会话工具集。 */
  sendScheduledMessage(projectPath: string, message: string, sessionId: string): Promise<{ chatId: string; sessionId: string }> {
    return this.sendMessage(projectPath, message, sessionId, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
  }

  scheduleWebToolRebuild(): void {
    for (const chat of this.activeChats.values()) chat.rebuildToolsOnNextMessage = true;
  }

  schedulePermissionToolRebuild(sessionId: string, closeWhenIdle = false): void {
    const chat = this.findActiveChat(sessionId);
    if (!chat) return;
    chat.rebuildToolsOnNextMessage = true;
    if (closeWhenIdle && chat.session) {
      const session = chat.session;
      void session.waitForIdle().then(async () => {
        if (this.findActiveChat(sessionId)?.session === session && normalizePermissionMode(readCache(sessionId)?.permissionMode) !== "full") {
          await this.killChat(chat.chatId);
        }
      }).catch((error) => console.error("[agent] 扩展权限切换后关闭会话失败:", error));
    }
  }

  private isRemovingProject(directory: string): boolean {
    return [...this.removingProjects].some(matches => matches(directory));
  }

  private assertAcceptingWork(projectPath?: string): void {
    if (this.shuttingDown) throw new Error("应用正在退出，无法启动新任务");
    if (projectPath && this.isRemovingProject(projectPath)) throw new Error(t("messages.projectRemovalInProgress"));
  }

  hasProjectWork(matches: (directory: string) => boolean): boolean {
    return [...this.activeChats.values()].some(chat => matches(chat.projectPath)||!!chat.executionPath&&matches(chat.executionPath))
      || this.hasRunningProjectWork(matches);
  }

  hasRunningProjectWork(matches: (directory: string) => boolean): boolean {
    return this.shuttingDown
      || [...this.activeRuns.values()].some(run => matches(run.projectPath))
      || [...this.pendingSends.values()].some(item=>matches(item.owner)||matches(item.execution))
      || hasRunningProjectDelegations(matches)
      || backgroundShellRegistry.list().some(shell => matches(path.dirname(path.dirname(path.dirname(shell.logPath)))))
      || [...this.activeChats.values()].some(chat => (matches(chat.projectPath)||!!chat.executionPath&&matches(chat.executionPath)) && (
        this.activePromptSessions.has(chat.sessionId) || !!chat.promptDone || !!chat.session?.isCompacting
        || (this.mutatingSessions.has(chat.sessionId) && !this.closingChats.has(chat.chatId))
        || this.dispatchingQueueSessions.has(chat.sessionId) || this.pendingQueueGuidance.has(chat)
      ));
  }

  reserveProjectRemoval(matches: (directory: string) => boolean): () => void {
    this.removingProjects.add(matches);
    return () => { this.removingProjects.delete(matches); };
  }

  async releaseIdleProjectChats(matches: (directory: string) => boolean): Promise<void> {
    const activations = [...this.activationPromises.values()].filter(item => matches(item.projectPath));
    await Promise.allSettled(activations.map(item => item.promise));
    if (this.hasRunningProjectWork(matches)) throw new Error(t("messages.projectTrashBusy"));

    const closes = [...this.closingChats.values()].filter(item => matches(item.projectPath)).map(item => item.promise);
    for (const chat of this.activeChats.values()) {
      if ((matches(chat.projectPath)||!!chat.executionPath&&matches(chat.executionPath)) && !this.closingChats.has(chat.chatId)) closes.push(this.killChat(chat.chatId));
    }
    const results = await Promise.allSettled(closes);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shuttingDown = true;
    this.stopIdleSweep();
    // 取消监听器可能同步重入shutdown，先发布同一个退出Promise。
    let resolve!: () => void, reject!: (error: unknown) => void;
    this.shutdownPromise = new Promise<void>((done, failed) => { resolve = done; reject = failed; });
    void this.finishShutdown().then(resolve,reject);
    return this.shutdownPromise;
  }

  private async finishShutdown(): Promise<void> {
    const closing: Promise<void>[] = [];
    const parents = new Set([...this.activeChats.values()].map(chat => chat.sessionId));
    // 父会话可能已离开activeChats，但它委派的任务仍在运行。
    for (const task of getRunningSummary().tasks) if (task.sessionId) parents.add(task.sessionId);
    for (const parent of parents) {
      const records = getRunningDelegations(parent);
      abortDelegations(parent);
      for (const record of records) closing.push(record.completion.then(() => undefined));
    }
    // 休眠可能已发出中止请求，退出时只等待同一份释放操作。
    for (const item of this.closingChats.values()) closing.push(item.promise);
    for (const [id, chat] of this.activeChats) {
      if (this.closingChats.has(id)) continue;
      this.chatQueue.clear(chat.sessionId);
      this.guidedDrafts.delete(chat);
      chat.session?.clearQueue?.();
      chat.abortController.abort();
      if (chat.session) {
        const session = chat.session, aborted = session.abort();
        const guidance = this.pendingQueueGuidance.get(chat);
        closing.push(Promise.all([aborted, chat.promptDone, guidance?.catch(() => undefined)]).then(() => disposePiSession(session)));
      }
      clearPendingAsks(chat.sessionId);
      broadcast("agent:exit", { runId: id, sessionId: chat.sessionId, code: -1 });
    }
    for (const timer of this.reclaims?.values() ?? []) clearTimeout(timer);
    this.reclaims?.clear();
    this.activeChats.clear();
    for (const [id, run] of this.activeRuns) {
      run.abortController.abort();
      if (run.session) {
        const session = run.session, aborted = run.abortDone = session.abort();
        closing.push(run.completion
          ? Promise.all([aborted, run.completion]).then(() => undefined)
          : aborted.then(() => disposePiSession(session)));
      } else if (run.completion) closing.push(run.completion);
      broadcast("agent:exit", { runId: id, code: -1 });
    }
    this.activeRuns.clear();
    this.streamBuffer.clear();
    // 清理全部后台 shell 进程(杀进程树,防孤儿进程)
    backgroundShellRegistry.stopAll();
    closing.push(...this.pendingSends.keys());
    closing.push(...this.sleepingSessions.values());
    // 激活请求自行向调用方报告失败；退出只等待其停止创建和释放迟到实例。
    closing.push(Promise.allSettled([...this.activationPromises.values()].map(item => item.promise)).then(() => undefined));
    if (this.memory) closing.push(this.memory.close());
    await Promise.all(closing);
  }
}
