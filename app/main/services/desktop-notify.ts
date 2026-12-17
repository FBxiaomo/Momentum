import { BrowserWindow, Notification, ipcMain, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { NotificationSound } from "../../shared/notifications";
import { focusWindow } from "./window-manager";
import type { Settings, Store } from "./store";

/**
 * 桌面通知分发（渲染层发起，主进程裁决）。
 *
 * 裁决放在主进程的原因：
 * - 窗口聚焦状态只有主进程权威（`BrowserWindow.getFocusedWindow()`），「仅在未聚焦时」要按它判断；
 * - 同一条 `agent:stream` / `agent:ask-request` 广播会送到所有窗口，靠这里的 `key` 去重，
 *   保证一次事件只弹一条通知、只在一处播放提示音。
 *
 * 提示音本身由提出请求的渲染层用 Web Audio 合成（不依赖任何音频文件），
 * 返回值里的 `sound` 就是「这一条归你播放」的凭据。
 */

export type DesktopNotificationKind = "turn" | "permission" | "question";

export interface DesktopNotificationRequest {
  /** 跨窗口去重键：同一逻辑事件在各窗口取值一致 */
  key: string;
  kind: DesktopNotificationKind;
  title: string;
  body?: string;
}

export interface DesktopNotificationResult {
  /** 是否弹出了系统小窗通知（开关关闭 / 窗口在前台 / 系统不支持时为 false，仍可能返回提示音） */
  notified: boolean;
  /** 请求方应当播放的提示音；本次归其他窗口处理、或「通知提示音」为「无」时为 "none" */
  sound: NotificationSound;
}

const requestSchema = z.object({
  key: z.string().min(1).max(128),
  kind: z.enum(["turn", "permission", "question"]),
  title: z.string().min(1).max(200),
  body: z.string().max(500).optional(),
}).strict();

const SKIP: DesktopNotificationResult = { notified: false, sound: "none" };

/** 去重窗口：同 key 在此时间内只放行一次（多窗口同时收到同一条广播，抵达时间差只有毫秒级） */
const CLAIM_TTL_MS = 2_000;
const claims = new Map<string, number>();

function claim(key: string): boolean {
  const now = Date.now();
  for (const [entry, at] of claims) if (now - at > CLAIM_TTL_MS) claims.delete(entry);
  if (claims.has(key)) return false;
  claims.set(key, now);
  return true;
}

/** 已弹出的通知对象（点击回焦窗口需要它保持存活，关闭后清理） */
const live = new Set<Notification>();

function showNotification(request: DesktopNotificationRequest, owner: BrowserWindow | null): boolean {
  if (!Notification.isSupported()) return false;
  // silent：系统提示音关掉，音色由渲染层的合成音统一负责，避免两声叠加
  const notification = new Notification({ title: request.title, body: request.body ?? "", silent: true });
  live.add(notification);
  notification.on("click", () => {
    const target = owner && !owner.isDestroyed() ? owner : BrowserWindow.getAllWindows().find(win => !win.isDestroyed());
    if (target) focusWindow(target);
  });
  notification.on("close", () => live.delete(notification));
  notification.on("failed", () => live.delete(notification));
  notification.show();
  return true;
}

/** 轮次完成：既是小窗开关，也是提示音开关（关闭 / 窗口在前台都不提醒也不出声） */
function turnEnabled(settings: Settings): boolean {
  if (settings.notificationTurnComplete === "off") return false;
  // 仅在未聚焦时：应用任一窗口处于前台就跳过（用户正看着界面）
  if (settings.notificationTurnComplete === "unfocused" && BrowserWindow.getFocusedWindow()) return false;
  return true;
}

/** 系统小窗是否弹出（提示音另算） */
function toastEnabled(settings: Settings, kind: DesktopNotificationKind): boolean {
  switch (kind) {
    case "turn":
      return turnEnabled(settings);
    case "permission":
      return settings.notificationPermission === true;
    case "question":
      return settings.notificationQuestion === true;
  }
}

export function dispatchDesktopNotification(
  store: Store,
  request: DesktopNotificationRequest,
  owner: BrowserWindow | null,
): DesktopNotificationResult {
  const settings = store.getSettings();
  // 轮次完成的通知规则连提示音一起管：关闭、或窗口在前台时的「仅在未聚焦」→ 不弹也不响
  if (request.kind === "turn" && !turnEnabled(settings)) return SKIP;
  // 去重：同一条广播会到达每个窗口，只让第一个到达的窗口负责弹窗与出声
  if (!claim(request.key)) return SKIP;
  const sound: NotificationSound = settings.notificationSound ?? "none";
  // 权限/提问开关只管小窗；它们的提示音只看「通知提示音」自己（「无」就是关）
  const notified = toastEnabled(settings, request.kind) && showNotification(request, owner);
  return { notified, sound };
}

export function registerDesktopNotify(store: Store, rendererEntry: string): void {
  const allowed = new URL(rendererEntry).href;
  const isDesktopPage = (raw: string | undefined): boolean => {
    if (!raw) return false;
    const url = URL.parse(raw);
    if (!url) return false;
    url.hash = "";
    return url.href === allowed;
  };
  ipcMain.handle("notify:dispatch", (event: IpcMainInvokeEvent, input: unknown): DesktopNotificationResult => {
    if (event.senderFrame !== event.sender.mainFrame || !isDesktopPage(event.senderFrame?.url)) {
      throw new Error("Desktop notifications require the desktop app");
    }
    const request = requestSchema.parse(input);
    const owner = BrowserWindow.fromWebContents(event.sender);
    return dispatchDesktopNotification(store, request, owner);
  });
}
