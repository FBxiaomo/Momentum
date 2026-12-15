/**
 * 从会话条目里提取「自动审查需要的精简上下文」。
 *
 * 只取两项信息，且都来自用户可见的部分：
 * - 用户当前这一轮的目标（最近一条 user 消息）
 * - 本轮已执行的动作（最近几条工具调用的名字与关键参数）
 *
 * 刻意不取：助手隐藏推理过程、完整工具输出、历史全部对话。审查器要判断的是
 * 「这个操作是否服务于用户当前目标」，给它过多历史只会淹没判据。
 *
 * 条目结构由 Pi SDK 决定，这里全部按结构容错读取——取不到就当没有，
 * 绝不让审查因为解析异常而中断。
 */

export interface ReviewContextSlice {
  userGoal?: string;
  recentActions?: string;
}

interface EntryLike {
  type?: unknown;
  message?: { role?: unknown; content?: unknown; toolName?: unknown } | null;
  /** 部分条目把工具名放在顶层。 */
  toolName?: unknown;
  name?: unknown;
}

const GOAL_MAX_CHARS = 400;
const ACTION_LIMIT = 6;
const ACTION_TARGET_MAX_CHARS = 80;

function asEntry(value: unknown): EntryLike | null {
  return value && typeof value === "object" ? (value as EntryLike) : null;
}

/** 取消息文本。内容可能是字符串，也可能是文本/工具块数组。 */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as { type?: unknown; text?: unknown };
    if (item.type === "text" && typeof item.text === "string") parts.push(item.text);
  }
  return parts.join("\n").trim();
}

/** 工具调用的关键参数：能说明这次操作动了什么的最小信息。 */
function actionSummary(name: string, content: unknown): string {
  let target = "";
  if (Array.isArray(content)) {
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const item = block as { type?: unknown; input?: unknown };
      if (item.type !== "tool_use" && item.type !== "tool_call") continue;
      const input = item.input;
      if (input && typeof input === "object") {
        const fields = input as Record<string, unknown>;
        const picked = fields.command ?? fields.file_path ?? fields.path ?? fields.query ?? fields.url;
        if (typeof picked === "string") target = picked;
      }
    }
  }
  const trimmed = target.length > ACTION_TARGET_MAX_CHARS ? `${target.slice(0, ACTION_TARGET_MAX_CHARS)}…` : target;
  return trimmed ? `${name}(${trimmed})` : name;
}

export function extractReviewContext(entries: unknown): ReviewContextSlice | undefined {
  if (!Array.isArray(entries)) return undefined;

  let userGoal: string | undefined;
  const actions: string[] = [];

  // 倒序遍历：最近的消息先行，凑够就停，避免把整个会话扫一遍。
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = asEntry(entries[i]);
    if (!entry || entry.type !== "message" || !entry.message) continue;
    const message = entry.message;
    const role = message.role;

    if (role === "user" && !userGoal) {
      const text = contentText(message.content);
      if (text) userGoal = text.length > GOAL_MAX_CHARS ? `${text.slice(0, GOAL_MAX_CHARS)}…` : text;
      if (userGoal) break;
      continue;
    }

    if (role === "assistant" && actions.length < ACTION_LIMIT) {
      const toolName = typeof message.toolName === "string" ? message.toolName
        : typeof entry.toolName === "string" ? entry.toolName
        : typeof entry.name === "string" ? entry.name
        : "";
      if (toolName) actions.push(actionSummary(toolName, message.content));
      else if (Array.isArray(message.content)) {
        // Pi 将多次工具调用放在 assistant.content 中，按时间倒序取最近几次。
        for (const block of [...message.content].reverse()) {
          if (actions.length >= ACTION_LIMIT) break;
          if (block?.type === "toolCall" && typeof block.name === "string") {
            actions.push(actionSummary(block.name, [{ type: "tool_call", input: block.arguments }]));
          }
        }
      }
    }
  }

  if (!userGoal && actions.length === 0) return undefined;
  return {
    userGoal,
    // 倒序收集后翻正，读起来才是执行顺序。
    recentActions: actions.length ? actions.reverse().join("、") : undefined,
  };
}
