import {afterEach,beforeEach,expect,it,vi} from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {prepareWorkspace,locateWorkspace,removeManagedWorkspace,previewBranchRemoval,deleteMergedBranch} from "./project-workspace-lifecycle";
import {bindWorkspace,resolveSessionWorkspacePath,workspaceLinkCount,forgetWorkspaceBinding} from "./project-workspace-bindings";
import {listHistoryWorkspaces} from "./history-workspaces";

let temp:string,root:string;
const git=(...args:string[])=>execFileSync("git",args,{cwd:root,encoding:"utf8",windowsHide:true}).trim();
beforeEach(()=>{temp=fs.mkdtempSync(path.join(os.tmpdir(),"momentum-ws-"));root=path.join(temp,"project");fs.mkdirSync(root);vi.stubEnv("MOMENTUM_HOME",path.join(temp,"settings"));git("init","-b","main","-q");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");fs.writeFileSync(path.join(root,"base"),"0");git("add","base");git("-c","commit.gpgSign=false","commit","-qm","base")});
afterEach(()=>{vi.unstubAllEnvs();fs.rmSync(temp,{recursive:true,force:true,maxRetries:4})});
it("binds to a checkout from selected base and reuses it without changing root or adding another checkout",async()=>{
 git("branch","baseline");fs.writeFileSync(path.join(root,"base"),"1");git("add","base");git("-c","commit.gpgSign=false","commit","-qm","next");
 const ws=await prepareWorkspace(root,{kind:"new",base:"baseline"});expect(fs.readFileSync(path.join(ws.directory,"base"),"utf8")).toBe("0");
 expect(fs.readFileSync(path.join(root,"base"),"utf8")).toBe("1");expect((await prepareWorkspace(root,{kind:"existing",key:ws.key!})).key).toBe(ws.key);
 expect((await listHistoryWorkspaces(root)).length).toBe(2);bindWorkspace(root,"conversation",ws.key!,ws.directory,ws.branch);expect(await workspaceLinkCount(root,ws.key!)).toBe(1);
 expect(path.relative(await resolveSessionWorkspacePath(root,"conversation","git"),ws.directory)).toBe("");
 await expect(resolveSessionWorkspacePath(ws.directory,"conversation","git")).rejects.toThrow();
 const other=await prepareWorkspace(root,{kind:"new",base:"HEAD"});expect(()=>bindWorkspace(root,"conversation",other.key!,other.directory,other.branch)).toThrow();
 expect((await locateWorkspace(root,"conversation")).key).toBe(ws.key);
});
it("removes only clean app-created checkouts, keeps branch, refuses fallback from removed or deleted conversation",async()=>{
 const ws=await prepareWorkspace(root,{kind:"new",base:"main"});bindWorkspace(root,"conversation",ws.key!,ws.directory,ws.branch);
 fs.writeFileSync(path.join(ws.directory,"local.tmp"),"never delete");
 await expect(removeManagedWorkspace(root,ws.key!)).rejects.toThrow();expect(fs.existsSync(path.join(ws.directory,"local.tmp"))).toBe(true);
 fs.unlinkSync(path.join(ws.directory,"local.tmp"));await removeManagedWorkspace(root,ws.key!);
 expect(git("rev-parse","refs/heads/"+ws.branch)).toBe(git("rev-parse","HEAD"));
 expect((await locateWorkspace(root,"conversation")).missing).toBe(true);await expect(resolveSessionWorkspacePath(root,"conversation","git")).rejects.toThrow();
 forgetWorkspaceBinding(root,"conversation");await expect(resolveSessionWorkspacePath(root,"conversation","git")).rejects.toThrow();expect(await workspaceLinkCount(root,ws.key!)).toBe(0);
});
it("refuses external, primary, unknown base and option-like refs",async()=>{
 git("worktree","add","-b","external",path.join(temp,"external"),"main");
 for(const w of await listHistoryWorkspaces(root))await expect(removeManagedWorkspace(root,w.key)).rejects.toThrow();
 await expect(prepareWorkspace(root,{kind:"new",base:"HEAD~0"})).rejects.toThrow();
 expect((await listHistoryWorkspaces(root)).length).toBe(2);
});
it("rejects checked-out, unrelated and changed tips; deletes only confirmed reachable local branch",async()=>{
 await expect(previewBranchRemoval(root,"main")).rejects.toThrow("CHECKED_OUT");
 git("branch","merged");const preview=await previewBranchRemoval(root,"merged");
 git("switch","-c","dev");fs.writeFileSync(path.join(root,"new"),"1");git("add","new");git("-c","commit.gpgSign=false","commit","-qm","dev");git("switch","main");
 await expect(previewBranchRemoval(root,"dev")).rejects.toThrow("UNMERGED");
 git("branch","-f","merged","dev");await expect(deleteMergedBranch(root,preview)).rejects.toThrow();
 git("branch","-f","merged","main");await deleteMergedBranch(root,await previewBranchRemoval(root,"merged"));expect(git("branch","--list","merged")).toBe("");
});

it("refuses to bypass or run a reference-transaction hook during deletion or new checkout",async()=>{
 git("branch","merged");const preview=await previewBranchRemoval(root,"merged");
 const hooks=path.join(temp,"policy-hooks");fs.mkdirSync(hooks);git("config","core.hooksPath",hooks);
 fs.writeFileSync(path.join(hooks,"reference-transaction"),"#!/bin/sh\nexit 1\n",{mode:0o755});
 await expect(deleteMergedBranch(root,preview)).rejects.toThrow("WORKSPACE_HOOK_POLICY");
 await expect(prepareWorkspace(root,{kind:"new",base:"main"})).rejects.toThrow("WORKSPACE_HOOK_POLICY");
 expect(git("branch","--list","merged").trim()).toBe("merged");
});
