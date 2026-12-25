import { afterAll, beforeAll, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { existingWorkspacePath, listHistoryWorkspaces, parseRegisteredWorktrees, worktreeChanges } from "./history-workspaces";
const base=mkdtempSync(path.join(tmpdir(),"momentum-wt-suite-"));
const repo=path.join(base,"project"), studio=path.join(base,"设计 studio"),locked=path.join(base,"review"),missing=path.join(base,"missing");
const git=(...args:string[])=>execFileSync("git",["-c","user.name=Local QA","-c","user.email=test@example.invalid","-c","core.hooksPath="+path.join(base,"unused"),"-c","commit.gpgSign=false",...args],{cwd:repo,windowsHide:true,encoding:"utf8"}).trim();
beforeAll(()=>{mkdirSync(repo);git("init","-qb","main");git("commit","--allow-empty","-qm","base");git("worktree","add","-qb","feature/studio",studio);
git("worktree","add","-q","--detach",locked,"HEAD");git("worktree","lock",locked);
git("worktree","add","-qb","old",missing);renameSync(missing,path.join(base,"moved-out"));writeFileSync(path.join(studio,"未提交.txt"),"QA");},30000);
afterAll(()=>{if(path.dirname(base)!==tmpdir()||!path.basename(base).startsWith("momentum-wt-suite-"))throw Error("Unsafe temp path");rmSync(base,{recursive:true,force:true,maxRetries:3})});
it("looks up siblings from a linked worktree, including dirty unicode path, using all registered HEADs",async()=>{
  const items=await listHistoryWorkspaces(studio);expect(items).toHaveLength(4);
  const row=items.find(w=>w.current)!;expect(row.name).toBe("设计 studio");expect(row.branch).toBe("feature/studio");
  expect(new Set(items.map(w=>w.head)).size).toBe(1);
  expect(await worktreeChanges(repo,row.key)).toEqual({state:"ready",changes:1});
  expect(await existingWorkspacePath(repo,row.key)).toBe(realpathSync(studio));
  const main=items.find(w=>w.branch==="main")!;expect(await worktreeChanges(repo,main.key)).toEqual({state:"ready",changes:0});
},30000);
it("records locked and detached independently, and a missing directory is never openable",async()=>{
  const items=await listHistoryWorkspaces(repo);
  expect(items.find(w=>w.name==="review")).toMatchObject({locked:true,detached:true,branch:null});
  const lost=items.find(w=>w.name==="missing")!;expect(lost.prunable).toBe(true);
  await expect(existingWorkspacePath(repo,lost.key)).rejects.toThrow();expect(await worktreeChanges(repo,lost.key)).toEqual({state:"unavailable"});
});
it("accepts only the registered opaque ID",async()=>{
  await expect(existingWorkspacePath(repo,studio)).rejects.toThrow();await expect(existingWorkspacePath(repo,"0".repeat(64))).rejects.toThrow();
});
it("keeps absent or unborn HEAD and bare repos distinct, preserving delimiter-safe directory values",()=>{
  const other=path.join(base," A project");
  const rows=parseRegisteredWorktrees(["worktree "+repo,"bare","","worktree "+other,"HEAD "+"0".repeat(40),"branch refs/heads/empty","",""].join("\0"),repo);
  expect(rows[0]).toMatchObject({head:null,bare:true,current:true});expect(rows[1]).toMatchObject({head:null,branch:"empty",directory:other});
});