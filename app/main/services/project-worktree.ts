import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { sanitizeInheritedEnvironment } from "./permission/env-sanitizer";

const execute = promisify(execFile);
export async function createProjectWorktree(root: string, git = "git") {
  const cwd = fs.realpathSync.native(root);
  const env = sanitizeInheritedEnvironment(process.env, { scope: "strict", stripUnsafeExecution: true });
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  const run = async (...args: string[]) => (await execute(git, ["-c", "core.hooksPath=" + path.join(cwd, ".git", "disabled-hooks-" + randomUUID()), "-c", "core.fsmonitor=false", ...args], {
    cwd, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024,
  })).stdout.trim();
  const top = await run("rev-parse", "--show-toplevel");
  if (path.relative(cwd, fs.realpathSync.native(top))) throw Error("Open the Git repository root first.");
  const head = await run("rev-parse", "--verify", "HEAD^{commit}");
  if (!/^[a-f0-9]{40,64}$/.test(head)) throw Error("No committed version");
  const suffix = randomUUID().slice(0, 12);
  const branch = "momentum/" + suffix;
  const directory = path.join(path.dirname(cwd), path.basename(cwd) + "-work-" + suffix);
  await run("worktree", "add", "-b", branch, directory, head);
  return { directory, branch, head };
}
