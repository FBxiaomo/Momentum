export type MlinManagedStatus = "scheduled" | "waiting_approval" | "approved" | "running" | "paused" | "completed" | "rejected" | "invalidated" | "result_unknown";
export type MlinManagedDecision = "approve" | "reject" | "pause" | "resume";

export interface MlinManagedAction {
  id: string;
  scheduleId: string;
  title: string;
  prompt: string;
  targetLabel: string;
  dueAt: number;
  fingerprint: string;
}
export interface MlinManagedRun {
  id: string;
  title: string;
  prompt: string;
  targetLabel: string;
  dueAt: number;
  revision: number;
  status: MlinManagedStatus;
  summary?: string;
}
