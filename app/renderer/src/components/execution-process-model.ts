import { thinkingLevelLabel } from "../lib/thinking-options";
import type { ContinuationModel, ContinuationModelChange } from "@shared/continuation";
import type { NestedToolCalls } from "@shared/nested-calls";
import type { ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";
import type { TurnPresentation } from "./chat-turn-presentation";
import { toolActivity, type ActivityState } from "./tool-activity";
import { uiText } from "../lib/i18n";
import { isFullAccessRequiredBlock, isQuietSystemProtectionBlock } from "../lib/tool-result-text";

export interface ProcessChunk { message: ChatMessage; entries: StreamEntry[] }
export interface ProcessRecord {
  key: string;
  message: ChatMessage;
  entries: StreamEntry[];
  text: string;
  fullText: string;
  icon: string;
  state: ActivityState;
  action?: string;
  label?: string;
  depth?: number;
  nested?: NestedToolCalls["calls"][number];
  durationMs?: number;
}

export interface ProcessGroup {
  records: ProcessRecord[];
  toolCount: number;
}

/** 统计思考、工具调用和模型变更，工具输出及结果随原调用展示。 */
export function countExecutionSteps(entries?: readonly StreamEntry[]): number {
  let count = 0;
  for (const entry of entries ?? []) {
    if (entry.kind === "thinking" || entry.kind === "tool_use" || entry.kind === "model_change") count++;
  }
  return count;
}

/** 同类工具之间的思考留在组内，正文、模型变更和不同工具操作保留各自的顺序。 */
export function groupProcessRecords(records: readonly ProcessRecord[]): ProcessGroup[] {
  const groups: ProcessGroup[] = [];
  for (const record of records) {
    const last = groups.at(-1);
    const head = last?.records[0];
    if (record.depth && last) {
      last.records.push(record);
      continue;
    }
    if (last && record.icon === "thinking" && head?.icon === "thinking") {
      last.records[0] = { ...head, entries: [...head.entries, ...record.entries], state: record.state };
      continue;
    }
    if (record.action) {
      const afterThinking = head?.icon === "thinking";
      const previous = groups.at(afterThinking ? -2 : -1);
      const first = previous?.records[0];
      if (previous && first?.action === record.action && first.label === record.label) {
        if (afterThinking) previous.records.push(...groups.pop()!.records);
        previous.records.push(record);
        previous.toolCount++;
        continue;
      }
    }
    groups.push({ records: [record], toolCount: record.action ? 1 : 0 });
  }
  return groups;
}

export function modelChangeLabel({ from, to }: ContinuationModelChange): string {
  const format = (model: ContinuationModel) => {
    const name = model.name || model.model || "";
    return model.thinkingLevel ? name + " (" + thinkingLevelLabel(model.thinkingLevel) + ")" : name;
  };
  return from.model ? uiText("ui.ChatPanel.continuationModelChanged", { v0: format(from), v1: format(to) })
    : uiText("ui.ChatPanel.continuationModelChangedTo", { v0: format(to) });
}

export function hasVisibleProcessFailure(entry: StreamEntry): boolean {
  if (entry.kind === "error") return true;
  if (entry.kind === "tool_result" && entry.isError
    && !isQuietSystemProtectionBlock(entry.content, true, entry.presentation)
    && !isFullAccessRequiredBlock(entry.content, true, entry.presentation)) return true;
  return (entry.kind === "tool_use" || entry.kind === "tool_result")
    && (entry.nestedCalls?.calls.some(call => call.status === "error") ?? false);
}

/** One view at the first row; final conclusions keep their original rows and action targets. */
export function completedProcessChunks(messages: readonly ChatMessage[], turns: ReadonlyMap<number, TurnPresentation>): Map<number, ProcessChunk[]> {
  const result = new Map<number, ProcessChunk[]>();
  for (const turn of new Set(turns.values())) {
    if (turn.active || turn.preserveSegments) continue;
    const chunks: ProcessChunk[] = [];
    for (let i = turn.first; i <= turn.last; i++) {
      if (turns.get(i) !== turn) continue;
      const message = messages[i]!;
      const final = new Set(turn.finalEntries.get(i));
      const entries = (message.entries ?? []).filter(entry => !final.has(entry));
      if (entries.length || message.customType) chunks.push({ message, entries });
    }
    result.set(turn.first, chunks);
  }
  return result;
}

export function buildProcessRecords(chunks: readonly ProcessChunk[], active: boolean, outcome?: ChatMessage["turnOutcome"]): ProcessRecord[] {
  const entries = chunks.flatMap(chunk => chunk.entries);
  const results = new Map(entries.filter(entry => entry.kind === "tool_result").map(entry => [entry.toolUseId, entry]));
  const calls = new Set(entries.filter(entry => entry.kind === "tool_use").map(entry => entry.id));
  const outputs = new Map<string, StreamEntry[]>();
  for (const entry of entries) if (entry.kind === "tool_output" && entry.toolUseId) {
    const list = outputs.get(entry.toolUseId) ?? []; list.push(entry); outputs.set(entry.toolUseId, list);
  }
  const unfinished: ActivityState = active ? "running" : outcome === "cancelled" ? "cancelled" : "unfinished";
  const records: ProcessRecord[] = [];
  for (const chunk of chunks) {
    const add = (key: string, parts: StreamEntry[], text: string, icon: string, state: ActivityState) => records.push({ key, message: chunk.message, entries: parts, text, fullText: text, icon, state });
    if (chunk.message.customType && !chunk.entries.length) add(`${chunk.message.id}:notice`, [], chunk.message.text || uiText("ui.ToolActivity.notice"), "read", "done");
    for (const [index, entry] of chunk.entries.entries()) {
      const key = `${chunk.message.id}:${index}`;
      if (entry.kind === "tool_use") {
        const callKey = entry.id ? `tool:${entry.id}` : key;
        const result = entry.id ? results.get(entry.id) : undefined;
        const state = result ? result.isError ? "failed" : "done" : unfinished;
        const activity = toolActivity(entry.name, entry.input, state);
        records.push({
          key: callKey,
          message: chunk.message,
          entries: [entry, ...(outputs.get(entry.id ?? "") ?? []), ...(result ? [result] : [])],
          ...activity,
          state,
          durationMs: result?.durationMs ?? entry.durationMs,
        });
        for (const nested of (result?.nestedCalls ?? entry.nestedCalls)?.calls ?? []) {
          const state: ActivityState = nested.status === "ok" ? "done" : nested.status === "error" ? "failed" : result ? "unfinished" : unfinished;
          const activity = toolActivity(nested.name, nested.arguments, state);
          records.push({ key: `${callKey}:nested:${nested.id}`, message: chunk.message, entries: [], nested, ...activity, state, depth: 1, durationMs: nested.durationMs });
        }
      } else if (entry.kind === "tool_result") {
        if (calls.has(entry.toolUseId)) continue;
        const activity = toolActivity(entry.name ?? "tool", {}, entry.isError ? "failed" : "done");
        records.push({ key, message: chunk.message, entries: [entry], ...activity, state: entry.isError ? "failed" : "done", durationMs: entry.durationMs });
      } else if (entry.kind === "thinking") add(key, [entry], uiText("ui.ToolActivity.thinking"), "thinking", active && chunk.message.streaming && chunk.message.entries?.at(-1) === entry ? "running" : "done");
      else if (entry.kind === "text" || entry.kind === "user_message") add(key, [entry], `${uiText("ui.ToolActivity.progress")}: ${entry.text.replace(/\s+/g, " ")}`, "read", "done");
      else if (entry.kind === "error") add(key, [entry], entry.data, "read", "failed");
      else if (entry.kind === "model_change") add(entry.change.id, [entry], modelChangeLabel(entry.change), "read", "done");
      else if (entry.kind === "system") add(key, [entry], entry.message, "read", "done");
    }
  }
  return records;
}
