import { shallow } from "zustand/vanilla/shallow";
import type { StreamEntry } from "./StreamPanel";
import type { ChatMessage } from "./chat-utils";

/** Match either the persisted Pi entry or its live id, including repeated interruptions. */
export function matchesContinuation(message: ChatMessage, target?: string): boolean {
  return !!target && message.role === "ai" && (message.entryId === target ||
    String(message.id) === target || message.continuationOfTurnId === target);
}

function plainAssistant(message: ChatMessage) {
  return message.role === "ai" && !message.agentRole && !message.forwarded && !message.customType &&
    !message.imageStripped && !message.outOfContext;
}

// Reuse unchanged history projections so mixed tool/text frames can reuse the turn selector.
const projections = new WeakMap<ChatMessage, { previous: ChatMessage; row: ChatMessage }>();

/** Only concatenate adjacent public prose in the view. Keep the original Pi rows
 * intact for transcript, tools and rewind, and the latest id for streaming. */
export function mergeContinuationText(messages: ChatMessage[]): ChatMessage[] {
  let view: ChatMessage[] | undefined;
  for (let i = 0; i < messages.length; i++) {
    const next = messages[i]!;
    const previous = view ? view.at(-1) : messages[i - 1];
    const modelSteps = next.continuationOfTurnId
      ? previous?.entries?.filter(entry => entry.kind === "model_change") ?? [] : [];
    if (next.continuationOfTurnId && previous && matchesContinuation(previous, next.continuationOfTurnId) &&
        plainAssistant(previous) && plainAssistant(next) &&
        previous.entries?.length === 1 + modelSteps.length && next.entries?.length === 1) {
      const left = previous.entries.find(entry => entry.kind !== "model_change")!, right = next.entries[0]!;
      if (left.kind === "text" && right.kind === "text" &&
          (left.phase === "commentary") === (right.phase === "commentary")) {
        view ??= messages.slice(0, i);
        const cached = projections.get(next);
        if (cached?.previous === previous) view[view.length - 1] = cached.row;
        else {
          const row = { ...next, continuationPrefix: left.text,
            continuationDisplayId: previous.continuationDisplayId ?? previous.id,
            entries: [...modelSteps, { ...right, text: left.text + right.text }] };
          projections.set(next, { previous, row });
          view[view.length - 1] = row;
        }
        continue;
      }
    }
    view?.push(next);
  }
  return view ?? messages;
}

/** Called for visible rows, so streaming does not rescan the entire conversation. */
export function startsMessageIdentity(messages: readonly ChatMessage[], index: number): boolean {
  const message = messages[index];
  if (!message || message.role !== "ai" || !message.entries?.length) return true;
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const previous = messages[cursor]!;
    if (previous.role !== "ai") return true;
    // Empty streaming placeholders are not rendered and must not consume a heading.
    if (!previous.entries?.length) continue;
    if (plainAssistant(previous) && plainAssistant(message) && matchesContinuation(previous, message.continuationOfTurnId)) return false;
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
  // The projected row also contains a model step and renders through the process slices.
  if (after.continuationOfTurnId && next.at(-2)?.entries?.some(entry => entry.kind === "model_change")) return false;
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
      && layout?.length === messages?.length && layout?.at(-1)?.id === tail.id
      && !(tail.entries?.some(entry => entry.kind === "model_change") && tail.entries?.length !== layout?.at(-1)?.entries?.length);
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
