import type { NotificationSound } from "@shared/notifications";
import { playNotificationSound } from "./notification-sound";

/** 通知的业务节点：回合完成 / 需要批准（扩展确认）/ Agent 提问 */
export type NotificationKind = "turn" | "permission" | "question";

export interface NotificationRequest {
  /** 跨窗口去重键：同一逻辑事件在各窗口取值一致 */
  key: string;
  kind: NotificationKind;
  title: string;
  body?: string;
}

/**
 * 请求一次提醒：是否弹系统小窗、要不要出声、以及跨窗口去重都在主进程做
 * （见 services/desktop-notify.ts）。轮次完成的通知规则同时管小窗和提示音；
 * 权限/提问开关只管小窗，它们的提示音只看「通知提示音」。
 * 主进程返回的 `sound` 是「这一条归本窗口播放的音色」（去重后只有一个窗口拿到非 none）。
 *
 * 渲染层不自己判断，是因为同一条广播会送到所有窗口——各自判断就会重复弹通知、重复响。
 */
export function dispatchNotification(request: NotificationRequest): void {
  const api = window.electronAPI?.notify;
  if (!api) return;
  void api.dispatch(request).then((result) => {
    const sound: NotificationSound = result?.sound ?? "none";
    if (sound !== "none") playNotificationSound(sound);
  }).catch((error: unknown) => {
    // 提示音/通知是旁路能力，失败只记日志，不影响会话本身
    console.warn("[notify] 桌面通知发送失败:", (error as Error)?.message ?? error);
  });
}
