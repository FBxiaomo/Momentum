import { pathHitsAny } from "./permission/access-policy";

// Git 写操作期间拒绝新的项目执行（包括不走普通 Agent 队列的 Squad）。
const reservations = new Set<string>();
function overlaps(left: string, right: string): boolean {
  return pathHitsAny(left, [right], right) || pathHitsAny(right, [left], left);
}
export function isGitWorkspaceReserved(directory: string): boolean {
  return [...reservations].some(root => overlaps(directory, root));
}
export function assertGitWorkspaceAvailable(directory: string): void {
  if (isGitWorkspaceReserved(directory)) throw new Error("GIT_WORKSPACE_BUSY");
}
export function reserveGitWorkspace(directory: string): () => void {
  assertGitWorkspaceAvailable(directory);
  reservations.add(directory);
  return () => { reservations.delete(directory); };
}