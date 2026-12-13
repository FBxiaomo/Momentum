export interface MlinLocalRun {
  id: string;
  status: "scheduled" | "running" | "completed" | "failed";
  step: number;
  dueAt: number;
  updatedAt: number;
  error?: string;
}