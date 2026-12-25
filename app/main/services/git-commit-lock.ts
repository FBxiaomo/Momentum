import { realpath } from "node:fs/promises";
import { gitReadOnly } from "./project-history";

const active = new Set<string>();
/** All worktrees in one repository share refs. Native Git locks protect cross-process operations. */
export async function withGitMutationLock<T>(root: string, action: () => Promise<T>, git = "git"): Promise<T> {
  const read = await gitReadOnly(root, git);
  const common = await realpath((await read("rev-parse", "--path-format=absolute", "--git-common-dir")).trimEnd());
  const key = process.platform === "win32" ? common.toLowerCase() : common;
  if (active.has(key)) throw Error("GIT_BUSY");
  active.add(key);
  try { return await action(); } finally { active.delete(key); }
}
