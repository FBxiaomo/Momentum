import { pathHitsAny } from "./permission/access-policy";

// Operations that rewrite working files also block new project execution.
const reservations = new Map<string, "exclusive" | "git-only">();
function overlaps(left: string, right: string): boolean {
  return pathHitsAny(left, [right], right) || pathHitsAny(right, [left], left);
}
export function isGitWorkspaceReserved(directory: string): boolean {
  return [...reservations.keys()].some(root => overlaps(directory, root));
}
export function assertGitWorkspaceAvailable(directory: string): void {
  if ([...reservations].some(([root, mode]) => mode === "exclusive" && overlaps(directory, root)))
    throw new Error("GIT_WORKSPACE_BUSY");
}
export function reserveGitWorkspace(directory: string, mode: "exclusive" | "git-only" = "exclusive"): () => void {
  if (isGitWorkspaceReserved(directory)) throw new Error("GIT_WORKSPACE_BUSY");
  reservations.set(directory, mode);
  return () => { reservations.delete(directory); };
}