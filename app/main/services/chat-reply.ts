import type { Context, ModelThinkingLevel, ThinkingLevel } from "@earendil-works/pi-ai";
import { hasVisibleText } from "../../shared/empty-reply";
import { foldableTools } from "./early-context";

/** Lower effort only on the extra request. Don't switch thinking on or select an unsupported level. */
export function recoveryEffort(current: unknown, supported: readonly ModelThinkingLevel[]): ThinkingLevel | undefined {
  const levels = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
  const index = levels.findIndex(level => level === current);
  return levels.slice(0, Math.min(3, Math.max(0, index))).reverse().find(level => supported.includes(level));
}

// A long inspection can be legitimate. Give a small reminder rather than ending
// it or executing a different tool. Text, edits and new user input reset the count.
function needsProgressCheck(messages: Context["messages"]): boolean {
  let rounds = 0, repeat = 0, lastRead: string | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "toolResult" || message.role === "system") continue;
    if (message.role !== "assistant" || message.stopReason !== "toolUse"
        || message.content.some(block => block.type === "text" && hasVisibleText(block.text))) break;
    const calls = message.content.filter(block => block.type === "toolCall");
    if (!calls.length || calls.some(call => !foldableTools.has(call.name))) break;
    rounds++;
    if (repeat === rounds - 1 && calls.length === 1 && calls[0]!.name === "read") {
      const key = JSON.stringify(calls[0]!.arguments);
      if (!repeat || key === lastRead) repeat++;
      lastRead = key;
    }
  }
  return (repeat > 0 && repeat % 3 === 0) || (rounds > 0 && rounds % 12 === 0);
}

/** A provider-only tail instruction keeps the user's transcript and the cached prefix intact. */
export function chatReplyContext(context: Context, recovering: boolean): Context {
  if (!recovering && !needsProgressCheck(context.messages)) return context;
  const content = recovering
    ? "上次没有返回答复。请直接承接已有工具结果，避免重复操作。若仍需执行，先完成下一步；否则简短说明实际结果或阻碍。"
    : "请检查已有进展，避免重复读取相同内容。信息足够时直接推进原任务，仍有阻碍时简短说明。";
  return { ...context, messages: [...context.messages, { role: "system", content, timestamp: Date.now() }] };
}
