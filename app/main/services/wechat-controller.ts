/**
 * 微信 ClawBot 通道的主进程控制器。
 *
 * 形态对齐 `mobile-web-service.ts` 的 `MobileWebController`：把 Store、AgentService、广播
 * 收在一处，`index.ts` 装配后按磁盘开关 bootstrap，`ipc-handlers` 只调方法。
 *
 * 与 `WechatChannelService` 的分工：
 * - 本文件负责**生命周期与设置**（开关、默认项目、登录/登出、二维码轮询的取消）
 * - `WechatChannelService` 负责**协议与消息投递**（长轮询、去重、Agent 回合）
 *
 * 这样协议层完全不知道 Electron 与 Store 的存在，可在 vitest 里独立构造。
 */

import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain } from "electron";
import type { AgentService } from "./agent-service";
import type { PermissionMode } from "./permission/execution-context";
import type { Store } from "./store";
import { broadcast } from "./ipc-broadcast";
import { ILinkClient } from "./wechat-ilink/client";
import { runQrLogin } from "./wechat-ilink/login";
import {
  deleteCredentials,
  listAccounts,
  saveCredentials,
} from "./wechat-ilink/store";
import { ILINK_BASE_URL } from "./wechat-ilink/types";
import type { MlinWechatNotice } from "../../shared/mlin";
import { WechatChannelService, type WechatChannelStatus } from "./wechat-channel-service";

/** 登录过程的对外状态（与 login.ts 的 LoginPhase 对齐，但只暴露界面需要的部分）。 */
export type WechatLoginState =
  | { state: "idle" }
  | { state: "waiting"; qrContent: string }
  | { state: "scanned" }
  | { state: "need-verify-code" }
  | { state: "refreshing"; attempt: number }
  | { state: "failed"; reason: string }
  | { state: "cancelled" };

export interface WechatStatus extends WechatChannelStatus {
  /** 磁盘开关（用户是否希望通道开启）。 */
  enabled: boolean;
  /** 二维码登录进行中。 */
  loggingIn: boolean;
  login: WechatLoginState;
  /** 默认投递项目 ID（空表示回落到当前打开的项目）。 */
  projectId: string | null;
  accounts: Array<{ accountId: string; userId: string; savedAt: string }>;
}

export interface WechatControllerDeps {
  store: Store;
  agentService: AgentService;
  /** 固定指向 Mlin 助理工作区路径（微信消息仅在此助理中实现连续对话）。 */
  resolveProjectPath: () => string | null;
  /** 读取 Mlin 当前绑定的持久主会话 ID。 */
  resolvePrimarySessionId?: () => string | null;
  /** 新建或重置 Mlin 主会话时回写持久化状态。 */
  onPrimarySessionBound?: (sessionId: string | null) => void;
  /** 读取助理显示名（默认 Mlin）。 */
  resolveAssistantName?: () => string;
  /** 读取已启用的定时任务数（供 /status 指令展示）。 */
  resolveScheduleCount?: () => number;
  resolvePermissionMode?: () => PermissionMode;
  resolveModel?: () => string | undefined;
  mainWindow?: BrowserWindow | null;
}

export class WechatController {
  private deps: WechatControllerDeps | null = null;
  private service: WechatChannelService | null = null;
  private loginAbort: AbortController | null = null;
  private loginState: WechatLoginState = { state: "idle" };
  private loggingIn = false;

  configure(deps: WechatControllerDeps): void {
    this.deps = deps;
    if (!this.service) {
      this.service = new WechatChannelService({
        agentService: deps.agentService,
        resolveProjectPath: deps.resolveProjectPath,
        resolvePrimarySessionId: deps.resolvePrimarySessionId,
        onPrimarySessionBound: deps.onPrimarySessionBound,
        onUserMessageDispatched: ({ sessionId, chatId, text, source }) => {
          broadcast("agent:stream", {
            type: "user_message",
            sessionId,
            chatId,
            text,
            timestamp: Date.now(),
            details: { source: source ?? "wechat", messageId: randomUUID() },
          });
        },
        resolveAssistantName: deps.resolveAssistantName,
        resolveScheduleCount: deps.resolveScheduleCount,
        resolvePermissionMode: deps.resolvePermissionMode,
        resolveModel: deps.resolveModel,
        onStatusChange: () => this.broadcastStatus(),
        log: (message) => console.log(`[wechat] ${message}`),
        logError: (message, error) => console.error(`[wechat] ${message}`, error ?? ""),
      });
    }
  }

  // ── 状态 ────────────────────────────────────────────────────────

  getStatus(): WechatStatus {
    const store = this.deps?.store;
    const settings = store?.getSettings();
    const accounts = listAccounts().map((account) => ({
      accountId: account.accountId,
      userId: account.userId,
      savedAt: account.savedAt,
    }));
    return {
      ...(this.service?.getStatus() ?? {
        connected: false,
        accountId: null,
        hasCredentials: accounts.length > 0,
        running: false,
        lastError: null,
        lastInboundAt: null,
      }),
      enabled: settings?.wechatEnabled ?? false,
      loggingIn: this.loggingIn,
      login: this.loginState,
      projectId: settings?.wechatProjectId ?? null,
      accounts,
    };
  }

  private broadcastStatus(): void {
    broadcast("wechat:status-changed", this.getStatus());
  }

  // ── 生命周期 ────────────────────────────────────────────────────

  /** 应用启动时按磁盘开关装配：开启且已有凭证才启动长轮询。失败不阻断应用启动。 */
  async bootstrap(): Promise<void> {
    if (!this.deps || !this.service) return;
    if (!(this.deps.store.getSettings().wechatEnabled ?? false)) return;
    const accounts = listAccounts();
    if (accounts.length === 0) return;
    try {
      await this.service.start(accounts[0]!);
    } catch (error) {
      console.error("[wechat] 启动失败:", (error as Error).message);
    } finally {
      this.broadcastStatus();
    }
  }

  async setEnabled(enabled: boolean): Promise<WechatStatus> {
    if (!this.deps || !this.service) throw new Error("微信通道尚未装配");
    const store = this.deps.store;
    const settings = store.getSettings();
    settings.wechatEnabled = enabled;
    store.saveSettings(settings);

    try {
      if (enabled) {
        const accounts = listAccounts();
        // 开启但从未登录：不报错，让界面引导去扫码。
        if (accounts.length > 0) await this.service.start(accounts[0]!);
      } else {
        await this.service.stop();
      }
    } catch (error) {
      const rollback = store.getSettings();
      rollback.wechatEnabled = !enabled;
      store.saveSettings(rollback);
      this.broadcastStatus();
      throw error;
    }
    this.broadcastStatus();
    return this.getStatus();
  }

  async setProjectId(projectId: string | null): Promise<WechatStatus> {
    if (!this.deps) throw new Error("微信通道尚未装配");
    const store = this.deps.store;
    const settings = store.getSettings();
    settings.wechatProjectId = projectId ?? undefined;
    store.saveSettings(settings);
    this.broadcastStatus();
    return this.getStatus();
  }

  // ── 扫码登录 ────────────────────────────────────────────────────

  /**
   * 开始扫码登录。
   *
   * 二维码内容与「需要输入 PIN」都通过 `wechat:status-changed` 广播给界面——
   * 不在这里等用户输入，避免把 UI 状态塞进主进程调用栈。
   */
  async startLogin(): Promise<WechatStatus> {
    if (!this.deps || !this.service) throw new Error("微信通道尚未装配");
    if (this.loggingIn) return this.getStatus();

    this.loggingIn = true;
    this.loginState = { state: "waiting", qrContent: "" };
    const abort = new AbortController();
    this.loginAbort = abort;
    this.broadcastStatus();

    try {
      const credentials = await runQrLogin(
        (baseUrl) => new ILinkClient({ baseUrl }),
        {
          onQr: (qrContent) => {
            this.loginState = { state: "waiting", qrContent };
            this.broadcastStatus();
          },
          onNeedVerifyCode: () => {
            this.loginState = { state: "need-verify-code" };
            this.broadcastStatus();
          },
          onPhase: (phase) => {
            switch (phase.phase) {
              case "scanned":
                this.loginState = { state: "scanned" };
                this.broadcastStatus();
                break;
              case "refreshing":
                this.loginState = { state: "refreshing", attempt: phase.attempt };
                this.broadcastStatus();
                break;
              case "failed":
                this.loginState = { state: "failed", reason: phase.reason };
                this.broadcastStatus();
                break;
              case "cancelled":
                this.loginState = { state: "cancelled" };
                this.broadcastStatus();
                break;
              default:
                break;
            }
          },
        },
        { baseUrl: ILINK_BASE_URL, signal: abort.signal, takeVerifyCode: () => this.takePendingVerifyCode() },
      );

      if (credentials) {
        saveCredentials(credentials);
        // 登录成功后刷新本地凭证缓存（runQrLogin 不落盘，凭证只在这里写）。
        this.loginState = { state: "idle" };
        // 只要登录成功就顺带开启通道：用户扫码的意图就是「让微信能连上」。
        const settings = this.deps.store.getSettings();
        if (!settings.wechatEnabled) {
          settings.wechatEnabled = true;
          this.deps.store.saveSettings(settings);
        }
        await this.service.start(credentials);
      }
      return this.getStatus();
    } finally {
      this.loggingIn = false;
      this.loginAbort = null;
      this.broadcastStatus();
    }
  }

  /** 取消进行中的扫码。 */
  cancelLogin(): WechatStatus {
    this.loginAbort?.abort();
    this.loginAbort = null;
    this.loggingIn = false;
    this.loginState = { state: "cancelled" };
    this.broadcastStatus();
    return this.getStatus();
  }

  /**
   * 提交手机微信上显示的 PIN。
   *
   * 实现说明：`runQrLogin` 的 PIN 通过状态机在下一次轮询带上，
   * 这里把输入暂存到 controller 并由登录流程读取——为避免把 provider 做成全局可变状态，
   * 采用「控制器持有 pending 值，登录循环通过回调注入」的间接方式。
   */
  submitVerifyCode(code: string): WechatStatus {
    const digits = code.replace(/\D/g, "");
    if (digits.length >= 4 && digits.length <= 8) {
      this.pendingVerifyCode = digits;
    }
    return this.getStatus();
  }

  /** 当前待提交的 PIN；由 startLogin 注入给登录流程。 */
  private pendingVerifyCode = "";

  /** 供 startLogin 注入的 PIN 读取器（登录循环每轮取一次并清空）。 */
  takePendingVerifyCode(): string {
    const value = this.pendingVerifyCode;
    this.pendingVerifyCode = "";
    return value;
  }

  // ── 账号管理 ────────────────────────────────────────────────────

  /** 退出登录：删本地凭证并停止通道。微信侧的授权只能在手机微信里撤销，协议无服务端解绑接口。 */
  async logout(accountId?: string): Promise<WechatStatus> {
    if (!this.deps || !this.service) throw new Error("微信通道尚未装配");
    await this.service.stop();
    const targets = accountId ? [accountId] : listAccounts().map((account) => account.accountId);
    for (const id of targets) deleteCredentials(id);
    const settings = this.deps.store.getSettings();
    settings.wechatEnabled = false;
    this.deps.store.saveSettings(settings);
    this.loginState = { state: "idle" };
    this.broadcastStatus();
    return this.getStatus();
  }

  /** 仅复用 Mlin 主会话队列，不向微信联系人发送消息。 */
  async runMobileAssistantTurn(text: string, authorized: () => boolean): Promise<string> {
    const projectPath = this.deps?.resolveProjectPath();
    if (!this.service || !projectPath) throw new Error("Mlin 助理工作区尚未就绪");
    return this.service.runMobileTurn(projectPath, text,
      () => authorized() && this.deps?.resolveProjectPath() === projectPath);
  }

  /** 供 Mlin 定时任务复用的主会话执行入口（串行排队，不与微信入站冲突）。 */
  async runAssistantTurn(text: string, target?: { projectPath: string; sessionId: string }): Promise<string> {
    if (!this.deps || !this.service) throw new Error("微信/助理通道尚未装配");
    const projectPath = target?.projectPath ?? this.deps.resolveProjectPath();
    if (!projectPath) throw new Error("Mlin 助理工作区尚未就绪");
    return this.service.runAssistantTurn(projectPath, text, target?.sessionId);
  }

  notificationTargets() { return this.service?.notificationTargets() ?? []; }
  resolveNotificationTarget(key: string) { return this.service?.resolveNotificationTarget(key); }
  async notifyScheduled(key: string, notice: MlinWechatNotice) {
    return this.service?.notifyScheduled(key, notice) ?? "blocked";
  }

  squadTarget() { return this.service?.squadTarget(); }
  async notifySquad(key: string, text: string) { return this.service?.notifySquad(key, text) ?? false; }

  /** 应用退出：先停轮询再发 notifystop。 */
  async dispose(): Promise<void> {
    this.loginAbort?.abort();
    await this.service?.dispose();
    this.service = null;
  }
}

export const wechatController = new WechatController();

/** 注册 IPC。放在 controller 旁边而不是 ipc-handlers.ts，避免那个文件继续膨胀。 */
export function registerWechatIpc(controller: WechatController = wechatController): void {
  ipcMain.handle("wechat:get-status", () => controller.getStatus());
  ipcMain.handle("wechat:set-enabled", (_event, { enabled }: { enabled: boolean }) => controller.setEnabled(Boolean(enabled)));
  ipcMain.handle("wechat:set-project", (_event, { projectId }: { projectId: string | null }) =>
    controller.setProjectId(projectId || null));
  ipcMain.handle("wechat:start-login", () => controller.startLogin());
  ipcMain.handle("wechat:cancel-login", () => controller.cancelLogin());
  ipcMain.handle("wechat:submit-verify-code", (_event, { code }: { code: string }) => controller.submitVerifyCode(String(code ?? "")));
  ipcMain.handle("wechat:logout", (_event, args?: { accountId?: string }) => controller.logout(args?.accountId));
}

/** 供测试使用：不依赖 Electron 的实现可直接构造。 */
export function createWechatController(deps: WechatControllerDeps): WechatController {
  const controller = new WechatController();
  controller.configure(deps);
  return controller;
}
