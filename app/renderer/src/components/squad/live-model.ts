import type { GroupAction, SquadPreview, SquadRun, SquadTurn } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";

export const liveText = (key: string, data?: Record<string, unknown>) => uiText("squad.live." + key, data);

// 摘要按钮中仅显示纯文本。原始 Markdown 在阶段详情和群聊里完整保留。
export function liveExcerpt(text: string, limit = 180) {
  return text.slice(0, limit + 96).replace(/\[([^\]\n]+)\]\([^)]+\)/gu, "$1")
    .replace(/(\*\*|__|`)([^`*\n]+?)\1/gu, "$2")
    .replace(/^#{1,6}\s+/gmu, "").replace(/\s+/gu, " ").trim().slice(0, limit);
}
export type LiveEvent = {
  key: string; name: string; text: string; action?: GroupAction; time?: number; interrupted?: boolean;
  callId: string; phase?: SquadPreview["phase"]; failure?: boolean;
};
export type Assignment = NonNullable<SquadTurn["tasks"]>[number];

export function assignmentCount(tasks: Assignment[]) {
  const current = tasks.filter(task => !task.resolvedBy);
  return current.length ? liveText("count", { done: current.filter(task => task.status === "done").length, total: current.length }) : undefined;
}

// 不用发言条数代替模型调用，一次发言可能包含多次工具往返、追问或续写。
export function requestCount(calls: SquadRun["calls"]) {
  if (!calls.length || calls.some(call => !call.endedAt || call.usage?.requests === undefined)) return;
  return calls.reduce((sum, call) => sum + call.usage!.requests!, 0);
}

export function assignmentLabel(task: Assignment, tasks: Assignment[]) {
  const retry = task.resolvedBy && tasks.find(item => item.id === task.resolvedBy);
  return retry ? liveText("resolvedBy", { name: retry.name }) : liveText(task.status);
}

export function operation(action: GroupAction) {
  return uiText("squad.tool." + (["read", "find", "grep", "ls", "write", "edit"].includes(action.tool) ? action.tool : "shell"));
}

export function fileState(event: LiveEvent) {
  if (event.interrupted) return uiText("squad.tool.interrupted");
  const action = event.action!;
  if (action.state === "failed") return liveText("failed");
  if (action.state === "running") return liveText(action.tool === "read" ? "read" : "write");
  return liveText(action.tool === "read" ? "readDone" : action.change?.created ? "created" : "save");
}

export function eventsFor(run: SquadRun | undefined, previews: SquadPreview[], active: boolean) {
  const events: LiveEvent[] = [];
  function add(callId: string, name: string, actions: GroupAction[], streaming: boolean, startedAt?: number) {
    actions.forEach((action, i) => events.push({
      key: action.id ?? callId + ":" + i, name, callId, action, text: operation(action) + " · " + (action.path ?? action.label),
      time: action.endedAt ?? action.startedAt ?? startedAt, interrupted: action.state === "running" && !streaming,
      failure: action.state === "failed",
    }));
  }
  for (const call of run?.calls ?? []) {
    const name = run?.team.members.find(m => m.role === call.role)?.name;
    if (!name || active && previews.some(p => p.id === call.id)) continue;
    add(call.id, name, call.actions ?? [], false, call.startedAt);
    if (call.text || call.problem) events.push({
      key: call.id, callId: call.id, name, time: call.endedAt ?? call.startedAt,
      phase: call.phase, text: call.text ?? liveText("needsCheck"), failure: !!call.problem,
    });
  }
  if (active) for (const p of previews) add(p.id, p.name, p.actions ?? [], true);
  return events.reverse().sort((a, b) => (b.time ?? Infinity) - (a.time ?? Infinity));
}

export function memberState(name: string, turn: SquadTurn | undefined, preview: SquadPreview | undefined,
  tasks: Assignment[], events: LiveEvent[]) {
  const current = tasks.find(t => t.status === "running") ?? tasks.find(t => t.status === "queued") ?? tasks.at(-1);
  const action = preview?.actions?.find(a => a.state === "running");
  const last = events[0];
  const inactive = turn?.status !== "running";
  if (!turn) return { label: liveText("idle"), text: liveText("noWork") };
  if (turn.question?.from === name) return { tone: "wait", label: liveText("select"), text: turn.question.text };
  if (action && !inactive) return { tone: "ok", label: operation(action), text: current?.task || action.label };
  if (turn.waiting && !turn.question) return { tone: "wait", label: uiText("squad.pausedRun"), text: current?.task ?? last?.text };
  if (!inactive && preview) return { tone: "active", label: preview.phase ? uiText("squad.phase." + preview.phase) : liveText("thinking"),
    text: current?.task || preview.text || liveText("thinking") };
  if (current?.resolvedBy) return { tone: "ok", label: liveText("resolved"), text: assignmentLabel(current, turn.tasks ?? []) };
  if (last?.failure || turn.failures?.some(f => f.name === name)) return { tone: "bad", label: liveText("needsCheck"), text: last?.text ?? current?.task };
  if (current) {
    if (inactive && ["running", "queued"].includes(current.status)) return { label: uiText("squad.tool.interrupted"), text: current.task };
    if (current.status === "queued" && current.after.length) {
      const latest = new Map(turn.tasks?.map(task => [task.name, task.status]));
      const waiting = current.after.filter(name => latest.get(name) !== "done");
      if (waiting.length) return { tone: "wait", label: liveText("waiting"),
        text: liveText("waitFor", { names: waiting.join(" · ") }) + " · " + current.task };
    }
    return { tone: current.status === "blocked" ? "bad" : current.status === "running" ? "ok" : undefined,
      label: liveText(current.status), text: current.task };
  }
  return { label: last ? liveText("replies") : liveText("idle"), text: last?.text ?? liveText(inactive ? "noReply" : "noWork") };
}
