import path from "node:path";
import { realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { HistoryWorkspace, WorkspaceChanges } from "../../shared/history-workspaces";
import { gitReadOnly } from "./project-history";

const samePath = (a:string, b:string) => path.relative(a,b) === "";
const hashPath = (p:string) => createHash("sha256").update(p).digest("hex");
/** -z preserves whitespace/newlines in directories; no shell or human-formatted Git text. */
export function parseRegisteredWorktrees(raw:string, current:string):HistoryWorkspace[] {
  return raw.split("\0\0").filter(Boolean).map(record => {
    const fields = new Map(record.split("\0").filter(Boolean).map(line => {
      const at=line.indexOf(" ");
      return at<0 ? [line,""] : [line.slice(0,at),line.slice(at+1)];
    }));
    const directory=fields.get("worktree");
    if (!directory || !path.isAbsolute(directory)) throw Error("Invalid Git worktree directory");
    const branch=fields.get("branch"), id=fields.get("HEAD")??"";
    return { key:hashPath(directory), directory, name:path.basename(directory)||directory,
      head:/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)&&!/^[0]+$/.test(id)?id:null,
      branch:branch?.replace(/^refs\/heads\//,"")??null,
      current:samePath(current,directory), locked:fields.has("locked"), bare:fields.has("bare"),
      detached:fields.has("detached"), prunable:fields.has("prunable") };
  });
}
export async function listHistoryWorkspaces(root:string,git="git") {
  const canonical=await realpath(root);
  const run=await gitReadOnly(canonical,git);
  return parseRegisteredWorktrees(await run("worktree","list","--porcelain","-z"),canonical);
}
/** Renderer supplies an opaque registered ID, not a filesystem path. Verify membership again on use. */
async function verifyWorkspace(root:string,key:unknown,git:string) {
  if(typeof key!=="string" || !/^[a-f0-9]{64}$/.test(key)) throw Error("Invalid workspace");
  const list=await listHistoryWorkspaces(root,git);
  const target=list.find(item=>item.key===key);
  if(!target || target.bare || target.prunable) throw Error("Workspace unavailable");
  const canonical=await realpath(target.directory);
  // Do not follow a directory swapped for a symlink/junction to another checkout.
  if(!samePath(canonical,target.directory)) throw Error("Workspace path changed");
  const [base,child]=await Promise.all([gitReadOnly(root,git),gitReadOnly(canonical,git)]);
  const common=async (run:typeof base) => realpath((await run("rev-parse","--path-format=absolute","--git-common-dir")).trimEnd());
  const [a,b]=await Promise.all([common(base),common(child)]);
  if(!samePath(a,b)) throw Error("Workspace repository changed");
  return {canonical,child};
}
export async function existingWorkspacePath(root:string,key:unknown,git="git") {
  return (await verifyWorkspace(root,key,git)).canonical;
}
// Only the selected worktree is inspected. Bound simultaneous directory scans when a user navigates quickly.
let inFlight=0;
const pending = new Map<string, Promise<WorkspaceChanges>>();
export async function worktreeChanges(root:string,key:unknown,git="git"):Promise<WorkspaceChanges> {
  if(typeof key!=="string" || !/^[a-f0-9]{64}$/.test(key)) throw Error("Invalid workspace");
  const cacheKey=JSON.stringify([root,key,git]); const reuse=pending.get(cacheKey); if(reuse) return reuse;
  if(inFlight>=3) return {state:"unavailable"};
  inFlight++;
  const task=(async():Promise<WorkspaceChanges>=>{
    try {
      const {child}=await verifyWorkspace(root,key,git);
      // Untracked directories are counted as entries, not claimed to be precise file counts.
      const raw=await child("status","--porcelain=v1","-z","--no-renames","--untracked-files=normal","--ignore-submodules=none");
      return {state:"ready",changes:raw.split("\0").filter(Boolean).length};
    } catch { return {state:"unavailable"}; }
  })();
  pending.set(cacheKey,task);
  try {return await task}finally{pending.delete(cacheKey);inFlight--;}
}
