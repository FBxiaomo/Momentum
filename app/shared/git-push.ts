export interface GitPushPreview {
  branch: string;
  remote: string;
  target: string;
  destination: string;
  head: string;
  base: string;
  commits: { id: string; subject: string }[];
  state: "ready" | "synced" | "behind" | "diverged";
}
