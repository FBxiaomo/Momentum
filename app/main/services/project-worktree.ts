import {gitReadOnly} from "./project-history";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { sanitizeInheritedEnvironment } from "./permission/env-sanitizer";

const execute = promisify(execFile);
export function workspaceEnv(){
  const env = sanitizeInheritedEnvironment(process.env, { scope: "strict", stripUnsafeExecution: true });
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  return { ...env, GIT_TERMINAL_PROMPT:"0",GIT_NO_LAZY_FETCH:"1",GIT_ALLOW_PROTOCOL:"" };
}
/** The guarded plumbing path never runs local hooks; refuse repositories that need one. */
export async function assertWorkspaceHooks(root:string,git:string,names:readonly string[]){
  const read=await gitReadOnly(root,git),dir=(await read("rev-parse","--path-format=absolute","--git-path","hooks")).trimEnd();
  for(const name of names){try{const stat=await fs.promises.stat(path.join(dir,name));
    if(stat.isFile()&&(process.platform==="win32"||(stat.mode&0o111)!==0))throw Error("WORKSPACE_HOOK_POLICY")
  }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e}}
}
export async function createProjectWorktree(root: string, git = "git", base="HEAD") {
  const cwd=fs.realpathSync.native(root);
  const env=workspaceEnv();
  await assertWorkspaceHooks(cwd,git,["reference-transaction","post-checkout","post-index-change"]);
  const run = async (...args: string[]) => (await execute(git, ["-c", "core.hooksPath=" + path.join(cwd, ".git", "disabled-hooks-" + randomUUID()), "-c", "core.fsmonitor=false", ...args], {
    cwd, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024,
  })).stdout.trim();
  const top = await run("rev-parse", "--show-toplevel");
  if (path.relative(cwd, fs.realpathSync.native(top))) throw Error("Open the Git repository root first.");
  if (typeof base!=="string" || !base || base.length>512) throw Error("Invalid starting branch");
  if(base!=="HEAD") await run("check-ref-format","refs/heads/"+base);
  const head=await run("rev-parse","--verify","--end-of-options",(base==="HEAD"?"HEAD":"refs/heads/"+base)+"^{commit}");
  if (!/^[a-f0-9]{40,64}$/.test(head)) throw Error("No committed version");
  const suffix = randomUUID().slice(0, 12);
  const branch = "momentum/" + suffix;
  const directory = path.join(path.dirname(cwd), path.basename(cwd) + "-work-" + suffix);
  await run("worktree", "add", "-b", branch, directory, head);
  return { directory, branch, head };
}
