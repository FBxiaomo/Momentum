import type { ContinuationModelChange } from "@shared/continuation";
import type { ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";
import { toolAction, toolArguments, type ActivityState } from "./tool-activity";

export type WorkPhase = "thinking" | "acting" | "replying" | "waiting" | "done" | "stopped" | "stopping" | "error";

export type WorkStep =
  | { key: string; kind: "tool"; name: string; target?: string; state: ActivityState }
  | { key: string; kind: "model_change"; change: ContinuationModelChange; state: "done" }
  | { key: string; kind: "thinking" | "progress" | "error"; state: ActivityState };

/** 仅文件类动作提供文件名。命令、输出、搜索词和完整路径不进入 Work 概览。 */
function workTarget(name: string, input: unknown): string | undefined {
  if (!["read", "write", "edit", "list", "find"].includes(toolAction(name))) return;
  const args = toolArguments(input);
  const path = args.path ?? args.file_path ?? args.directory;
  if (typeof path === "string" && !/[\r\n]/.test(path)) return path.split(/[\\/]/).filter(Boolean).at(-1);
}

export function workSteps(entries: readonly StreamEntry[], active = false, interrupted = false): WorkStep[] {
  const calls = new Set(entries.filter(e => e.kind === "tool_use").map(e => e.id));
  const results = new Map(entries.filter(e => e.kind === "tool_result").map(e => [e.toolUseId, e]));
  const steps: WorkStep[] = [];
  const incomplete = active ? "running" : interrupted ? "cancelled" : "unfinished";
  for (const [index, entry] of entries.entries()) {
    const key = String(index);
    if (entry.kind === "tool_use" && entry.name !== "ask_user") {
      const result = entry.id ? results.get(entry.id) : undefined;
      const state = result ? result.isError ? "failed" : "done" : incomplete;
      steps.push({ key, kind: "tool", name: entry.name, target: workTarget(entry.name, entry.input), state });
      for (const child of (result?.nestedCalls ?? entry.nestedCalls)?.calls ?? []) {
        steps.push({ key: key + ":" + child.id, kind: "tool", name: child.name, target: workTarget(child.name, child.arguments),
          state: child.status === "ok" ? "done" : child.status === "error" ? "failed" : result ? "unfinished" : incomplete });
      }
    } else if (entry.kind === "tool_result" && !calls.has(entry.toolUseId) && entry.name !== "ask_user") {
      steps.push({ key, kind: "tool", name: entry.name ?? "tool", state: entry.isError ? "failed" : "done" });
    } else if (entry.kind === "error") {
      steps.push({ key, kind: "error", state: "failed" });
    } else if (entry.kind === "model_change") {
      steps.push({ key: entry.change.id, kind: entry.kind, change: entry.change, state: "done" });
    } else if (entry.kind === "thinking" || entry.kind === "system") {
      const kind = entry.kind === "thinking" ? "thinking" : "progress";
      if (steps.at(-1)?.kind !== kind) steps.push({ key, kind, state: active && index === entries.length - 1 ? "running" : "done" });
    }
  }
  return steps;
}

/** 失败、旧会话或跨消息的问答可能没有过程切片，仍按原顺序分离正文和工具。 */
export function workContentParts(entries: StreamEntry[]) {
  type Part = { kind: "text" | "question" | "process"; entries: StreamEntry[] };
  const parts: Part[] = [];
  const owners = new Map<string, Part>();
  for (const entry of entries) {
    if ((entry.kind === "tool_output" || entry.kind === "tool_result") && entry.toolUseId) {
      const owner = owners.get(entry.toolUseId);
      if (owner) { owner.entries.push(entry); continue; }
      if (entry.kind === "tool_output" || entry.name === "ask_user") continue;
    }
    const kind = entry.kind === "tool_use" && entry.name === "ask_user" ? "question"
      : entry.kind === "text" || entry.kind === "user_message" || entry.kind === "error" ? "text" : "process";
    let part = parts.at(-1);
    if (part?.kind !== kind) {
      part = { kind, entries: [] };
      parts.push(part);
    }
    part.entries.push(entry);
    if (entry.kind === "tool_use" && entry.id) owners.set(entry.id, part);
  }
  return parts;
}

type WorkCommandAction = { kind: "prompt"; hint: string } | { kind: "link"; url: URL; possible: boolean };

/** Read the action field emitted by formatHumanAction, never links embedded in command output. */
export function workCommandAction(text: string | undefined): WorkCommandAction | undefined {
  const body = text?.replace(/^\[系统消息\](?:-\[[^\]\r\n]*\])?\s*/, "").trimEnd();
  if (!body) return undefined;
  const lines = body.split(/\r?\n/);
  if (lines.length < 4 || !/^⏺ 命令交互 [-—] 等待你操作$/.test(lines[0]!)
      || !/^命令: /.test(lines[1] ?? "") || !/^说明: /.test(lines.at(-1) ?? "")) return undefined;
  const action = lines.at(-2)!;
  const prompt = /^提示: (.+)$/.exec(action);
  if (prompt) return { kind: "prompt", hint: prompt[1]! };
  const link = /^(授权链接|可能相关的链接): (https?:\/\/[^\s\u0000-\u001f\u007f]+)$/.exec(action);
  if (!link) return undefined;
  try {
    const url = new URL(link[2]!);
    if (!url.username && !url.password) return { kind: "link", url, possible: /^可能/.test(link[1]!) };
  } catch {
    return undefined;
  }
}
export function workPhase(signals: readonly { id:string; phase?:string; seq:number }[], busy:boolean, waiting:boolean): WorkPhase | undefined {
  if (signals.some(s => s.id === "stopping")) return "stopping";
  if (waiting || signals.some(s => s.id === "dialog")) return "waiting";
  const outcome = signals.find(s => s.id === "outcome")?.phase;
  if (outcome === "failed" || signals.some(s => s.id === "error")) return "error";
  if (outcome === "cancelled") return "stopped";
  if (outcome === "completed") return "done";
  if (!busy) return undefined;
  if (signals.some(s => s.id.startsWith("tool:") || s.id === "compact")) return "acting";
  return signals.find(s => s.id === "request")?.phase === "text" ? "replying" : "thinking";
}
/** Separate live indicators from durable history and the actual interactive question. */
export function workLivePhase(signals: readonly {id:string;phase?:string;seq:number}[], busy:boolean, hasQuestionCard:boolean, settledPhase?:WorkPhase, hasLiveReply=false):WorkPhase|undefined {
  if (hasQuestionCard) return undefined;
  // A previous turn's TTL can overlap a newly started request. A newer active signal wins.
  const newestRun = busy ? signals.reduce((n,s) => s.id==="request" || s.id.startsWith("tool:") ? Math.max(n,s.seq) : n,-Infinity) : -Infinity;
  const current = signals.filter(s => !((s.id==="outcome" || s.id==="error") && s.seq < newestRun));
  const phase = workPhase(current,busy,false);
  if (hasLiveReply && (phase==="thinking" || phase==="replying")) return undefined;
  // 当前记录已结束时，不能让上一轮尚未过期的成功提示覆盖失败或中断。
  if (!busy && settledPhase && phase === "done") return undefined;
  return phase===settledPhase && (phase==="done" || phase==="error" || phase==="stopped") ? undefined : phase;
}
export function workFinal(entries: readonly StreamEntry[] | undefined, authoritative: readonly StreamEntry[] | undefined): StreamEntry[] {
  const explicit = entries?.filter(e => e.kind === "text" && e.phase === "final_answer") ?? [];
  return explicit.length ? explicit : (authoritative ?? []).filter(e => e.kind === "text" && e.phase !== "commentary");
}
/** Old imported transcripts can lack terminal metadata. Only accept a purely textual last
 * assistant message in a settled user turn; an intermediate note/tool step is never final. */
export function legacyWorkFinals(messages:readonly ChatMessage[],busy:boolean) {
  const finals=new Map<number,StreamEntry[]>();
  let last=-1;
  const settle=()=> {
    const m=messages[last];
    if (!m || m.streaming || m.turnOutcome || m.stopReason || !m.entries?.length) return;
    if (m.entries.every(e=>e.kind==="text" && !e.phase)) finals.set(last,m.entries);
  };
  messages.forEach((m,i)=>{
    if (m.role==="user" && (!m.customType || m.details?.startsExecution===true)) {settle();last=-1;}
    if (m.role==="ai") last=i;
  });
  if (!busy) settle();
  return finals;
}
export function workSettled(m: ChatMessage): WorkPhase | undefined {
  if (m.turnOutcome === "failed" || m.stopReason === "error") return "error";
  if (m.turnOutcome === "cancelled" || m.stopReason === "aborted") return "stopped";
  return m.turnOutcome === "completed" || (!m.streaming && m.stopReason === "stop") ? "done" : undefined;
}
export function workAskResults(messages: readonly ChatMessage[]) {
  const asks=new Set<string>(), results=new Map<string,string>();
  for (const msg of messages) for (const e of msg.entries ?? []) {
    if (e.kind==="tool_use" && e.name==="ask_user" && e.id) asks.add(e.id);
    if (e.kind==="tool_result" && !e.isError && asks.has(e.toolUseId) && (!e.name || e.name==="ask_user")) results.set(e.toolUseId,e.content);
  }
  return results;
}
export function workQuestions(entries: readonly StreamEntry[] | undefined, results?: ReadonlyMap<string,string>) {
  return (entries ?? []).flatMap(e => {
    if (e.kind !== "tool_use" || e.name !== "ask_user") return [];
    const qs=toolArguments(e.input).questions;
    if (!Array.isArray(qs)) return [];
    return qs.flatMap(q => {
      const v=toolArguments(q);
      const question = typeof v.question === "string" ? v.question : undefined;
      const result = e.id ? results?.get(e.id) : undefined;
      const answer = question && result?.split("\n\n").find(block => block.startsWith(question+"\n"))?.slice(question.length+1);
      return question ? [{q:question, answer, options:Array.isArray(v.options) ? v.options.flatMap(option => {
        const label=typeof option === "string" ? option : toolArguments(option).label;
        return typeof label === "string" ? [label] : [];
      }) : []}] : [];
    });
  });
}
