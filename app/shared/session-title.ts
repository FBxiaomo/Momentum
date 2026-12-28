export type SessionTitleResult =
  | { ok: true; title: string }
  | { ok: false; reason: "empty" | "no-model" | "busy" | "cancelled" | "failed" };

/** 首条消息用作回退标题（标题模型不可用时）的规范文本：折叠换行与连续空白。 */
export function fallbackSessionTitle(firstMessage: string): string {
  return firstMessage.replace(/\s+/gu, " ").trim();
}

/**
 * 旧版回退标题的形状：首条消息前 15 字 + "…"（超过 15 字时）。
 * 旧版把这个省略号写进了 session_info 的会话名本身，侧栏窄看不全无妨，顶部栏宽度足够时却也只剩前半段；
 * 列表读取时据此识别并还原成完整的首条消息。用户自己改过的名字不匹配这个形状，不受影响。
 */
export function isLegacyFallbackSessionTitle(name: string | undefined, firstMessage: string | undefined): boolean {
  if (!name || !firstMessage) return false;
  const chars = Array.from(fallbackSessionTitle(firstMessage).slice(0, 32));
  return chars.length > 15 && name === chars.slice(0, 15).join("") + "…";
}
