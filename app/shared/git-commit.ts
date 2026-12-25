/** Status describes the entire bound workspace, never inferred authorship for a turn. */
export interface GitCommitFile {
  path: string;
  index: string;
  worktree: string;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked" | "conflict" | "other";
  selectable: boolean;
  reason: string | null;
}
export interface GitCommitSnapshot {
  head: string | null;
  branch: string | null;
  revision: string;
  files: GitCommitFile[];
  blockedReason: string | null;
}
export interface GitCommitRequest { revision: string; paths: string[]; message: string }
export interface GitCommitResult { commit: string }
export interface GitCommitDiff { path: string; text: string; truncated: boolean; binary: boolean }
