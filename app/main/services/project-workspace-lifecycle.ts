import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { emHome } from "../utils/paths";
import { existingWorkspacePath, listHistoryWorkspaces } from "./history-workspaces";
import { gitReadOnly } from "./project-history";
import { createProjectWorktree, workspaceEnv,assertWorkspaceHooks } from "./project-worktree";
import { readWorkspaceBinding } from "./project-workspace-bindings";
import type { WorkspaceChoice,WorkspaceLocation } from "../../shared/workspace-choice";

const receipt=(key:string)=>{if(!/^[a-f0-9]{64}$/.test(key))throw Error("Invalid workspace");return path.join(emHome(),"managed-worktrees",key+".json")};
const own=async(root:string,key:string,directory:string)=>{try{const v=JSON.parse(await fs.readFile(receipt(key),"utf8"));return !path.relative(v.root,root)&&!path.relative(v.directory,directory)}catch{return false}};
export async function locateWorkspace(root:string,id?:string,git="git"):Promise<WorkspaceLocation>{
  const saved=readWorkspaceBinding(root,id);
  const list=await listHistoryWorkspaces(root,git);
  const w=saved?list.find(x=>x.key===saved.key&&!x.prunable):list.find(x=>x.current);
  if(!w){if(saved)return {key:saved.key,directory:saved.directory,branch:saved.branch,managed:false,missing:true};throw Error("Workspace unavailable")}
  return {key:w.current?null:w.key,directory:w.directory,branch:w.branch,managed:!w.current&&await own(root,w.key,w.directory)};
}
export async function prepareWorkspace(root:string,choice:WorkspaceChoice,git="git"):Promise<WorkspaceLocation>{
  if(choice.kind==="local")return locateWorkspace(root,undefined,git);
  if(choice.kind!=="existing"&&choice.kind!=="new")throw Error("Invalid workspace choice");
  const created=choice.kind==="new"?await createProjectWorktree(root,git,choice.base):undefined;
  const target=created?.directory??await existingWorkspacePath(root,choice.kind==="existing"?choice.key:"",git);
  const w=(await listHistoryWorkspaces(root,git)).find(x=>!path.relative(x.directory,target));
  if(!w||w.locked||w.bare||w.prunable)throw Error("Workspace unavailable");
  if(created){const file=receipt(w.key);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify({root,directory:w.directory,branch:created.branch}),{flag:"wx",mode:0o600});}
  return {key:w.current?null:w.key,directory:w.directory,branch:w.branch,managed:!!created||await own(root,w.key,w.directory)};
}
/** Never remove a user's external checkout, dirty/ignored files, detached commits or a branch. */
export async function removeManagedWorkspace(root:string,key:string,git="git"){
  const directory=await existingWorkspacePath(root,key,git);
  if(!path.relative(root,directory)||!await own(root,key,directory))throw Error("Not a managed workspace");
  const w=(await listHistoryWorkspaces(root,git)).find(x=>x.key===key);
  if(!w||w.locked||w.detached||!w.branch||w.current)throw Error("Workspace cannot be removed");
  await assertWorkspaceHooks(root,git,["reference-transaction"]);
  const run=await gitReadOnly(directory,git);
  if((await run("status","--porcelain=v1","-z","--ignored","--untracked-files=normal","--ignore-submodules=none")).length)throw Error("Workspace contains changed, untracked or ignored files");
  await promisify(execFile)(git,["-c","core.hooksPath="+path.join(emHome(),"disabled-workspace-hooks",randomUUID()),"-c","core.fsmonitor=false","worktree","remove","--",directory],{cwd:root,env:workspaceEnv(),windowsHide:true,timeout:60000});
  await fs.unlink(receipt(key));
}

export async function inspectManagedWorkspace(root:string,key:string,git="git"){
 const dir=await existingWorkspacePath(root,key,git);
 return own(root,key,dir);
}
export async function previewBranchRemoval(root:string,branch:string,git="git"){
  if(typeof branch!=="string"||!branch||branch.length>512||branch==="HEAD")throw Error("Invalid branch");
  await assertWorkspaceHooks(root,git,["reference-transaction"]);
  const run=await gitReadOnly(root,git);await run("check-ref-format","refs/heads/"+branch);
  const ref="refs/heads/"+branch;
  const id=(await run("rev-parse","--verify","--end-of-options",ref+"^{commit}")).trim();
  if((await listHistoryWorkspaces(root,git)).some(w=>w.branch===branch))throw Error("WORKSPACE_BRANCH_CHECKED_OUT");
  const head=(await run("rev-parse","--verify","HEAD^{commit}")).trim();
  const current=(await run("symbolic-ref","--quiet","--short","HEAD")).trim();
  if(!current)throw Error("WORKSPACE_BRANCH_CHECKED_OUT");
  const reachable=await run("rev-list","--max-count=1",id,"--not",head);
  if(reachable.trim())throw Error("WORKSPACE_BRANCH_UNMERGED");
  return {branch,id,head,current};
}
export async function deleteMergedBranch(root:string,preview:Awaited<ReturnType<typeof previewBranchRemoval>>,git="git"){
  const after=await previewBranchRemoval(root,preview.branch,git);
  if(after.id!==preview.id||after.head!==preview.head||after.current!==preview.current)throw Error("Workspace changed");
  // Compare-and-swap the reviewed source and receiving branch together. Ordinary branch -d
  // can instead use the upstream as its merge target and cannot accept the reviewed object id.
  // The caller holds the repo-wide writer lock; listHistoryWorkspaces just verified no checkout uses it.
  const task=promisify(execFile)(git,["-c","core.hooksPath="+path.join(emHome(),"disabled-workspace-hooks",randomUUID()),"-c","core.fsmonitor=false","update-ref","--stdin"],{cwd:root,env:workspaceEnv(),windowsHide:true,timeout:30000});
  task.child.stdin?.on("error",()=>{});task.child.stdin?.end(["start","verify refs/heads/"+after.current+" "+after.head,"delete refs/heads/"+after.branch+" "+after.id,"prepare","commit",""].join("\n"));await task;

}
