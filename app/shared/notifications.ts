/**
 * 桌面通知与提示音的设置口径（主进程落盘、渲染层消费，两侧共用一份定义）。
 *
 * - 落盘字段见 `em-settings-schema` 的 `notifications.*` 分组；
 * - 提示音由渲染层用 Web Audio 合成（见 `renderer/src/lib/notification-sound.ts`），
 *   这里只存「音色 id」，不涉及任何音频资源路径，打包不会丢资源。
 */

/** 轮次完成通知的时机 */
export type NotificationTurnMode = "always" | "unfocused" | "off";

/** 提示音音色（none = 不播放） */
export type NotificationSound = "none" | "default" | "crisp" | "soft";

export const NOTIFICATION_TURN_MODES: readonly NotificationTurnMode[] = ["always", "unfocused", "off"];
export const NOTIFICATION_SOUNDS: readonly NotificationSound[] = ["none", "default", "crisp", "soft"];

/** 默认值：仅在窗口未聚焦时提醒、权限/提问通知开启、提示音「默认」 */
export const DEFAULT_NOTIFICATION_TURN_MODE: NotificationTurnMode = "unfocused";
export const DEFAULT_NOTIFICATION_SOUND: NotificationSound = "default";

export function readNotificationTurnMode(raw: unknown): NotificationTurnMode {
  return NOTIFICATION_TURN_MODES.find(mode => mode === raw) ?? DEFAULT_NOTIFICATION_TURN_MODE;
}

export function readNotificationSound(raw: unknown): NotificationSound {
  return NOTIFICATION_SOUNDS.find(sound => sound === raw) ?? DEFAULT_NOTIFICATION_SOUND;
}
