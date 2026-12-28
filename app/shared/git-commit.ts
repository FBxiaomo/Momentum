/** Status describes the entire bound workspace, never inferred authorship for a turn. */
export interface GitCommitFile {
  path: string;
  /** Changes when this file's working copy or staged entry changes. */
  revision: string;
  index: string;
  worktree: string;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked" | "conflict" | "other";
  selectable: boolean;
  reason: string | null;
}
export interface GitCommitSnapshot {
  head: string | null;
  branch: string | null;
  /** Pins the repository, branch, HEAD and repository-wide Git operation state. */
  revision: string;
  files: GitCommitFile[];
  blockedReason: string | null;
}
export interface GitCommitSelection { revision: string; files: Pick<GitCommitFile, "path" | "revision">[] }
export interface GitCommitRequest extends GitCommitSelection { message: string }
export interface GitCommitResult { commit: string }
export interface GitCommitDiff { path: string; text: string; truncated: boolean; binary: boolean }
