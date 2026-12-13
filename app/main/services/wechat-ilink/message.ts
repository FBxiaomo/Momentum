/**
 * 入站消息的纯函数工具：去重、文本提取、游标推进、Markdown 降级。
 *
 * 这里的每个函数都不碰网络与磁盘，便于单测覆盖「线上真实发生过」的边界：
 * 游标为空不能覆盖、上游用新 message_id 重发同样文本、引用消息只有 id 没有正文。
 */

import crypto from "node:crypto";
import {
  ITEM_FILE,
  ITEM_IMAGE,
  ITEM_TEXT,
  ITEM_VIDEO,
  ITEM_VOICE,
  MESSAGE_TYPE_USER,
  type ILinkInboundMessage,
  type ILinkMessageItem,
} from "./types";

/** 去重窗口：24 小时。与官方 `.seen.json` 的 TTL 语义对齐。 */
export const DEDUP_TTL_SECONDS = 86_400;
/** 单账号保留的最大去重条数（防文件无限增长）。 */
export const DEDUP_MAX_ENTRIES = 1_000;

export interface DedupState {
  messageIds: Record<string, number>;
  order: string[];
}

export function createDedupState(messageIds: Record<string, number> = {}): DedupState {
  const order = Object.keys(messageIds).sort((a, b) => messageIds[a]! - messageIds[b]!);
  return { messageIds: { ...messageIds }, order };
}

/**
 * 返回 true 表示「已见过、应丢弃」；否则记录并返回 false。
 *
 * 同时按时间 TTL 与条数上限淘汰，两者都要做：
 * 只按条数淘汰时，低频账号的历史 id 会永久留存；只按时间淘汰时，突发流量会撑爆文件。
 */
export function isDuplicateMessage(state: DedupState, messageId: string, nowSeconds: number): boolean {
  if (!messageId) return false;
  const seenAt = state.messageIds[messageId];
  if (seenAt !== undefined && nowSeconds - seenAt < DEDUP_TTL_SECONDS) return true;

  state.messageIds[messageId] = nowSeconds;
  state.order.push(messageId);

  // 时间淘汰 + 条数淘汰合并成一趟
  while (state.order.length > 0) {
    const oldest = state.order[0]!;
    const timestamp = state.messageIds[oldest];
    const expired = timestamp === undefined || nowSeconds - timestamp >= DEDUP_TTL_SECONDS;
    if (!expired && state.order.length <= DEDUP_MAX_ENTRIES) break;
    state.order.shift();
    delete state.messageIds[oldest];
  }
  return false;
}

/** 序列化为可落盘形态。 */
export function serializeDedupState(state: DedupState, nowSeconds: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of state.order) {
    const timestamp = state.messageIds[id];
    if (timestamp !== undefined && nowSeconds - timestamp < DEDUP_TTL_SECONDS) out[id] = timestamp;
  }
  return out;
}

/**
 * 内容指纹二级去重。
 *
 * 上游会用**新的 message_id 重发相同文本**（实测，官方插件没有针对这种情况的去重），
 * 只靠 message_id 会重复回复。同一条消息的 create_time_ms 一致，所以把时间戳纳入指纹，
 * 既拦得住重发，又不会误伤用户真的连发两次同样的话。
 */
export function contentFingerprint(senderId: string, text: string, createTimeMs?: number): string {
  const digest = crypto.createHash("md5").update(text, "utf8").digest("hex");
  const suffix = typeof createTimeMs === "number" && createTimeMs > 0 ? `:${createTimeMs}` : "";
  return `content:${senderId}:${digest}${suffix}`;
}

/** 从 item_list 提取可读文本（含媒体占位符），供 Agent 理解上下文。 */
export function extractInboundText(items: ILinkMessageItem[] | undefined): string {
  if (!Array.isArray(items)) return "";
  const parts: string[] = [];
  for (const item of items) {
    switch (item.type) {
      case ITEM_TEXT: {
        const text = item.text_item?.text;
        if (typeof text === "string" && text.trim()) parts.push(text);
        break;
      }
      case ITEM_VOICE: {
        // 有语音转文字时不必下载音频，直接用识别结果。
        const recognized = item.voice_item?.text;
        if (typeof recognized === "string" && recognized.trim()) parts.push(recognized);
        else parts.push("[语音]");
        break;
      }
      case ITEM_IMAGE:
        parts.push("[图片]");
        break;
      case ITEM_FILE:
        parts.push(`[文件] ${item.file_item?.file_name ?? ""}`.trim());
        break;
      case ITEM_VIDEO:
        parts.push("[视频]");
        break;
      default:
        break;
    }
  }
  return parts.join("\n").trim();
}

/**
 * 引用消息前缀。
 *
 * iLink 的 `ref_msg` 有多种形态：正文内联、只有 title、只有 id（新版微信客户端常见）。
 * 只有 id 时无法还原正文——标成 `[引用: msg <id>]` 而不是静默丢弃，让模型至少知道
 * 「这条是在回复某条消息」。
 */
export function quotedPrefix(item: ILinkMessageItem): string {
  const ref = item.ref_msg;
  if (!ref) return "";
  const title = String(ref.title ?? "").trim();
  const refItem = ref.message_item;
  if (refItem && [ITEM_IMAGE, ITEM_VIDEO, ITEM_FILE, ITEM_VOICE].includes(refItem.type ?? -1)) {
    return title ? `[引用媒体: ${title}]` : "[引用媒体]";
  }
  const body = refItem ? extractInboundText([refItem]) : "";
  const parts = [title, body].filter((part) => part.length > 0);
  if (parts.length > 0) return `[引用: ${parts.join(" | ")}]`;
  const id = String(refItem?.msg_id ?? ref.svr_id ?? "").trim();
  return id ? `[引用: msg ${id}]` : "";
}

/**
 * 游标推进。
 *
 * **只有返回值非空时才覆盖本地值**——空值保持旧游标。官方实现如此，且这是唯一安全的做法：
 * 把游标覆盖成空串会导致下一次长轮询从头开始，整段历史消息被重放。
 */
export function advanceCursor(current: string, next: string | undefined): string {
  const value = typeof next === "string" ? next.trim() : "";
  return value.length > 0 ? value : current;
}

/** 判断消息是否需要处理：只处理用户发出的（bot 自己的回显要跳过）。 */
export function isInboundUserMessage(message: ILinkInboundMessage): boolean {
  if (message.message_type !== MESSAGE_TYPE_USER) return false;
  const from = String(message.from_user_id ?? "").trim();
  return from.length > 0;
}

/** 取会话对端 ID：私聊场景就是发送者本人。 */
export function peerIdOf(message: ILinkInboundMessage): string {
  return String(message.from_user_id ?? "").trim();
}

/**
 * Markdown → 微信可读文本。
 *
 * 微信客户端只渲染粗体与代码块，不渲染表格/标题/图片。这里做保守降级：
 * - 图片语法整段删除（渲染成裸 URL 反而干扰对话）
 * - 标题去掉 `#`，保留文字
 * - 表格规则行删除，内容行保留（用 ` | ` 连接可读性尚可）
 * - 代码围栏与行内代码保留（微信能显示等宽文本）
 */
export function toWechatText(markdown: string): string {
  if (!markdown) return "";
  const lines = markdown.split(/\r?\n/);
  const output: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      output.push(line.trim());
      continue;
    }
    if (inFence) {
      output.push(line);
      continue;
    }
    // 表格分隔行（|---|:--:|）整行丢弃
    if (/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line)) continue;
    const withoutImage = line.replace(/!\[[^\]]*\]\([^)]*\)/g, "").trimEnd();
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(withoutImage);
    output.push(heading ? heading[1]! : withoutImage);
  }
  return output.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 按上限切分文本，优先在段落/换行处断开，避免把代码块或句子拦腰截断。
 * 微信单条文本过长会被服务端拒绝，且一次性刷屏体验差。
 */
export function splitForWechat(text: string, maxLength: number): string[] {
  const limit = Math.max(64, Math.floor(maxLength));
  if (text.length <= limit) return text ? [text] : [];

  const chunks: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    // 从后往前找可读断点：段落 > 换行 > 句末标点 > 空格
    const breakpoints = [
      window.lastIndexOf("\n\n"),
      window.lastIndexOf("\n"),
      Math.max(window.lastIndexOf("。"), window.lastIndexOf("！"), window.lastIndexOf("？")),
      Math.max(window.lastIndexOf("."), window.lastIndexOf("!")),
      window.lastIndexOf(" "),
    ].filter((index) => index > limit * 0.5);
    const cut = breakpoints.length > 0 ? Math.max(...breakpoints) + 1 : limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter((chunk) => chunk.length > 0);
}
