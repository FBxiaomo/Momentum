import { matchesContinuation } from "./chat-message-presentation";
import { hasVisibleProcessFailure } from "./execution-process-model";
import { collectDeliveries, type DeliveryRow } from "./chat-delivery";
import { uiI18n } from "../lib/i18n";
import type { ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";

export interface TurnPresentation {
  key: string;
  first: number;
  last: number;
  indices: readonly number[];
  finalEntries: Map<number, StreamEntry[]>;
  durationMs?: number;
  active?: boolean;
  interrupted?: boolean;
  failed?: boolean;
  /** Interrupted/no-final executions retain their original interleaved presentation. */
  preserveSegments?: boolean;
  hasModelChange?: boolean;
}

/** Explicit markers survive reloads. Legacy notifications split only after a terminal reply. */
function startsExecution(message: ChatMessage, previousAi?: ChatMessage): boolean {
  if (message.role !== "user") return false;
  if (!message.customType) return true;
  if (message.customType !== "system_message") return false;
  if (typeof message.details?.startsExecution === "boolean") return message.details.startsExecution;
  const kind = String(message.details?.kind);
  if (["project-created", "direct-create", "flow"].includes(kind)) return true;
  return ["delegation", "shell"].includes(kind) && !!previousAi && !previousAi.streaming
    && (previousAi.turnOutcome !== undefined || previousAi.stopReason === "stop")
    && !!previousAi.entries?.some(entry => entry.kind === "text" && entry.phase !== "commentary");
}

/** Same boundaries drive folding and the live clock, including system-triggered runs. */
function executionGroups(messages: readonly ChatMessage[]): Array<{ start?: ChatMessage; indices: number[] }> {
  const groups: Array<{ start?: ChatMessage; indices: number[] }> = [];
  let group: { start?: ChatMessage; indices: number[] } = { indices: [] };
  let previousAi: ChatMessage | undefined;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    if (startsExecution(message, previousAi)) {
      groups.push(group);
      group = { start: message, indices: [] };
      previousAi = undefined;
    } else if (message.role === "ai") {
      // Completed runs may be followed by automatic output without a visible trigger.
      if (previousAi?.turnOutcome !== undefined && !(message.continuationOfTurnId &&
          group.indices.some(i => matchesContinuation(messages[i]!, message.continuationOfTurnId)))) {
        groups.push(group);
        group = { indices: [] };
      }
      group.indices.push(index);
      previousAi = message;
    } else if (group.indices.length && message.customType === "system_message") group.indices.push(index);
  }
  groups.push(group);
  return groups;
}

function groupIsActive(messages: readonly ChatMessage[], indices: readonly number[], busy: boolean): boolean {
  if (!busy) return false;
  const lastAi = [...indices].reverse().find(i => messages[i]!.role === "ai");
  if (lastAi === undefined) return true;
  const last = messages[lastAi]!;
  return last.turnOutcome !== "cancelled" && last.turnOutcome !== "failed" && last.stopReason !== "aborted";
}

function groupIsTerminal(messages: readonly ChatMessage[], indices: readonly number[]): boolean {
  const lastAi = [...indices].reverse().find(i => messages[i]!.role === "ai");
  if (lastAi === undefined) return true;
  const last = messages[lastAi]!;
  return !!last.turnOutcome || ["stop", "error", "aborted"].includes(last.stopReason ?? "");
}

/** User/system-triggered segments stay in one execution through settlement and history reload. */
function presentationGroups(messages: readonly ChatMessage[], busy: boolean, resumingTurnId?: string): Array<{ start?: ChatMessage; indices: number[]; active: boolean }> {
  const groups: Array<{ start?: ChatMessage; indices: number[] }> = [];
  for (const group of executionGroups(messages)) {
    const previous = groups.at(-1);
    if (previous && !groupIsTerminal(messages, previous.indices)) previous.indices.push(...group.indices);
    else groups.push(group);
  }
  return groups.map((group, index) => ({ ...group,
    active: index === groups.length - 1 && (groupIsActive(messages, group.indices, busy) ||
      (busy && !!resumingTurnId && group.indices.some(i => matchesContinuation(messages[i]!, resumingTurnId)))),
  }));
}

/** A finished model/tool step alone is not an authoritative conclusion. */
function selectFinalEntries(messages: readonly ChatMessage[], indices: number[], lastAi: number, interrupted: boolean, failed: boolean): Map<number, StreamEntry[]> {
  const result = new Map<number, StreamEntry[]>();
  if (failed) {
    // 已公开的正文和错误留在原位置，工具、输出和思考收进可回看的执行过程。
    for (const index of indices) {
      const entries = messages[index]!.entries ?? [];
      const visible = entries.filter(entry => entry.kind === "text" || entry.kind === "error");
      if (visible.length) result.set(index, visible.length === entries.length ? entries : visible);
    }
    return result;
  }
  const last = messages[lastAi]!;
  const terminal = (!last.stopReason || last.stopReason === 'stop') &&
    (last.turnOutcome === 'completed' || (!last.streaming && last.stopReason === 'stop'));
  if (!interrupted && (!terminal || (last.turnOutcome && last.turnOutcome !== 'completed'))) return result;
  // A tagged fragment from the aborted request must not hide the resumed answer.
  let taggedIndex: number | undefined;
  for (let n = indices.length - 1; n >= 0; n--) {
    const i = indices[n]!;
    if (messages[i]!.entries?.some(e => e.kind === "text" && e.phase === "final_answer")) {
      taggedIndex = i;
      break;
    }
    if (messages[i]!.continuationOfTurnId) break;
  }
  // Only the latest conclusion stays outside the unified completed process.
  const finalIndex = taggedIndex ?? lastAi;
  for (const index of indices) {
    if (messages[index]!.role !== 'ai' || index !== finalIndex) continue;
    const entries = messages[index]!.entries ?? [];
    const selected = entries.filter(e => e.kind === 'text' &&
      (taggedIndex !== undefined ? e.phase === 'final_answer' : !interrupted && e.phase !== 'commentary'));
    // 普通历史回复保持原引用，流式尾部变化时不让每条历史消息重新排版。
    if (selected.length) result.set(index, selected.length === entries.length ? entries : selected);
  }
  return result;
}

type TurnTiming = { first: number; startedAt: number; durationMs?: number; active: boolean };

export function buildFinalAnswerEntries(messages: readonly ChatMessage[], busy: boolean): Map<number, StreamEntry[]> {
  return buildChatPresentation(messages, busy).finalAnswerEntries;
}

export function buildTurnTimings(messages: readonly ChatMessage[], busy: boolean): Map<number, TurnTiming> {
  return buildChatPresentation(messages, busy).turnTimings;
}

function messageTime(message: ChatMessage): number {
  return message.piTs ?? message.timestamp;
}

function turnDuration(messages: readonly ChatMessage[], first: number, lastIndex: number, startMessage?: ChatMessage): number | undefined {
  const last = messages[lastIndex]!;
  const start = messageTime(startMessage ?? messages[first]!);
  const end = messageTime(last) + (last.durationMs ?? 0);
  const interrupted = last.turnOutcome ? last.turnOutcome === "cancelled" : last.stopReason === "aborted";
  const fallback = interrupted ? Math.max(0, messageTime(last) - start) : undefined;
  return last.turnDurationMs ?? (last.durationMs !== undefined && end >= start ? end - start : fallback);
}

/** Presentation only: original messages, entry IDs and tool associations stay intact. */
export function buildTurnPresentations(messages: readonly ChatMessage[], busy: boolean): Map<number, TurnPresentation> {
  return buildChatPresentation(messages, busy).turnPresentations;
}

/** 一次划分执行轮次，让用时、结论、过程折叠使用同一份边界和条目。 */
export function buildChatPresentation(messages: readonly ChatMessage[], busy: boolean, resumingTurnId?: string) {
  const turnTimings = new Map<number, TurnTiming>();
  const deliveries = new Map<number, DeliveryRow>();
  const finalAnswerEntries = new Map<number, StreamEntry[]>();
  // Failed replies remain visible, but must never be marked as authoritative conclusions.
  const failedVisibleEntries = new Map<number, StreamEntry[]>();
  const result = new Map<number, TurnPresentation>();
  const finish = (indices: number[], userStart: ChatMessage | undefined, active: boolean) => {
    if (!indices.length) return;
    // Notifications delivered after the last reply remain independent events.
    const lastAi = [...indices].reverse().find(i => messages[i]!.role === "ai");
    if (lastAi === undefined) return;
    indices = indices.filter(i => i <= lastAi);
    const first = indices[0]!;
    const durationMs = active ? undefined : turnDuration(messages, first, lastAi, userStart);
    const timing = { first, startedAt: messageTime(userStart ?? messages[first]!), durationMs, active };
    for (const index of indices) if (messages[index]!.role === "ai") turnTimings.set(index, timing);
    const last = messages[lastAi]!;
    // Shutdown can leave a saved tool step without a terminal assistant message.
    const restoredInterruption = !active && last.fromHistory && !last.turnOutcome &&
      (last.stopReason === "aborted" || last.stopReason === "toolUse" || last.stopReason === "pending");
    const interrupted = !!restoredInterruption || (last.turnOutcome ? last.turnOutcome === "cancelled" : last.stopReason === "aborted");
    const failed = last.turnOutcome === "failed" || (!last.turnOutcome && last.stopReason === "error");
    const finalEntries = active ? new Map<number, StreamEntry[]>() : selectFinalEntries(messages, indices, lastAi, interrupted, failed);
    for (const [index, entries] of finalEntries) (failed ? failedVisibleEntries : finalAnswerEntries).set(index, entries);
    collectDeliveries(deliveries, messages, indices, userStart?.text, finalEntries, active || interrupted);
    if (active) {
      const turn = { key: String(messages[first]!.continuationDisplayId ?? messages[first]!.id), first, last: lastAi, indices, finalEntries, active: true };
      for (const i of indices) result.set(i, turn);
      return;
    }
    const terminal = (!last.stopReason || last.stopReason === "stop") && (last.turnOutcome === "completed" || (!last.streaming && last.stopReason === "stop"));
    const hasModelChange = indices.some(i => messages[i]!.entries?.some(entry => entry.kind === "model_change"));
    if (!last.emptyReply && !failed && !hasModelChange && !interrupted && !terminal) return;
    if (indices.some(i => {
      const m = messages[i]!;
      return m.agentRole || m.forwarded || m.outOfContext || m.imageStripped;
    })) return;
    if (!indices.some(i => messages[i]!.customType || (messages[i]!.entries ?? []).some(e => !finalEntries.get(i)?.includes(e)))) return;
    // Missing tool results stay explicit as unfinished records inside the replay.
    const turn = { key: String(messages[first]!.continuationDisplayId ?? messages[first]!.id), first, last: indices.at(-1)!, indices, finalEntries, durationMs, interrupted,
      ...(failed ? { failed: true } : {}),
      ...(hasModelChange ? { hasModelChange } : {}),
      preserveSegments: !failed && !restoredInterruption && finalEntries.size === 0 &&
        (!hasModelChange || indices.some(i => messages[i]!.entries?.some(entry => entry.kind === "text"))) };
    for (const i of indices) result.set(i, turn);
  };
  for (const group of presentationGroups(messages, busy, resumingTurnId)) finish(group.indices, group.start, group.active);
  return { turnTimings, turnPresentations: result, finalAnswerEntries, failedVisibleEntries, deliveries };
}

/** An active turn has no final entries. Its text may change without invalidating
 * the boundaries or durations of any earlier turn. Never reuse across a reorder. */
export function createPresentationSelector() {
  let previous: readonly ChatMessage[] | undefined;
  let presentation: ReturnType<typeof buildChatPresentation> | undefined;
  return (messages: readonly ChatMessage[], busy: boolean, resumingTurnId?: string) => {
    const tail = messages.at(-1);
    const old = previous?.at(-1);
    const end = messages.length - 1;
    if (busy && presentation?.turnPresentations.get(end)?.active && previous?.length === messages.length &&
        tail?.role === "ai" && old?.role === "ai" && old.streaming && tail.streaming &&
        tail.id === old.id && tail.continuationOfTurnId === old.continuationOfTurnId && tail.timestamp === old.timestamp && tail.piTs === old.piTs &&
        !tail.turnOutcome && !tail.stopReason && messages.every((row, i) => i === end || previous![i] === row)) {
      previous = messages;
      return presentation;
    }
    previous = messages;
    presentation = buildChatPresentation(messages, busy, resumingTurnId);
    return presentation;
  };
}

/** Mlin 顶部已表达思考状态。只有可回看的操作、说明或中断才需要过程入口。 */
export function hasMlinReplay(messages: readonly ChatMessage[], turn: TurnPresentation): boolean {
  if (turn.active) return false;
  if (turn.preserveSegments) return false;
  if (turn.hasModelChange) return true;
  if (turn.interrupted || turn.failed) return true;
  return turn.indices.some(index => {
    const row = messages[index]!;
    const final = turn.finalEntries.get(index);
    return row.customType || row.entries?.some(entry => entry.kind !== "thinking" && !final?.includes(entry));
  });
}

/** 只延续本次刚刚显示过的公开说明，历史轮次和失败步骤仍默认收起。 */
export function retainVisibleProgress(messages: readonly ChatMessage[], turn: TurnPresentation): boolean {
  if (turn.active || turn.interrupted || turn.failed || turn.preserveSegments || !turn.finalEntries.size) return false;
  let prose = false;
  for (const index of turn.indices) {
    for (const entry of messages[index]?.entries ?? []) {
      if (hasVisibleProcessFailure(entry)) return false;
      if ((entry.kind === "text" && entry.text.trim() && !turn.finalEntries.get(index)?.includes(entry))
          || (entry.kind === "tool_use" && entry.name === "ask_user")) prose = true;
    }
  }
  return prose;
}

export function executionLabel(durationMs: number | undefined, english: boolean, running = false, interrupted = false): string {
  if (interrupted) {
    if (durationMs === undefined) return uiI18n.t("ui.ChatPanel.interruptedProcess", { lng: english ? "en" : "zh-CN" });
    return uiI18n.t("ui.ChatPanel.interruptedTime", { lng: english ? "en" : "zh-CN", seconds: Math.max(0, Math.floor(durationMs / 1000)) });
  }
  if (durationMs === undefined) return uiI18n.t("ui.ChatPanel.executionProcess", { lng: english ? "en" : "zh-CN" });
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(seconds / 60);
  return uiI18n.t(running ? "ui.ChatPanel.runningTime" : "ui.ChatPanel.elapsedTime", { lng: english ? "en" : "zh-CN", minutes, seconds: seconds % 60 });
}

export function runningTurnPosition(messages: readonly ChatMessage[]): { first: number; startedAt: number } | undefined {
  const group = presentationGroups(messages, true).at(-1)!;
  const first = group.indices.find(index => messages[index]!.role === "ai") ?? -1;
  const start = group.start ?? (first >= 0 ? messages[first] : undefined);
  return start ? { first, startedAt: start.piTs ?? start.timestamp } : undefined;
}
