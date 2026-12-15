import { shallow } from "zustand/vanilla/shallow";
import type { StreamEntry } from "./StreamPanel";
import type { ChatMessage } from "./chat-utils";

/** Presentation only: never merge messages, entries or their context/action targets.
 * Called for visible rows, so streaming does not rescan the entire conversation.
 */
export function startsMessageIdentity(messages: readonly ChatMessage[], index: number): boolean {
  const message = messages[index];
  if (!message || message.role !== "ai" || !message.entries?.length) return true;
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const previous = messages[cursor]!;
    if (previous.role !== "ai") return true;
    // Empty streaming placeholders are not rendered and must not consume a heading.
    if (!previous.entries?.length) continue;
    return previous.turnOutcome !== undefined
      || previous.agentRole !== message.agentRole
      || previous.model !== message.model
      || previous.provider !== message.provider
      || !!previous.forwarded || !!message.forwarded
      || !!previous.outOfContext || !!message.outOfContext
      || !!previous.imageStripped || !!message.imageStripped
      || previous.customType !== message.customType;
  }
  return true;
}

/** 只让实际正在输出的文字取代“正在回复”，保留工具和等待操作的独立状态。 */
export function hasStreamingText(message: ChatMessage | undefined): boolean {
  const tail = message?.entries?.at(-1);
  return !!message?.streaming && message.role === "ai" && tail?.kind === "text" && !!tail.text.trim();
}

/** 只有末尾的单个公开文本块可独立刷新。涉及工具、提问、角色或结算的变化必须更新整轮。 */
export function isStreamingProse(message: ChatMessage | undefined): message is ChatMessage {
  return !!message && !message.customType && !message.stopReason && !message.turnOutcome
    && message.entries?.length === 1 && hasStreamingText(message);
}

function onlyProseChanged(previous: ChatMessage[], next: ChatMessage[]): boolean {
  if (previous.length !== next.length) return false;
  const before = previous.at(-1), after = next.at(-1);
  if (!isStreamingProse(before) || !isStreamingProse(after)) return false;
  const { entries: oldEntries, ...oldMeta } = before;
  const { entries: newEntries, ...newMeta } = after;
  const oldText = oldEntries?.[0], newText = newEntries?.[0];
  return oldText?.kind === "text" && newText?.kind === "text" && oldText.phase === newText.phase
    && oldText.source === newText.source && shallow(oldMeta, newMeta)
    && previous.every((message, index) => index === previous.length - 1 || message === next[index]);
}

/** 主面板订阅布局变化，末行自己订阅完整文本。只保留当前会话的引用，不拦截 store 写入。 */
export function createTimelineSelector(active = true) {
  let layout: ChatMessage[] | undefined;
  let latest: ChatMessage[] | undefined;
  return (messages: ChatMessage[] | undefined) => {
    if (latest === messages) return layout;
    // Keep new rows for delegation anchors. Activation creates a fresh selector.
    const tail = messages?.at(-1);
    const pending = !active && tail?.streaming && tail.role === "ai" && !tail.turnOutcome && !tail.stopReason
      && layout?.length === messages?.length && layout?.at(-1)?.id === tail.id;
    if (!pending && (!active || !layout || !messages || !onlyProseChanged(layout, messages))) layout = messages;
    latest = messages;
    return layout;
  };
}

/** Keep entry order and tool associations while separating actionable conclusions from process. */
export function assistantSegments(entries: readonly StreamEntry[], conclusions: readonly StreamEntry[]) {
  const selected = new Set(conclusions);
  const segments: Array<{ conclusion: boolean; entries: StreamEntry[] }> = [];
  for (const entry of entries) {
    const conclusion = selected.has(entry) && entry.kind === 'text';
    const last = segments.at(-1);
    if (last?.conclusion === conclusion) last.entries.push(entry);
    else segments.push({ conclusion, entries: [entry] });
  }
  return segments;
}
