import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import { registerGitCommitIpc } from "./git-commit-ipc";
import { readGitCommitCount, readGitCommitDiff, readGitCommitStatus, saveGitCommit } from "./git-commit";
import { withGitMutationLock } from "./git-commit-lock";

let root:string;
function git(...args:string[]) {return execFileSync("git",["-c","core.fsmonitor=false",...args],{cwd:root,encoding:"utf8",windowsHide:true}).trimEnd();}
const write=(name:string,data:string|Buffer)=>writeFileSync(path.join(root,name),data);
function base() {write("ordinary.txt","initial\n");write("other.txt","base\n");git("add","--","ordinary.txt","other.txt");git("commit","-qm","base");return git("rev-parse","HEAD");}
beforeEach(()=>{
  root=mkdtempSync(path.join(tmpdir(),"momentum-save-test-"));
  git("init","-q","-b","main");git("config","user.name","Test");git("config","user.email","test@example.invalid");
  git("config","commit.gpgSign","false");git("config","core.autocrlf","false");git("config","core.hooksPath",path.join(root,"unused-hooks"));
});
afterEach(()=>rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:30}));
describe("workspace-local selective commits",()=>{
  it("counts a new file for the toolbar only after staging it",async()=>{
    base();write("new.txt","new\n");
    expect(await readGitCommitCount(root)).toBe(0);
    git("add","--","new.txt");
    expect(await readGitCommitCount(root)).toBe(1);
  },60000);
  it("saves only selected tracked and untracked paths; unrelated staged/unstaged and other files survive",async()=>{
    const old=base(); write("other.txt","preexisting staged\n");git("add","--","other.txt");write("other.txt","more edits\n");
    write("ordinary.txt","picked\n");write("-new file.txt","new\n");write("leave.txt","not selected\n");
    const s=await readGitCommitStatus(root);expect(s.files.find(f=>f.path==="other.txt")).toMatchObject({index:"M",worktree:"M",selectable:false,reason:"GIT_PARTIAL_STAGE"});
    expect(await readGitCommitCount(root)).toBe(2);expect((await readGitCommitDiff(root,"ordinary.txt",s.revision)).text).toContain("+picked");
    expect((await readGitCommitDiff(root,"-new file.txt",s.revision)).text).toContain("+new");
    const req={revision:s.revision,paths:["ordinary.txt","-new file.txt"],message:"save selected"};
    const {commit}=await saveGitCommit(root,req);
    expect(git("rev-parse","HEAD")).toBe(commit);expect(git("rev-parse","HEAD^")).toBe(old);
    expect(git("diff-tree","--no-commit-id","--name-only","-r","HEAD").split("\n")).toEqual(["-new file.txt","ordinary.txt"]);
    expect(git("show",":other.txt")).toBe("preexisting staged");expect(readFileSync(path.join(root,"other.txt"),"utf8")).toBe("more edits\n");
    expect(git("show","HEAD:other.txt")).toBe("base");expect(git("diff","--cached","--name-only")).toBe("other.txt");
    await expect(saveGitCommit(root,req)).rejects.toThrow("GIT_STALE");
  },60000);
  it("rejects forged paths, stale content and unsupported partial stages without changing real index",async()=>{
    const head=base();write("ordinary.txt","a\n");git("add","--","ordinary.txt");write("ordinary.txt","b\n");write("other.txt","review\n");
    const s=await readGitCommitStatus(root); const index=readFileSync(path.join(root,".git","index"));
    for(const name of ["../escape","unlisted.txt","ordinary.txt"]) await expect(saveGitCommit(root,{revision:s.revision,paths:[name],message:"bad"})).rejects.toThrow();
    write("other.txt","changed after review\n");
    await expect(saveGitCommit(root,{revision:s.revision,paths:["other.txt"],message:"bad"})).rejects.toThrow("GIT_STALE");
    expect(readFileSync(path.join(root,".git","index"))).toEqual(index);expect(git("rev-parse","HEAD")).toBe(head);
  },60000);
  it("updates the intended branch even if a tag has the same short name",async()=>{
    const old=base();git("tag","main");write("ordinary.txt","changed\n");
    const s=await readGitCommitStatus(root);expect(s.branch).toBe("main");
    const {commit}=await saveGitCommit(root,{revision:s.revision,paths:["ordinary.txt"],message:"branch only"});
    expect(git("rev-parse","refs/heads/main")).toBe(commit);expect(git("rev-parse","refs/tags/main")).toBe(old);
  },60000);
  it("accepts a first commit without adding other staged content or creating a phantom parent",async()=>{
    write("stage.txt","already staged");git("add","--","stage.txt");write("first.txt","picked");
    const s=await readGitCommitStatus(root);expect(s.head).toBeNull();
    await saveGitCommit(root,{revision:s.revision,paths:["first.txt"],message:"first"});
    expect(git("ls-tree","--name-only","HEAD")).toBe("first.txt");expect(git("diff","--cached","--name-only")).toBe("stage.txt");
    expect(git("rev-list","--parents","-n","1","HEAD").split(" ")).toHaveLength(1);
  },60000);
  it("commits explicitly selected deletion, rejects empty and duplicate selections",async()=>{
    base();rmSync(path.join(root,"ordinary.txt"));const s=await readGitCommitStatus(root);
    for(const paths of [[],["ordinary.txt","ordinary.txt"]]) await expect(saveGitCommit(root,{revision:s.revision,paths,message:"x"})).rejects.toThrow("GIT_INVALID_REQUEST");
    await saveGitCommit(root,{revision:s.revision,paths:["ordinary.txt"],message:"remove ordinary"});expect(git("ls-tree","--name-only","HEAD")).toBe("other.txt");
  },60000);
  it("does not bypass repository hooks, operate during a merge, or touch dirty bytes on denied write",async()=>{
    const head=base();write("ordinary.txt","changed\n");
    mkdirSync(path.join(root,"unused-hooks"));writeFileSync(path.join(root,"unused-hooks","pre-commit"),"#!/bin/sh\nexit 0\n",{mode:0o755});
    const s=await readGitCommitStatus(root);const req={revision:s.revision,paths:["ordinary.txt"],message:"held"};const index=readFileSync(path.join(root,".git","index"));
    await expect(saveGitCommit(root,req)).rejects.toThrow("GIT_COMMIT_HOOK");
    rmSync(path.join(root,"unused-hooks","pre-commit"));let checks=0, releases=0;
    const after=await readGitCommitStatus(root);
    await expect(saveGitCommit(root,{...req,revision:after.revision},"git",()=>{if(++checks===2)throw Error("GIT_BUSY");},()=>()=>{releases++;})).rejects.toThrow("GIT_BUSY");
    expect(releases).toBe(1);expect(readFileSync(path.join(root,".git","index"))).toEqual(index);expect(git("rev-parse","HEAD")).toBe(head);
    writeFileSync(path.join(root,".git","MERGE_HEAD"),head+"\n");
    const active=await readGitCommitStatus(root);expect(active.blockedReason).toBe("GIT_IN_PROGRESS");
  },60000);
  it("leaves another Git client's index.lock untouched",async()=>{
    const head=base();write("ordinary.txt","save");const s=await readGitCommitStatus(root);
    writeFileSync(path.join(root,".git","index.lock"),"not ours");
    await expect(saveGitCommit(root,{revision:s.revision,paths:["ordinary.txt"],message:"x"})).rejects.toThrow("GIT_BUSY");
    expect(git("rev-parse","HEAD")).toBe(head);expect(readFileSync(path.join(root,".git","index.lock"),"utf8")).toBe("not ours");
  },60000);
  it("rejects same-repo mutations from a linked worktree and releases after an error",async()=>{
    base();const linked=mkdtempSync(path.join(tmpdir(),"momentum-save-linked-"));git("worktree","add","-q","-b","linked",linked);
    try{
      await withGitMutationLock(root,async()=>expect(withGitMutationLock(linked,async()=>true)).rejects.toThrow("GIT_BUSY"));
      await expect(withGitMutationLock(root,async()=>{throw Error("example");})).rejects.toThrow("example");
      expect(await withGitMutationLock(linked,async()=>42)).toBe(42);
    }finally{git("worktree","remove",linked);}
  },60000);
  it("marks detached HEAD and caps text/binary previews",async()=>{
    base();git("checkout","-q","--detach","HEAD");write("binary.bin",Buffer.from([0,1,2]));write("large.log","a".repeat(256*1024));
    const s=await readGitCommitStatus(root);expect(s.blockedReason).toBe("GIT_DETACHED");
    expect(await readGitCommitDiff(root,"binary.bin",s.revision)).toMatchObject({binary:true,text:""});
    expect((await readGitCommitDiff(root,"large.log",s.revision)).truncated).toBe(true);
  },60000);
  it("resolves bound session root in IPC and refuses project changes during a read or save",async()=>{
    base();write("first.txt","ui");
    type Handler=(event:IpcMainInvokeEvent,...args:unknown[])=>unknown;
    const handlers=new Map<string,Handler>();
    const authorized=(_e:IpcMainInvokeEvent,id:unknown,session:unknown)=>{if(id!=="project"||session!=="bound")throw Error("denied");return root;};
    registerGitCommitIpc({handle:(name,fn)=>{handlers.set(name,fn);}},authorized,()=>"git",()=>{});
    const event={} as IpcMainInvokeEvent;const invoke=async(name:string,...args:unknown[])=>handlers.get("project:commit-"+name)!(event,...args);
    await expect(invoke("status","wrong","bound")).rejects.toThrow("denied");
    const s=await invoke("status","project","bound") as Awaited<ReturnType<typeof readGitCommitStatus>>;
    expect(await invoke("count","project","bound")).toBe(0);
    expect(await invoke("diff","project","first.txt",s.revision,"bound")).toMatchObject({path:"first.txt",binary:false});
    await expect(invoke("selected","project",{revision:s.revision,paths:["first.txt"],message:"IPC"},"wrong")).rejects.toThrow("denied");
    const result=await invoke("selected","project",{revision:s.revision,paths:["first.txt"],message:"IPC"},"bound");
    expect(result).toEqual({commit:git("rev-parse","HEAD")});
  },60000);
});
