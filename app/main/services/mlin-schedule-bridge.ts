import { createHash } from "node:crypto";
import type { MlinSchedule } from "../../shared/mlin";
import type { MlinManagedAction, MlinManagedStatus } from "../../shared/mlin-managed-runtime";

export interface MlinManagedBridge {
  route(): { label: string; revision: string } | undefined;
  enqueue(action: MlinManagedAction): void;
  getOccurrence(id: string): { status: MlinManagedStatus; changedAt: number } | undefined;
}
export const runKey = (s: MlinSchedule, due: number) => `${s.id}:${s.managedGeneration}:${due}`;
export function assertManagedScope(s: { managed?: boolean; target?: unknown; notifyWechat?: boolean }) {
  if (s.managed && (s.target !== undefined || s.notifyWechat)) throw Error("托管任务仅限 Mlin 私人工作台，不能使用项目、会话目标或微信通知。");
}
export function managedAction(s: MlinSchedule, due: number, bridge: MlinManagedBridge): MlinManagedAction | undefined {
  if (!s.enabled || !s.managed || !s.managedGeneration || s.target || s.notifyWechat) return;
  const route = bridge.route();
  if (!route) return;
  const scheduleId = s.id + ":" + s.managedGeneration;
  const targetLabel = "Mlin 私人工作台 · " + route.label + " · 仅发送任务正文至该模型，不读取对话、文件或执行工具，不发微信";
  const value = [scheduleId,due,s.title,s.prompt,s.kind,s.intervalMinutes,s.dailyTime,s.runAt,targetLabel,route.revision];
  return { id:runKey(s,due),scheduleId,dueAt:due,title:s.title,prompt:s.prompt,targetLabel,
    fingerprint:createHash("sha256").update(JSON.stringify(value)).digest("hex") };
}
// At most one unresolved occurrence. Intervals are measured from the last terminal decision
// (successful completion / rejection), not the approval request. An unknown outcome never retries.
export function nextManagedDue(s: MlinSchedule, now: number, bridge: MlinManagedBridge, manual = false): number | undefined {
  if (!s.enabled || !s.managed || !s.managedGeneration) return;
  const cursor = s.managedCursor;
  const prior = cursor === undefined ? undefined : bridge.getOccurrence(runKey(s,cursor));
  if (cursor !== undefined && !prior) return cursor; // prepared in config, not yet committed in SQLite
  if (prior && !["completed","rejected","invalidated"].includes(prior.status)) return;
  if (s.kind === "once" && cursor !== undefined && prior?.status !== "invalidated") return;
  // Invalidated bindings need a new deliberate review, not an automatic loop.
  if (prior?.status === "invalidated" && !manual) return;
  const baseline = prior?.changedAt ?? s.managedSince ?? s.lastRunAt ?? s.createdAt;
  if (manual) return Math.max(now,(cursor ?? -1)+1);
  if (s.kind === "once") return s.runAt !== undefined && now >= s.runAt ? s.runAt : undefined;
  if (s.kind === "interval") {
    const due = baseline + Math.max(5,s.intervalMinutes ?? 60)*60_000;
    return now >= due ? due : undefined;
  }
  const [h,m] = (s.dailyTime ?? "").split(":").map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h<0 || h>23 || m<0 || m>59) return;
  const today = new Date(now); today.setHours(h,m,0,0);
  const due = today.getTime();
  return now >= due && due > (cursor ?? baseline) ? due : undefined;
}
