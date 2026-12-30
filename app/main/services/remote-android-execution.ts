import { createHash } from "node:crypto";
import path from "node:path";
import type { getSessionMessages } from "./session-service";

export const ANDROID_EXECUTION_CAPABILITY = "android-execution";
type Kind = "command" | "read" | "edit" | "search" | "web" | "delegate" | "image" | "ask" | "script" | "tool";
type Phase = "running" | "waiting" | "done" | "failed" | "stopped";
type State = "running" | "done" | "failed" | "unconfirmed";
interface Step {
  id: string;
  kind: Kind;
  state: State;
  durationMs?: number;
}
export interface AndroidExecution {
  phase: Phase;
  steps: Step[];
  earlier?: Partial<Record<Kind, number>>;
  earlierFailures?: number;
  earlierUnconfirmed?: number;
}
type Row = Awaited<ReturnType<typeof getSessionMessages>>[number] & { execution?: AndroidExecution };
type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}

// 仅用固定类别描述操作，外部工具名、命令、路径、参数、错误正文均不进入手机进度。
function kindOf(name: unknown): Kind {
  switch (typeof name === "string" ? name.toLowerCase() : "") {
    case "powershell": case "bash": case "shell": case "exec_command": case "run_command": return "command";
    case "read": case "read_file": case "read_agent_log": return "read";
    case "edit": case "write": case "apply_patch": case "write_file": return "edit";
    case "grep": case "glob": case "find": case "ls": return "search";
    case "web_fetch": case "webfetch": case "web_search": case "websearch": return "web";
    case "task": case "create_subagent": case "spawn_agent": return "delegate";
    case "ask_user": case "offer_domain_guidance": return "ask";
    case "generate_image": case "describe_image": return "image";
    case "codemode": return "script";
    default: return "tool";
  }
}

function step(id: unknown, name: unknown, state: State, durationMs?: unknown, parentId?: unknown): Step | undefined {
  if (typeof id !== "string" || !id.trim()) return;
  // 只需要一个跨快照稳定的去重键，不直接展示或发送工具提供的调用 ID。
  const key = createHash("sha256").update(JSON.stringify([parentId ?? null, id])).digest("base64url").slice(0, 22);
  return {
    id: key, kind: kindOf(name), state,
    ...(typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0
      ? { durationMs: Math.round(durationMs) } : {}),
  };
}

function stepsOf(frame: Fields): Step[] {
  const { type, toolCallId, toolName, durationMs, nestedPhase } = frame;
  const nested = type === "nested_tool";
  if (!nested && type !== "tool_progress" && type !== "tool_done" && type !== "tool_result") return [];
  // 标准输出可能每秒更新数百次，不重新计数，也不传原始分块。
  if ((type === "tool_progress" && "deltaText" in frame) || (nested && nestedPhase === "update")) return [];
  const start = type === "tool_progress" || nested && nestedPhase === "start";
  const item = step(toolCallId, toolName, start ? "running" : frame.isError ? "failed" : "done",
    durationMs, nested ? frame.parentToolCallId : undefined);
  if (!item) return [];
  const entries = [item];
  const calls = fields(frame.nestedCalls).calls;
  if (type === "tool_result" && Array.isArray(calls)) {
    for (const raw of calls) {
      const inner = fields(raw);
      const record = step(inner.id, inner.name, inner.status === "ok" ? "done"
        : inner.status === "error" ? "failed" : "unconfirmed", inner.durationMs, toolCallId);
      if (record) entries.push(record);
    }
  }
  return entries;
}

function merge(target: Map<string, Step>, next: Step) {
  const previous = target.get(next.id);
  if (!previous) { target.set(next.id, next); return; }
  if (previous.state === "failed" || next.state === "unconfirmed" ||
      previous.state === "done" && next.state === "running") return;
  target.set(next.id, { ...previous, ...next, kind: next.kind === "tool" ? previous.kind : next.kind });
}

// 活跃轮次保留逐项 ID，续接增量时不能重复计数。已结束的长轮次只下发近期明细，保留全部分类计数。
function summarize(items: Map<string, Step>, phase: Phase): AndroidExecution | undefined {
  if (!items.size) {
    // 模型在首个工具前失败时，同样让当前用户消息带上可见的结果，绝不转发底层错误字符串。
    return phase === "failed" || phase === "stopped" ? { phase, steps: [] } : undefined;
  }
  const steps = Array.from(items.values());
  const history = phase !== "running" && phase !== "waiting";
  if (!history || steps.length <= 24) return { phase, steps };
  const earlier: Partial<Record<Kind, number>> = {};
  let earlierFailures = 0, earlierUnconfirmed = 0;
  for (const item of steps.splice(0, steps.length - 24)) {
    earlier[item.kind] = (earlier[item.kind] ?? 0) + 1;
    if (item.state === "failed") earlierFailures++;
    if (item.state === "unconfirmed") earlierUnconfirmed++;
  }
  return { phase, steps, earlier, earlierFailures, earlierUnconfirmed };
}

export function mergeAndroidExecution(current: AndroidExecution | undefined, events: unknown[], waiting = false) {
  const items = new Map(current?.steps.map(item => [item.id, item]));
  // 同一次任务中每次工具调用后的模型续写也会发 turn_start，不能以它作为清空边界。
  let start = events.length;
  while (start > 0) {
    const type = fields(events[start - 1]).type;
    if (type === "turn_end" || type === "error" || type === "user_message") break;
    start--;
  }
  for (let i = start; i < events.length; i++) {
    for (const record of stepsOf(fields(events[i]))) merge(items, record);
  }
  return summarize(items, waiting ? "waiting" : "running");
}

function publicContent(content: unknown[]) {
  return content.flatMap((raw): Fields[] => {
    const block = fields(raw);
    if (block.type === "text" && typeof block.text === "string") return [{ type: "text", text: block.text }];
    if (block.type === "image" && typeof block.data === "string") {
      return [{ type: "image", data: block.data,
        ...(typeof block.mimeType === "string" ? { mimeType: block.mimeType } : {}) }];
    }
    return [];
  });
}

// 保留逐条可见的中间文字。工具记录附在已有消息上，既不占历史分页条数也不改变消息锚点。
export function androidConversation(rows: Row[], running: boolean, waiting: boolean, buffer: unknown[]) {
  const visible: Row[] = [];
  const active = new Map<string, Step>();
  let outcome: Phase = "done";
  function settle() {
    const summary = summarize(active, outcome);
    const last = visible.at(-1);
    if (summary && last) visible[visible.length - 1] = { ...last, execution: summary };
    active.clear();
    outcome = "done";
  }
  for (const row of rows) {
    const message = fields(row.message);
    if (row.type === "toolResult") {
      for (const record of stepsOf({ ...message, type: "tool_result" })) merge(active, record);
      if (message.toolName === "generate_image" && !message.isError && typeof message.generatedImagePath === "string") {
        const name = path.basename(message.generatedImagePath.replaceAll("\\", "/"));
        visible.push({ ...row, type: "assistant", message: { content: [{ type: "generatedImage", name }] } });
      }
      continue;
    }
    if (row.type !== "user" && row.type !== "assistant") continue;
    if (row.type === "user") settle();
    if (typeof row.message === "string") { visible.push(row); continue }
    const blocks = message.content;
    if (row.type === "assistant") {
      if (message.stopReason === "aborted") outcome = "stopped";
      else if (message.stopReason === "error") outcome = "failed";
      if (Array.isArray(blocks)) for (const block of blocks) {
        const call = fields(block);
        if (call.type !== "tool_use" && call.type !== "toolCall") continue;
        const record = step(call.id, call.name, "unconfirmed");
        if (record) merge(active, record);
      }
    }
    const content = Array.isArray(blocks) ? publicContent(blocks) : typeof blocks === "string" ? blocks : "";
    if (row.type === "assistant" && !(typeof content === "string" ? content.trim()
      : content.some(b => b.type === "image" || typeof b.text === "string" && b.text.trim()))) continue;
    const attachments = row.type === "user" ? fields(message.details).attachments : undefined;
    const details = Array.isArray(attachments) ? { attachments: attachments.map(item => {
      const { name, kind } = fields(item);
      return { name: typeof name === "string" ? name : "", kind: kind === "image" ? "image" : "doc" };
    }) } : undefined;
    visible.push({ ...row, message: {
      content, ...(details ? { details } : {}),
      ...(typeof message.timestamp === "number" ? { timestamp: message.timestamp } : {}),
      ...(message.role === row.type ? { role: row.type } : {}),
      // 令文件投影继续跳过自定义系统消息，避免把摘要中的文字误当附件标记。
      ...(message.customType ? { customType: "system_message" } : {}),
      ...(row.type === "assistant" && message.usage ? { usage: message.usage } : {}),
    } });
  }
  if (!running && !waiting) settle();
  const execution = running || waiting
    ? mergeAndroidExecution(summarize(active, "running"), buffer, waiting) : undefined;
  return { visible, execution };
}

// 在增量编码之前投影公开文本，隐藏块不会成为增量基线的一部分。
export function androidStreamFrame(raw: Fields): Fields | null {
  const { type, partial, timestamp, chatId, runId } = raw;
  if (type === "message" || type === "message_start") {
    const blocks = (Array.isArray(raw.blocks) ? raw.blocks : []).flatMap(block => {
      const b = fields(block);
      return b.type === "text" && typeof b.text === "string" ? [{ type: "text", text: b.text }] : [];
    });
    if (!blocks.length && (partial === true || type === "message_start")) return null;
    return { type: "message", partial: type === "message_start" || partial === true, blocks,
      ...(typeof timestamp === "number" ? { timestamp } : {}),
      ...(typeof chatId === "string" ? { chatId } : {}),
      ...(typeof runId === "string" ? { runId } : {}) };
  }
  if (type === "turn_end") return { type, outcome: raw.outcome === "failed" || raw.outcome === "cancelled" ? raw.outcome : "completed" };
  if (type === "turn_start" || type === "user_message" || type === "error" || type === "waiting_user") return { type };
  const steps = stepsOf(raw);
  return steps.length ? { type: "execution", execution: { phase: "running", steps } } : null;
}
