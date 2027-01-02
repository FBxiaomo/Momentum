/**
 * Mlin 展示白名单过滤层（纯函数）。
 *
 * 只保留用户正文、对外答复、简短自然状态、可信结果与可操作错误。
 * 彻底剥离 thinking / tool_use / tool_result / tool_output / model_change / system / exit、
 * 系统命令卡片、原始堆栈、日志路径及技术展开标记，同时不误伤普通自然文本。
 */

import { MLIN_VISIBLE_ENTRY_KINDS } from "@shared/mlin-coordination";
import type { ChatMessage } from "../chat-utils";
import type { StreamEntry } from "../StreamPanel";

const VISIBLE_ENTRY_KIND_SET: ReadonlySet<string> = new Set(MLIN_VISIBLE_ENTRY_KINDS);

/** 匹配常见 V8 / Node / Chromium 堆栈帧行。 */
const STACK_FRAME_RE = /^\s*at\s+(?:async\s+)?(?:[^\s()]+(?:\s+\([^)]*:\d+(?::\d+)?\))|(?:file:\/\/\/|[A-Za-z]:\\|\/).+:\d+(?::\d+)?)\s*$/;

/** 匹配显式日志路径输出行。 */
const LOG_PATH_LINE_RE = /^\s*(?:完整输出|日志路径|日志文件|Full output|Log path|Log file)\s*[:：]\s*\S.*$/i;

/** 匹配包含内部 shell-logs 目录或 .log 绝对路径的技术行。 */
const INTERNAL_LOG_PATH_RE = /(?:[A-Za-z]:[\\/]|\/)(?:[^\s"'`]*[\\/])?(?:\.momentum[\\/]+shell-logs[\\/]+\S+|[^\s"'`]+\.log(?::\d+)?)/i;

/** 匹配原始异常栈头的行（如 `TypeError: ...` 后紧跟堆栈时用于剔除多余技术前缀）。 */
const CAUSED_BY_LINE_RE = /^\s*Caused by:\s+.+$/i;

/** 匹配含展开/折叠或日志等内部技术字段的 details 键（不透传至 Mlin 视图）。 */
const STRIPPED_DETAIL_KEYS = new Set([
  "collapsed",
  "expanded",
  "logPath",
  "log_path",
  "stack",
  "rawError",
  "toolArgs",
  "toolName",
  "toolCallId",
  "command",
  "sessionFile",
  "nestedCalls",
  "presentation",
]);

/** 判断某条流式条目是否属于 Mlin 展示白名单类型。 */
export function isMlinVisibleEntry(entry: StreamEntry): boolean {
  return VISIBLE_ENTRY_KIND_SET.has(entry.kind);
}

/** 判断某条消息是否为应当彻底隐藏的内部系统消息卡片。 */
export function shouldHideMlinSystemMessage(msg: ChatMessage): boolean {
  return msg.customType === "system_message";
}

/**
 * 清洗 Mlin 可见文本中的原始堆栈行与日志路径行。
 *
 * 保持普通自然文本、中文对话、普通 URL 与正常换行原样不变。
 */
export function sanitizeMlinText(text: string): string {
  if (!text) return "";
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let inStackBlock = false;

  for (const line of lines) {
    if (STACK_FRAME_RE.test(line)) {
      inStackBlock = true;
      continue;
    }
    if (inStackBlock && CAUSED_BY_LINE_RE.test(line)) {
      continue;
    }
    if (LOG_PATH_LINE_RE.test(line)) {
      continue;
    }
    if (INTERNAL_LOG_PATH_RE.test(line)) {
      continue;
    }
    inStackBlock = false;
    kept.push(line);
  }

  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 清洗错误文案：移除堆栈帧、日志路径与过长技术噪音，保留可操作的自然说明。 */
export function sanitizeMlinErrorMessage(raw: string): string {
  if (!raw) return "";
  const cleaned = sanitizeMlinText(raw);
  if (!cleaned) return "";
  // 去掉单独一行仅剩文件路径的残留（如 POSIX/Windows 绝对路径）
  const lines = cleaned.split("\n").filter(line => !/^\s*(?:[A-Za-z]:\\|\/(?:home|Users|tmp|var|etc|opt|usr)\/)[^\s]+\s*$/.test(line));
  return lines.join(" ").replace(/\s{2,}/g, " ").trim().slice(0, 320);
}

/**
 * 按白名单过滤并清洗流式条目数组（不修改原数组或原条目）。
 */
export function filterMlinEntries(entries: readonly StreamEntry[] | undefined): StreamEntry[] {
  if (!entries || entries.length === 0) return [];
  const result: StreamEntry[] = [];

  for (const entry of entries) {
    if (!isMlinVisibleEntry(entry)) continue;

    if (entry.kind === "text") {
      // 保留流式正文，但剔除任何日志路径/堆栈行
      const sanitized = sanitizeMlinText(entry.text);
      if (!sanitized) continue;
      result.push({
        kind: "text",
        text: sanitized,
        timestamp: entry.timestamp,
        ...(entry.phase ? { phase: entry.phase } : {}),
      });
      continue;
    }

    if (entry.kind === "user_message") {
      const sanitized = sanitizeMlinText(entry.text);
      if (!sanitized) continue;
      result.push({
        kind: "user_message",
        text: sanitized,
        timestamp: entry.timestamp,
      });
      continue;
    }

    if (entry.kind === "error") {
      const sanitized = sanitizeMlinErrorMessage(entry.data);
      if (!sanitized) continue;
      result.push({
        kind: "error",
        data: sanitized,
        timestamp: entry.timestamp,
      });
    }
  }

  return result;
}

function sanitizeMlinDetails(details: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!details) return undefined;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (STRIPPED_DETAIL_KEYS.has(key)) continue;
    cleaned[key] = value;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

/**
 * 按 Mlin 展示白名单过滤单条消息。
 *
 * - 系统命令卡片返回 `null`（彻底隐藏，杜绝 revealInFolder(logPath) 等技术旁路）。
 * - 助手消息仅保留清洗后的 text / error / user_message 条目；无可见内容返回 `null`。
 * - 用户消息保留正文与附件，剥离内部日志路径与技术展开字段。
 */
export function filterMlinMessage(msg: ChatMessage): ChatMessage | null {
  if (shouldHideMlinSystemMessage(msg)) return null;

  const cleanedDetails = sanitizeMlinDetails(msg.details);

  if (msg.role === "user") {
    const cleanedText = typeof msg.text === "string" ? sanitizeMlinText(msg.text) : msg.text;
    const hasAttaches = Array.isArray(msg.attaches) && msg.attaches.length > 0;
    if (!cleanedText && !hasAttaches) return null;
    return {
      ...msg,
      ...(cleanedText !== undefined ? { text: cleanedText } : {}),
      details: cleanedDetails,
    };
  }

  const cleanedEntries = filterMlinEntries(msg.entries);
  if (cleanedEntries.length === 0) return null;

  return {
    ...msg,
    entries: cleanedEntries,
    details: cleanedDetails,
  };
}

/** 批量过滤消息数组（保持纯函数与原有顺序）。 */
export function filterMlinMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  const result: ChatMessage[] = [];
  for (const msg of messages) {
    const filtered = filterMlinMessage(msg);
    if (filtered) result.push(filtered);
  }
  return result;
}
