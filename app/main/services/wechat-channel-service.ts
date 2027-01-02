/**
 * 微信 ClawBot 通道服务：扫码登录 → 长轮询收消息 → 交给 Agent → 回复。
 *
 * ## 边界
 *
 * - **只做私聊**。官方 `capabilities.chatTypes = ["direct"]`，群聊在服务端就被禁用；
 *   收到 `group_id` 非空的消息直接丢弃并在日志留痕，不做「猜字段」式支持。
 * - **不做主动推送**。`context_token` 只能从入站消息获得；缓存后可用于同会话后续发送，
 *   但用户从未说话时不会凭空建立会话（`-2 prepare failed` 即代表此状态）。
 * - **协议层可以整块替换**：本文件只依赖 `wechat-ilink/*` 与注入的 `agentService`，
 *   不 import 任何 Electron API，因此可在 vitest 里直接构造。
 *
 * ## 与 AgentService 的耦合方式
 *
 * 不直接读 `agent:stream` 事件（那是给界面用的广播），而是订阅 `appEventBus`——
 * 与手机远程终端同一条权威事件源，且不依赖 BrowserWindow 是否存在。
 */

import { createHash } from "node:crypto";
import { appEventBus, type AppEvent } from "./app-event-bus";
import type { AgentService } from "./agent-service";
import type { MlinWechatNotice, MlinWechatNoticeResult, MlinWechatTarget } from "../../shared/mlin";
import { normalizePermissionMode, type PermissionMode } from "./permission/execution-context";
import { classifyFetchError, ILinkClient, ILinkHttpError, isStaleSessionRet } from "./wechat-ilink/client";
import { fetchTrace, type FetchTrace } from "./system-proxy";
import {
  advanceCursor,
  contentFingerprint,
  createDedupState,
  extractInboundText,
  isDuplicateMessage,
  isInboundUserMessage,
  peerIdOf,
  quotedPrefix,
  serializeDedupState,
  splitForWechat,
  toWechatText,
  type DedupState,
} from "./wechat-ilink/message";
import {
  contextTokenKey,
  loadContextTokens,
  loadCredentials,
  loadSeenMessages,
  loadSyncBuf,
  saveContextTokens,
  saveSeenMessages,
  saveSyncBuf,
} from "./wechat-ilink/store";
import {
  CONFIG_TIMEOUT_MS,
  EP_GET_CONFIG,
  EP_SEND_MESSAGE,
  EP_SEND_TYPING,
  ITEM_TEXT,
  LONG_POLL_TIMEOUT_MS,
  MESSAGE_STATE_FINISH,
  MESSAGE_TYPE_BOT,
  RATE_LIMIT_ERRCODE,
  SESSION_EXPIRED_ERRCODE,
  TYPING_STATUS_START,
  TYPING_STATUS_STOP,
  type ILinkCredentials,
  type ILinkGetConfigResponse,
  type ILinkGetUpdatesResponse,
  type ILinkSendMessageResponse,
} from "./wechat-ilink/types";

/** 单条微信消息最长文本；超过则切块发送（微信侧过长会被拒，且刷屏体验差）。 */
const MAX_MESSAGE_LENGTH = 2_000;
/** 连续失败达到该次数后拉长退避。 */
const MAX_CONSECUTIVE_FAILURES = 3;
const RETRY_DELAY_MS = 2_000;
const BACKOFF_DELAY_MS = 30_000;
/** typing_ticket 缓存时长；过期后重新 getconfig（比官方 24h 激进，更安全）。 */
const TYPING_TICKET_TTL_MS = 600_000;
/** 等待 Agent 回合结束的兜底上限，防止回合卡死时通道永久占用。 */
const TURN_TIMEOUT_MS = 10 * 60_000;
/** 普通定时任务唯一允许发送的两类固定状态，不含任何任务或运行数据。 */
const SCHEDULED_NOTICES: Record<MlinWechatNotice, string> = {
  completed: "【Mlin 定时提醒】\n定时任务已完成。\n这是固定状态通知，不包含任务名称、指令、运行结果或回复内容。",
  failed: "【Mlin 定时提醒】\n定时任务未能完成。\n这是固定状态通知，不包含任务名称、指令、失败原因或运行输出。",
};

export type WechatChannelStatus = {
  /** 是否已登录（内存中存在运行中的账号）。 */
  connected: boolean;
  accountId: string | null;
  /** 是否有已保存的凭证（即便未连接）。 */
  hasCredentials: boolean;
  running: boolean;
  /** 最近一次错误，供界面显示。 */
  lastError: string | null;
  /** 最近一次成功收到消息的时间。 */
  lastInboundAt: number | null;
};

export interface WechatChannelDeps {
  agentService: AgentService;
  /** 项目路径：固定指向 Mlin 助理专属工作区目录。 */
  resolveProjectPath: () => string | null;
  /** 获取 Mlin 当前绑定的持久主会话 ID（用于连续多轮对话）。 */
  resolvePrimarySessionId?: () => string | null;
  /** 当首次创建会话、会话重建或用户发 /new 重置时，回写 Mlin 主会话绑定。 */
  onPrimarySessionBound?: (sessionId: string | null) => void;
  /** 用户消息派发给 Agent 后回调，用于向桌面端广播 `user_message` 实现双端实时同步。 */
  onUserMessageDispatched?: (payload: { sessionId: string; chatId: string; text: string; source?: "mobile" }) => void;
  /** 获取助理显示名（默认 Mlin）。 */
  resolveAssistantName?: () => string;
  /** 获取已启用的定时任务数量（供 /status 指令展示）。 */
  resolveScheduleCount?: () => number;
  /** 权限模式：沿用桌面端的会话默认权限，避免微信端越权。 */
  resolvePermissionMode?: () => PermissionMode;
  /** 模型覆盖（可选）。 */
  resolveModel?: () => string | undefined;
  /** 状态变化回调，用于向界面广播。 */
  onStatusChange?: (status: WechatChannelStatus) => void;
  log?: (message: string) => void;
  logError?: (message: string, error?: unknown) => void;
}

/** 一轮 Agent 回合收集到的助手正文。 */
interface TurnCollector {
  /** 最后一帧累计正文（message_update 携带全文，逐帧覆盖而非拼接）。 */
  texts: string[];
  /** error 事件先记录，等 turn_end 一并结算（错误回合两者都会发）。 */
  failedReason: string | null;
  done: () => void;
  failed: (reason: string) => void;
}

export class WechatChannelService {
  private client: ILinkClient | null = null;
  private credentials: ILinkCredentials | null = null;
  private pollAbort: AbortController | null = null;
  private pollTask: Promise<void> | null = null;
  private running = false;
  private lastError: string | null = null;
  private lastInboundAt: number | null = null;

  private contextTokens: Record<string, string> = {};
  private syncBuf = "";
  private dedup: DedupState = createDedupState();
  private contentDedup = new Map<string, number>();
  private typingTicket: { value: string; expiresAt: number } | null = null;
  /** 最近活跃的微信私聊对话方；仅供 Squad 本轮确认目标，不作为定时任务收件人兜底。 */
  private lastPeerId: string | null = null;
  /** 串行化队列：避免并发入站消息同时抢占同一个 Mlin 主会话。 */
  private turnChain: Promise<void> = Promise.resolve();

  /** 当前正在等待回复的会话：sessionId → collector。 */
  private turnCollectors = new Map<string, TurnCollector>();
  private busUnsubscribe: (() => void) | null = null;

  constructor(private readonly deps: WechatChannelDeps) {}

  // ── 状态 ────────────────────────────────────────────────────────

  private log(message: string): void {
    this.deps.log?.(message);
  }

  private logError(message: string, error?: unknown): void {
    if (this.deps.logError) this.deps.logError(message, error);
    else console.error(`[wechat] ${message}`, error ?? "");
  }

  getStatus(): WechatChannelStatus {
    return {
      connected: this.running && this.client !== null,
      accountId: this.credentials?.accountId ?? null,
      hasCredentials: this.credentials !== null,
      running: this.running,
      lastError: this.lastError,
      lastInboundAt: this.lastInboundAt,
    };
  }

  private notifyStatus(): void {
    this.deps.onStatusChange?.(this.getStatus());
  }

  // ── 生命周期 ────────────────────────────────────────────────────

  /** 用给定凭证启动通道。已运行时先停再起，保证只有一条长轮询（双实例会互抢游标丢消息）。 */
  async start(credentials: ILinkCredentials): Promise<WechatChannelStatus> {
    await this.stop();
    this.credentials = credentials;
    this.client = new ILinkClient({ baseUrl: credentials.baseUrl, token: credentials.token });
    this.syncBuf = loadSyncBuf(credentials.accountId);
    this.contextTokens = loadContextTokens(credentials.accountId);
    this.dedup = createDedupState(loadSeenMessages(credentials.accountId).message_ids);
    this.contentDedup.clear();
    this.typingTicket = null;
    this.lastError = null;
    this.running = true;

    this.subscribeAgentEvents();
    this.pollAbort = new AbortController();
    this.pollTask = this.pollLoop(this.pollAbort.signal).catch((error: unknown) => {
      this.logError("轮询循环异常退出", error);
      this.lastError = error instanceof Error ? error.message : String(error);
      this.running = false;
      this.notifyStatus();
    });
    this.notifyStatus();
    return this.getStatus();
  }

  /** 用磁盘上已保存的凭证启动；没有凭证时返回 null（不抛错，界面据此显示「去扫码」）。 */
  async startFromSaved(): Promise<WechatChannelStatus | null> {
    const saved = this.credentials?.accountId ? loadCredentials(this.credentials.accountId) : null;
    if (!saved) return null;
    return this.start(saved);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.pollAbort?.abort();
    const task = this.pollTask;
    this.pollTask = null;
    this.pollAbort = null;
    if (task) await task.catch(() => undefined);
    // 不再发 typing 取消：连接已断，服务端会自行超时清理
    this.unsubscribeAgentEvents();
    this.client = null;
    this.notifyStatus();
  }

  /** 退出应用时调用：发 notifystop 告知服务端本端下线（失败不阻断退出）。 */
  async dispose(): Promise<void> {
    const credentials = this.credentials;
    const client = this.client;
    await this.stop();
    if (credentials && client) {
      try {
        await client.post("ilink/bot/msg/notifystop", {}, CONFIG_TIMEOUT_MS);
      } catch (error) {
        this.logError("notifystop 失败（忽略）", error);
      }
    }
  }

  // ── 长轮询 ──────────────────────────────────────────────────────

  private async pollLoop(signal: AbortSignal): Promise<void> {
    if (!this.client || !this.credentials) return;
    let consecutiveFailures = 0;
    let interrupted = false;
    let timeoutMs = LONG_POLL_TIMEOUT_MS;

    while (this.running && !signal.aborted) {
      const trace: FetchTrace = {};
      try {
        const client = this.client;
        const response = await fetchTrace.run(trace, () => client.getUpdates<ILinkGetUpdatesResponse>(this.syncBuf, timeoutMs, signal));
        if (signal.aborted) break;
        if (response.localTimeout) continue;

        const suggested = response.longpolling_timeout_ms;
        if (typeof suggested === "number" && suggested > 0) timeoutMs = suggested;

        const ret = response.ret ?? 0;
        const errcode = response.errcode ?? 0;
        if (ret !== 0 || errcode !== 0) {
          if (ret === SESSION_EXPIRED_ERRCODE || errcode === SESSION_EXPIRED_ERRCODE) {
            this.lastError = "微信登录已失效，需要重新扫码";
            this.running = false;
            this.logError("会话失效（-14），停止轮询");
            this.notifyStatus();
            return;
          }
          consecutiveFailures += 1;
          this.logError(`getUpdates 失败 ret=${ret} errcode=${errcode} errmsg=${response.errmsg ?? ""}`);
          await this.sleep(
            consecutiveFailures >= MAX_CONSECUTIVE_FAILURES ? BACKOFF_DELAY_MS : RETRY_DELAY_MS,
            signal,
          );
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) consecutiveFailures = 0;
          continue;
        }

        if (interrupted) this.log("微信轮询已恢复");
        interrupted = false;
        consecutiveFailures = 0;

        // 先派发、后落游标：落盘是异步的，若中途被取消，宁可重投（有去重兜底）
        // 也不能出现「游标已推进、这批消息却丢了」。
        const messages = Array.isArray(response.msgs) ? response.msgs : [];
        for (const message of messages) {
          void this.handleMessage(message).catch((error: unknown) => {
            this.logError("处理入站消息失败", error);
          });
        }

        const nextCursor = advanceCursor(this.syncBuf, response.get_updates_buf);
        if (nextCursor !== this.syncBuf && this.credentials) {
          this.syncBuf = nextCursor;
          try {
            saveSyncBuf(this.credentials.accountId, nextCursor);
          } catch (error) {
            this.logError("保存游标失败", error);
          }
        }
      } catch (error) {
        if (signal.aborted || !this.running) break;
        consecutiveFailures += 1;
        interrupted = true;
        const delay = consecutiveFailures >= MAX_CONSECUTIVE_FAILURES ? BACKOFF_DELAY_MS : RETRY_DELAY_MS;
        const kind = classifyFetchError(error);
        const reason = error instanceof ILinkHttpError ? "HTTP " + error.status
          : { dns: "域名解析失败", tcp: "连接失败", tls: "TLS 连接异常", timeout: "连接超时", unknown: "请求异常" }[kind];
        const route = trace.route === "proxy" ? " · 经代理" : trace.route === "direct" ? " · 直连" : "";
        this.logError(`微信轮询暂时中断（${reason}${route}），${delay / 1000} 秒后自动重试`);
        await this.sleep(delay, signal);
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) consecutiveFailures = 0;
      }
    }
  }

  private async sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(finish, ms);
      function finish(): void {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      }
      signal.addEventListener("abort", finish, { once: true });
    });
  }

  // ── 入站消息 ────────────────────────────────────────────────────

  private async handleMessage(message: Parameters<typeof isInboundUserMessage>[0]): Promise<void> {
    if (!isInboundUserMessage(message)) return;
    if (!this.credentials) return;

    const peerId = peerIdOf(message);
    const messageId = String(message.message_id ?? "").trim();

    // 一级去重：message_id（跨重启）
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (messageId && isDuplicateMessage(this.dedup, messageId, nowSeconds)) return;

    const items = message.item_list ?? [];
    const text = extractInboundText(items);
    if (!text) return;

    // 二级去重：上游会用新 message_id 重发相同文本
    const fingerprint = contentFingerprint(peerId, text, message.create_time_ms);
    const seenAt = this.contentDedup.get(fingerprint);
    if (seenAt !== undefined && Date.now() - seenAt < 60_000) return;
    this.contentDedup.set(fingerprint, Date.now());
    if (this.contentDedup.size > 500) {
      const cutoff = Date.now() - 60_000;
      for (const [key, at] of this.contentDedup) if (at < cutoff) this.contentDedup.delete(key);
    }

    this.lastInboundAt = Date.now();
    this.persistDedup(nowSeconds);
    this.notifyStatus();

    // 记录 context_token：回复必须原样回带，否则服务端无法路由到正确会话
    const contextToken = String(message.context_token ?? "").trim();
    if (contextToken) this.rememberContextToken(peerId, contextToken);
    this.lastPeerId = peerId;

    const quoted = items.length > 0 ? quotedPrefix(items[0]!) : "";
    const agentText = quoted ? `${quoted}\n${text}` : text;

    // 内置斜杠指令（/new、/reset、/status、/help）直接响应，不消耗模型回合
    if (!quoted && await this.tryHandleCommand(peerId, text)) return;

    const projectPath = this.deps.resolveProjectPath();
    if (!projectPath) {
      await this.sendText(peerId, "Mlin 助理工作区尚未就绪，请先在 Momentum 中检查助理状态。");
      return;
    }

    await this.enqueueTurn(() => this.runAgentTurn(peerId, projectPath, agentText));
  }

  /** 将所有发往 Mlin 主会话的回合串行化，防止连发消息并发冲突。 */
  private enqueueTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.turnChain.then(task, task);
    this.turnChain = run.then(() => undefined, () => undefined);
    return run;
  }

  /** 处理微信侧内置指令；命中返回 true。 */
  private async tryHandleCommand(peerId: string, rawText: string): Promise<boolean> {
    const cmd = rawText.trim().toLowerCase();
    const assistantName = this.deps.resolveAssistantName?.() || "Mlin";
    if (cmd === "/new" || cmd === "/reset" || cmd === "/新对话") {
      this.deps.onPrimarySessionBound?.(null);
      await this.sendText(peerId, `已为 ${assistantName} 开启新对话，下一条消息将进入全新会话。`);
      return true;
    }
    if (cmd === "/status" || cmd === "/状态") {
      const sid = this.deps.resolvePrimarySessionId?.();
      const scheduleCount = this.deps.resolveScheduleCount?.() ?? 0;
      const lines = [
        `${assistantName} 助理运行正常`,
        `当前主会话：${sid ? sid.slice(0, 12) : "尚未建立（发送消息将自动创建）"}`,
        `已启用定时任务：${scheduleCount} 个`,
        "发送 /new 可开启全新对话。",
      ];
      await this.sendText(peerId, lines.join("\n"));
      return true;
    }
    if (cmd === "/help" || cmd === "/帮助") {
      const lines = [
        `${assistantName} 微信助理可用指令：`,
        "• /new 或 /reset：开启新对话（清空当前连续上下文）",
        "• /status：查看当前主会话与定时任务状态",
        "• /help：查看帮助说明",
        "直接发送任意文字即可在主会话中与桌面端同步连续对话。",
      ];
      await this.sendText(peerId, lines.join("\n"));
      return true;
    }
    return false;
  }

  /** 已授权手机的消息复用主会话队列，不创建额外的微信出站消息。 */
  async runMobileTurn(projectPath: string, text: string, authorized: () => boolean): Promise<string> {
    return this.enqueueTurn(() => {
      // 排在微信或定时任务后面的手机请求，到实际执行时再核对本次授权。
      if (!authorized()) throw new Error("手机授权已结束");
      return this.executeTurnInWorkspace(projectPath, text, undefined, true);
    });
  }

  /** 定时任务和微信入站共用同一条串行队列与事件收集器。 */
  async runAssistantTurn(projectPath: string, text: string, sessionId?: string): Promise<string> {
    return this.enqueueTurn(() => this.executeTurnInWorkspace(projectPath, text, sessionId));
  }

  /** 当前运行账号下已有上下文令牌的私聊，只暴露不透明键与脱敏标签。 */
  notificationTargets(): MlinWechatTarget[] {
    if (!this.running || !this.client || !this.credentials) return [];
    const prefix = `${this.credentials.accountId}:`;
    return Object.entries(this.contextTokens).flatMap(([key, token]) => {
      if (!key.startsWith(prefix) || typeof token !== "string" || !token.trim()) return [];
      const peerId = key.slice(prefix.length);
      if (!peerId) return [];
      const targetKey = this.notificationTargetKey(this.credentials!.accountId, peerId);
      return [{
        key: targetKey,
        label: `${this.maskIdentity(this.credentials!.accountId)} → ${this.maskIdentity(peerId)} · #${targetKey.slice(0, 8)}`,
      }];
    });
  }

  resolveNotificationTarget(targetKey: string): MlinWechatTarget | undefined {
    if (!/^[0-9a-f]{64}$/.test(targetKey)) return undefined;
    return this.notificationTargets().find(target => target.key === targetKey);
  }

  /** 发送前重新解析当前账号、收件人与令牌；失败、失效或切换账号都不改投其他人。 */
  async notifyScheduled(targetKey: string, notice: MlinWechatNotice): Promise<MlinWechatNoticeResult> {
    const text = SCHEDULED_NOTICES[notice];
    if (!text || !this.running || !this.client || !this.credentials) return "blocked";
    const prefix = `${this.credentials.accountId}:`;
    const target = this.notificationTargets().find(item => item.key === targetKey);
    if (!target) return "blocked";
    const peerId = Object.keys(this.contextTokens).find(key => {
      if (!key.startsWith(prefix)) return false;
      const peer = key.slice(prefix.length);
      return peer.length > 0 && this.notificationTargetKey(this.credentials!.accountId, peer) === target.key;
    });
    if (!peerId) return "blocked";
    const contextToken = this.contextTokenFor(peerId.slice(prefix.length));
    if (!contextToken?.trim()) return "blocked";
    const result = await this.sendChunk(peerId.slice(prefix.length), text, contextToken);
    return result.ok ? "accepted" : "failed";
  }

  private notificationTargetKey(accountId: string, peerId: string): string {
    return createHash("sha256")
      .update(JSON.stringify(["momentum-wechat-notify-v1", accountId, peerId]))
      .digest("hex");
  }

  private maskIdentity(value: string): string {
    if (value.length <= 4) return `…${value.slice(-1)}`;
    return `${value.slice(0, 2)}…${value.slice(-3)}`;
  }

  // Squad 只能向用户本轮确认过的账号和私聊发送固定状态，不能在执行中途换用另一位联系人。
  squadTarget() {
    const peer = this.lastPeerId;
    if (!this.running || !this.client || !this.credentials || !peer || !this.contextTokenFor(peer)) return undefined;
    const key = createHash("sha256").update(JSON.stringify([this.credentials.accountId, peer])).digest("hex");
    return { key, label: this.maskIdentity(this.credentials.accountId) + " → " + this.maskIdentity(peer) };
  }
  async notifySquad(key: string, text: string) {
    const peer = this.lastPeerId;
    if (!peer || this.squadTarget()?.key !== key) return false;
    return (await this.sendChunk(peer, text, this.contextTokenFor(peer))).ok;
  }

  private rememberContextToken(peerId: string, token: string): void {
    if (!this.credentials) return;
    const key = contextTokenKey(this.credentials.accountId, peerId);
    if (this.contextTokens[key] === token) return;
    this.contextTokens[key] = token;
    try {
      saveContextTokens(this.credentials.accountId, this.contextTokens);
    } catch (error) {
      this.logError("保存 context_token 失败", error);
    }
  }

  private contextTokenFor(peerId: string): string | undefined {
    if (!this.credentials) return undefined;
    return this.contextTokens[contextTokenKey(this.credentials.accountId, peerId)];
  }

  private persistDedup(nowSeconds: number): void {
    if (!this.credentials) return;
    try {
      saveSeenMessages(this.credentials.accountId, { message_ids: serializeDedupState(this.dedup, nowSeconds) });
    } catch (error) {
      this.logError("保存去重状态失败", error);
    }
  }

  // ── Agent 回合 ──────────────────────────────────────────────────

  /**
   * 订阅应用事件总线，收集本回合的助手正文。
   *
   * 终结信号用 `agent:stream` 的 `turn_end`（成功与失败路径都会发，且带 sessionId）；
   * **不用 `agent:exit`**：它的载荷键是 `runId: chatId`（成功路径还带 sessionId，
   * 但 worker 会话只发 runId），任何会话的 exit 都会误触发等待中的 collector。
   */
  private subscribeAgentEvents(): void {
    this.unsubscribeAgentEvents();
    this.busUnsubscribe = appEventBus.subscribe((event: AppEvent) => {
      if (event.channel !== "agent:stream") return;
      const data = event.data as {
        sessionId?: string;
        type?: string;
        blocks?: Array<{ type?: string; text?: string }>;
        partial?: boolean;
        message?: string;
        outcome?: string;
      } | null;
      if (!data || typeof data !== "object") return;
      const sessionId = typeof data.sessionId === "string" ? data.sessionId : "";
      if (!sessionId) return;
      const collector = this.turnCollectors.get(sessionId);
      if (!collector) return;

      if (data.type === "message" && Array.isArray(data.blocks)) {
        const text = data.blocks
          .filter((block) => block.type === "text" && typeof block.text === "string")
          .map((block) => block.text!)
          .join("");
        // message_update 携带**累计全文**：只保留最后一帧，不逐帧拼接。
        if (text) collector.texts = [text];
      } else if (data.type === "error" && typeof data.message === "string") {
        // 错误回合随后还有 turn_end；failed 先记原因，由 turn_end 统一结算
        collector.failedReason = data.message;
      } else if (data.type === "turn_end") {
        // outcome=completed 且收到过正文 → 正常返回；cancelled/failed → 报告原因
        if (collector.failedReason) collector.failed(collector.failedReason);
        else collector.done();
      }
    });
  }

  private unsubscribeAgentEvents(): void {
    this.busUnsubscribe?.();
    this.busUnsubscribe = null;
    this.turnCollectors.clear();
  }

  // ── 测试辅助（仅测试文件使用；不承载产品逻辑） ──────────────────

  /** 暴露私有 waitForTurn 供集成测试驱动事件序列。 */
  async waitForTurnForTest(sessionId: string, isRunning: () => string): Promise<string> {
    return this.waitForTurn(sessionId, isRunning);
  }

  /** 暴露私有 runAgentTurn 供集成测试验证参数透传。 */
  async runAgentTurnForTest(peerId: string, projectPath: string, text: string): Promise<void> {
    return this.runAgentTurn(peerId, projectPath, text);
  }

  /** 暴露私有 handleMessage 供集成测试验证指令与连续对话。 */
  async handleMessageForTest(message: Parameters<typeof isInboundUserMessage>[0]): Promise<void> {
    return this.handleMessage(message);
  }

  private async executeTurnInWorkspace(projectPath: string, text: string, selectedSessionId?: string, mobile = false): Promise<string> {
    const agentService = this.deps.agentService;
    const permission = normalizePermissionMode(this.deps.resolvePermissionMode?.());
    const model = this.deps.resolveModel?.();
    const currentSessionId = selectedSessionId ?? this.deps.resolvePrimarySessionId?.() ?? null;

    // 复用 Mlin 绑定的主会话实现连续对话；若原会话已被删除/失效，则自动新建并重新绑定。
    let result: { chatId: string; sessionId: string };
    try {
      result = selectedSessionId ? await agentService.sendScheduledMessage(projectPath, text, selectedSessionId) : await agentService.sendMessage(
        projectPath,
        text,
        currentSessionId,
        permission,
        undefined,
        model,
      );
    } catch (error) {
      if (mobile || !currentSessionId || selectedSessionId) throw error;
      this.logError(`复用主会话 ${currentSessionId} 失败，自动新建 Mlin 主会话`, error);
      this.deps.onPrimarySessionBound?.(null);
      result = await agentService.sendMessage(
        projectPath,
        text,
        null,
        permission,
        undefined,
        model,
      );
    }

    if (!selectedSessionId && result.sessionId && result.sessionId !== currentSessionId) {
      this.deps.onPrimarySessionBound?.(result.sessionId);
    }
    this.deps.onUserMessageDispatched?.({
      ...(mobile ? { source: "mobile" as const } : {}),
      sessionId: result.sessionId,
      chatId: result.chatId,
      text,
    });

    // 确保事件总线已订阅（定时任务在微信未连接时也可能复用 executeTurnInWorkspace）
    const tempSubscribed = !this.busUnsubscribe;
    if (tempSubscribed) this.subscribeAgentEvents();
    try {
      return await this.waitForTurn(result.sessionId, () => agentService.getChatStatus(result.sessionId));
    } finally {
      if (tempSubscribed && !this.running) this.unsubscribeAgentEvents();
    }
  }

  private async runAgentTurn(peerId: string, projectPath: string, text: string): Promise<void> {
    await this.setTyping(peerId, TYPING_STATUS_START);
    try {
      const reply = await this.executeTurnInWorkspace(projectPath, text);
      if (!reply.trim()) {
        await this.sendText(peerId, "（这一轮没有产生可发送的文本回复）");
        return;
      }
      await this.sendText(peerId, reply);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logError("Agent 回合失败", error);
      await this.sendText(peerId, `处理失败：${reason}`);
    } finally {
      await this.setTyping(peerId, TYPING_STATUS_STOP);
    }
  }

  /**
   * 等待一轮回合结束并返回助手正文。
   *
   * 用「先查状态 + 事件驱动 + 超时兜底」三段式：纯事件等待会有丢事件风险（回合太短、
   * collector 挂载前事件已发），纯轮询则增加无谓延迟。
   */
  private async waitForTurn(sessionId: string, isRunning: () => string): Promise<string> {
    // 回合可能已经结束（极短回复）：此时直接从会话缓冲里取最后一次正文。
    if (isRunning() === "idle") return this.collectBufferedText(sessionId);

    return new Promise<string>((resolve) => {
      const finished = { value: false };
      let probe: ReturnType<typeof setInterval> | null = null;
      const settle = (text: string): void => {
        if (finished.value) return;
        finished.value = true;
        clearTimeout(timer);
        if (probe !== null) clearInterval(probe);
        this.turnCollectors.delete(sessionId);
        resolve(text);
      };
      const collector: TurnCollector = {
        texts: [],
        failedReason: null,
        done: () => settle(collector.texts.join("").trim() || this.collectBufferedText(sessionId)),
        failed: (reason) => settle(`处理失败：${reason}`),
      };
      this.turnCollectors.set(sessionId, collector);

      const timer = setTimeout(() => {
        this.logError(`回合等待超时（${TURN_TIMEOUT_MS}ms），按当前已收集内容返回`);
        collector.done();
      }, TURN_TIMEOUT_MS);

      // 兜底：事件可能因会话结束太快而错过，轮询状态确认是否已 idle。
      // （turn_end 已是主信号，这里只是低频保险，500ms 足够。）
      probe = setInterval(() => {
        if (finished.value || isRunning() === "idle") {
          collector.done();
        }
      }, 500);
      timer.unref?.();
      probe.unref?.();
    });
  }

  /** 从会话流式缓冲里取最后一次完整正文（回合已结束时使用）。 */
  private collectBufferedText(sessionId: string): string {
    try {
      const buffered = this.deps.agentService.peekBufferedStream(sessionId) as Array<{
        type?: string;
        blocks?: Array<{ type?: string; text?: string }>;
      }>;
      for (let index = buffered.length - 1; index >= 0; index -= 1) {
        const event = buffered[index]!;
        if (event.type !== "message" || !Array.isArray(event.blocks)) continue;
        const text = event.blocks
          .filter((block) => block.type === "text" && typeof block.text === "string")
          .map((block) => block.text!)
          .join("");
        if (text.trim()) return text;
      }
    } catch (error) {
      this.logError("读取会话缓冲失败", error);
    }
    return "";
  }

  // ── 出站 ────────────────────────────────────────────────────────

  /** 发送文本（自动 Markdown 降级 + 超长切块 + 每块独立 client_id）。 */
  async sendText(peerId: string, rawText: string): Promise<void> {
    if (!this.client) return;
    const text = toWechatText(rawText);
    if (!text) return;
    const chunks = splitForWechat(text, MAX_MESSAGE_LENGTH);
    const contextToken = this.contextTokenFor(peerId);

    for (const chunk of chunks) {
      const sent = await this.sendChunk(peerId, chunk, contextToken);
      if (!sent.ok && sent.staleSession) {
        // 会话未就绪：用户需要先给 bot 发消息（无 token 冷启动不可行）
        this.logError(`会话未就绪，无法回复 ${peerId.slice(0, 8)}：${sent.reason ?? ""}`);
        return;
      }
    }
  }

  private async sendChunk(
    peerId: string,
    text: string,
    contextToken: string | undefined,
  ): Promise<{ ok: boolean; staleSession?: boolean; reason?: string }> {
    if (!this.client) return { ok: false };
    const clientId = `momentum-weixin-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    const payload: Record<string, unknown> = {
      msg: {
        from_user_id: "",
        to_user_id: peerId,
        client_id: clientId,
        message_type: MESSAGE_TYPE_BOT,
        message_state: MESSAGE_STATE_FINISH,
        ...(contextToken ? { context_token: contextToken } : {}),
        item_list: [{ type: ITEM_TEXT, text_item: { text } }],
      },
    };

    try {
      const response = await this.client.post<ILinkSendMessageResponse>(EP_SEND_MESSAGE, payload);
      const ret = response.ret ?? 0;
      const errcode = response.errcode ?? 0;
      if (ret === 0 && errcode === 0) return { ok: true };
      if (isStaleSessionRet(ret, errcode, response.errmsg)) {
        return { ok: false, staleSession: true, reason: response.errmsg };
      }
      if (ret === RATE_LIMIT_ERRCODE || errcode === RATE_LIMIT_ERRCODE) {
        return { ok: false, reason: "触发频率限制" };
      }
      return { ok: false, reason: response.errmsg ?? `ret=${ret} errcode=${errcode}` };
    } catch (error) {
      this.logError("发送消息失败", error);
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 「正在输入」指示。失败静默——它只是体验优化，不能影响消息投递。 */
  private async setTyping(peerId: string, status: number): Promise<void> {
    if (!this.client) return;
    try {
      const ticket = await this.ensureTypingTicket(peerId);
      if (!ticket) return;
      await this.client.post(
        EP_SEND_TYPING,
        { ilink_user_id: peerId, typing_ticket: ticket, status },
        CONFIG_TIMEOUT_MS,
      );
    } catch {
      // 忽略：typing 失败不该打断主流程
    }
  }

  private async ensureTypingTicket(peerId: string): Promise<string | null> {
    if (this.typingTicket && this.typingTicket.expiresAt > Date.now()) return this.typingTicket.value;
    if (!this.client) return null;
    try {
      const response = await this.client.post<ILinkGetConfigResponse>(
        EP_GET_CONFIG,
        { ilink_user_id: peerId, context_token: this.contextTokenFor(peerId) },
        CONFIG_TIMEOUT_MS,
      );
      const ticket = String(response.typing_ticket ?? "").trim();
      if (!ticket) return null;
      this.typingTicket = { value: ticket, expiresAt: Date.now() + TYPING_TICKET_TTL_MS };
      return ticket;
    } catch (error) {
      this.logError("获取 typing_ticket 失败", error);
      return null;
    }
  }
}

export { SESSION_EXPIRED_ERRCODE };
