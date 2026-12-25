/** A Git worktree is a checkout, never a new commit or a graph edge. */
export interface HistoryWorkspace {
  key: string; name: string; directory: string; head: string | null; branch: string | null;
  current: boolean; bare: boolean; detached: boolean; locked: boolean; prunable: boolean;
}
export type WorkspaceChanges = { state: "ready"; changes: number } | { state: "unavailable" };
