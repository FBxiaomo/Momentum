import { useEffect, useState } from "react";
import { useStatusStore, type StatusSignal } from "../stores/status-store";
import { toolAction, type ToolAction } from "./tool-activity";
import { isBot, isDog, type PetGesture, type PetId } from "./mlin/cats/cat-state";

export const motionSeconds = {
  think: 2, search: 1.7, read: 2.2, code: 1.9, run: 1.55, write: 2.1, team: 2.65,
  compact: 2.4, branch: 1.55, wait: 3.2, retry: 1.65, stop: .85, done: .82, error: .68, cancel: .72,
} as const;
export type ActivityMotion = keyof typeof motionSeconds | "idle";
export type MarkAction = Exclude<ActivityMotion, "idle" | "think">;

const actions: Record<ToolAction, MarkAction> = {
  read: "read", edit: "code", write: "code", search: "search", list: "search", find: "search",
  command: "run", fetch: "read", webSearch: "search", skill: "run", delegate: "team", ask: "wait",
  image: "write", script: "run", external: "run",
};
const catMoves: Partial<Record<ActivityMotion, PetGesture>> = {
  search: "peek", read: "read", code: "knead", run: "play", team: "wave", compact: "stretch",
  branch: "peek", retry: "wink", done: "dance",
};
const dogMoves: Partial<Record<ActivityMotion, PetGesture>> = {
  search: "sniff", read: "peek", run: "fetch", team: "wave", compact: "shake", branch: "peek",
  retry: "sniff", done: "dance",
};
export function companionGesture(id: PetId, motion: ActivityMotion): PetGesture | undefined {
  if (isBot(id)) return undefined;
  return (isDog(id) ? dogMoves : catMoves)[motion];
}

// Read the same session signals as the status text, never the localized label or tool payload.
export function activityMotion(signals: readonly StatusSignal[] = [], busy = false, waiting = false): ActivityMotion {
  const latest = (test: (s: StatusSignal) => boolean) => signals.reduce<StatusSignal | undefined>(
    (last, s) => test(s) && (!last || s.seq > last.seq) ? s : last, undefined);
  if (signals.some(s => s.id === "stopping")) return "stop";
  if (waiting || signals.some(s => s.id === "dialog")) return "wait";
  const outcome = latest(s => s.id === "outcome" || s.id === "error");
  const current = latest(s => s.id === "request" || s.id === "agent" || s.id.startsWith("tool:") || s.id === "compact" || s.id === "retry");
  if (outcome && (!busy || !current || outcome.seq > current.seq)) {
    if (outcome.id === "error" || outcome.phase === "failed") return "error";
    if (outcome.phase === "cancelled") return "cancel";
    if (outcome.phase === "completed") return "done";
  }
  if (signals.some(s => s.id === "compact")) return "compact";
  if (!busy) return "idle";
  if (signals.some(s => s.id === "retry")) return "retry";
  const tool = latest(s => s.id.startsWith("tool:"))?.tool;
  if (tool) {
    const name = tool.name.toLowerCase();
    if (name === "memory" || name === "experience" || name === "search_experiences") return "search";
    if (name === "learn") return "code";
    return actions[toolAction(name)] ?? "run";
  }
  if (signals.some(s => s.id === "agent")) return "team";
  return current?.phase === "text" ? "write" : "think";
}

export function useActivityMotion(sid: string | undefined, busy: boolean, waiting: boolean) {
  const next = useStatusStore(s => sid ? activityMotion(s.bySession[sid]?.signals, busy, waiting) : "idle");
  const [shown, setShown] = useState({ sid, motion: next });
  // Coalesce brief tool updates. Never defer a user decision, a stop or an outcome.
  const immediate = !busy || next === "wait" || next === "stop" || next === "done" || next === "error" || next === "cancel";
  useEffect(() => {
    if (shown.sid === sid && shown.motion === next) return;
    if (immediate || shown.sid !== sid) { setShown({ sid, motion: next }); return; }
    const timer = setTimeout(() => setShown({ sid, motion: next }), 160);
    return () => clearTimeout(timer);
  }, [sid, next, shown, immediate]);
  return immediate || shown.sid !== sid ? next : shown.motion;
}
