import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { Api, Context, Model } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import type { GitCommitSnapshot } from "../../shared/git-commit";
import { registerGitCommitIpc } from "./git-commit-ipc";
import { readGitCommitCount, readGitCommitDiff, readGitCommitStatus, saveGitCommit } from "./git-commit";
import { withGitMutationLock } from "./git-commit-lock";

let root:string;
function git(...args:string[]) {return execFileSync("git",["-c","core.fsmonitor=false",...args],{cwd:root,encoding:"utf8",windowsHide:true}).trimEnd();}
const write=(name:string,data:string|Buffer)=>writeFileSync(path.join(root,name),data);
function fileAt(snapshot: GitCommitSnapshot, name: string) {
  const {path,revision}=snapshot.files.find(f=>f.path===name)!;
  return {path,revision};
}
const selection=(snapshot: GitCommitSnapshot, ...paths: string[]) => ({
  revision:snapshot.revision,files:paths.map(name=>fileAt(snapshot,name)),message:"save selected",
});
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
    expect(await readGitCommitCount(root)).toBe(2);expect((await readGitCommitDiff(root,fileAt(s,"ordinary.txt"),s.revision)).text).toContain("+picked");
    expect((await readGitCommitDiff(root,fileAt(s,"-new file.txt"),s.revision)).text).toContain("+new");
    const req=selection(s,"ordinary.txt","-new file.txt");
    const {commit}=await saveGitCommit(root,req);
    expect(git("rev-parse","HEAD")).toBe(commit);expect(git("rev-parse","HEAD^")).toBe(old);
    expect(git("diff-tree","--no-commit-id","--name-only","-r","HEAD").split("\n")).toEqual(["-new file.txt","ordinary.txt"]);
    expect(git("show",":other.txt")).toBe("preexisting staged");expect(readFileSync(path.join(root,"other.txt"),"utf8")).toBe("more edits\n");
    expect(git("show","HEAD:other.txt")).toBe("base");expect(git("diff","--cached","--name-only")).toBe("other.txt");
    await expect(saveGitCommit(root,req)).rejects.toThrow("GIT_STALE");
  },60000);
  it("allows unrelated unstaged and staged edits even while preparing the selected commit",async()=>{
    const head=base();write("ordinary.txt","reviewed\n");
    const s=await readGitCommitStatus(root);
    write("other.txt","staged after review\n");git("add","--","other.txt");
    expect((await readGitCommitDiff(root,fileAt(s,"ordinary.txt"),s.revision)).text).toContain("+reviewed");
    let checks=0;
    const {commit}=await saveGitCommit(root,selection(s,"ordinary.txt"),"git",()=>{
      if (++checks===2) write("other.txt","edited while saving\n");
    });
    expect(checks).toBe(2);
    expect(git("rev-parse","HEAD")).toBe(commit);expect(git("rev-parse","HEAD^")).toBe(head);
    expect(git("diff-tree","--no-commit-id","--name-only","-r",commit)).toBe("ordinary.txt");
    expect(git("show",":other.txt")).toBe("staged after review");
    expect(readFileSync(path.join(root,"other.txt"),"utf8")).toBe("edited while saving\n");
  },60000);
  it("rejects a selected file changed while saving, leaving the newer edit and index intact",async()=>{
    const head=base();write("ordinary.txt","reviewed\n");
    const s=await readGitCommitStatus(root);const index=readFileSync(path.join(root,".git","index"));
    let checks=0;
    await expect(saveGitCommit(root,selection(s,"ordinary.txt"),"git",()=>{
      if (++checks===2) write("ordinary.txt","edited while saving\n");
    })).rejects.toThrow("GIT_STALE");
    await expect(readGitCommitDiff(root,fileAt(s,"ordinary.txt"),s.revision)).rejects.toThrow("GIT_STALE");
    expect(git("rev-parse","HEAD")).toBe(head);
    expect(readFileSync(path.join(root,".git","index"))).toEqual(index);
    expect(readFileSync(path.join(root,"ordinary.txt"),"utf8")).toBe("edited while saving\n");
  },60000);
  it("does not replace a directory containing an unrelated staged file",async()=>{
    const head=base();mkdirSync(path.join(root,"nested"));write("nested/staged.txt","keep\n");
    git("add","--","nested/staged.txt");rmSync(path.join(root,"nested"),{recursive:true});write("nested","replace\n");
    const s=await readGitCommitStatus(root);
    await expect(saveGitCommit(root,selection(s,"nested"))).rejects.toThrow("GIT_UNSELECTABLE");
    expect(git("rev-parse","HEAD")).toBe(head);
    expect(git("show",":nested/staged.txt")).toBe("keep");
  },60000);
  it("rejects forged paths, stale content and unsupported partial stages without changing real index",async()=>{
    const head=base();write("ordinary.txt","a\n");git("add","--","ordinary.txt");write("ordinary.txt","b\n");write("other.txt","review\n");
    const s=await readGitCommitStatus(root); const index=readFileSync(path.join(root,".git","index"));
    for(const name of ["../escape","unlisted.txt"]) await expect(saveGitCommit(root,{...selection(s,"other.txt"),files:[{...fileAt(s,"other.txt"),path:name}]})).rejects.toThrow();
    await expect(saveGitCommit(root,selection(s,"ordinary.txt"))).rejects.toThrow("GIT_UNSELECTABLE");
    write("other.txt","changed after review\n");
    await expect(saveGitCommit(root,selection(s,"other.txt"))).rejects.toThrow("GIT_STALE");
    expect(readFileSync(path.join(root,".git","index"))).toEqual(index);expect(git("rev-parse","HEAD")).toBe(head);
  },60000);
  it("updates the intended branch even if a tag has the same short name",async()=>{
    const old=base();git("tag","main");write("ordinary.txt","changed\n");
    const s=await readGitCommitStatus(root);expect(s.branch).toBe("main");
    const {commit}=await saveGitCommit(root,selection(s,"ordinary.txt"));
    expect(git("rev-parse","refs/heads/main")).toBe(commit);expect(git("rev-parse","refs/tags/main")).toBe(old);
  },60000);
  it("accepts a first commit without adding other staged content or creating a phantom parent",async()=>{
    write("stage.txt","already staged");git("add","--","stage.txt");write("first.txt","picked");
    const s=await readGitCommitStatus(root);expect(s.head).toBeNull();
    await saveGitCommit(root,selection(s,"first.txt"));
    expect(git("ls-tree","--name-only","HEAD")).toBe("first.txt");expect(git("diff","--cached","--name-only")).toBe("stage.txt");
    expect(git("rev-list","--parents","-n","1","HEAD").split(" ")).toHaveLength(1);
  },60000);
  it("commits explicitly selected deletion, rejects empty and duplicate selections",async()=>{
    base();rmSync(path.join(root,"ordinary.txt"));const s=await readGitCommitStatus(root);
    for(const paths of [[],["ordinary.txt","ordinary.txt"]]) await expect(saveGitCommit(root,selection(s,...paths))).rejects.toThrow("GIT_INVALID_REQUEST");
    await saveGitCommit(root,selection(s,"ordinary.txt"));expect(git("ls-tree","--name-only","HEAD")).toBe("other.txt");
  },60000);
  it("does not bypass repository hooks, operate during a merge, or touch dirty bytes on denied write",async()=>{
    const head=base();write("ordinary.txt","changed\n");
    mkdirSync(path.join(root,"unused-hooks"));writeFileSync(path.join(root,"unused-hooks","pre-commit"),"#!/bin/sh\nexit 0\n",{mode:0o755});
    const s=await readGitCommitStatus(root);const req=selection(s,"ordinary.txt");const index=readFileSync(path.join(root,".git","index"));
    await expect(saveGitCommit(root,req)).rejects.toThrow("GIT_COMMIT_HOOK");
    rmSync(path.join(root,"unused-hooks","pre-commit"));let checks=0, releases=0;
    const after=await readGitCommitStatus(root);
    await expect(saveGitCommit(root,{...req,revision:after.revision},"git",()=>{if(++checks===2)throw Error("GIT_BUSY");},()=>()=>{releases++;})).rejects.toThrow("GIT_BUSY");
    expect(releases).toBe(1);expect(readFileSync(path.join(root,".git","index"))).toEqual(index);expect(git("rev-parse","HEAD")).toBe(head);
    writeFileSync(path.join(root,".git","MERGE_HEAD"),head+"\n");
    const active=await readGitCommitStatus(root);expect(active.blockedReason).toBe("GIT_IN_PROGRESS");
    await expect(saveGitCommit(root,req)).rejects.toThrow("GIT_IN_PROGRESS");
  },60000);
  it("leaves another Git client's index.lock untouched",async()=>{
    const head=base();write("ordinary.txt","save");const s=await readGitCommitStatus(root);
    writeFileSync(path.join(root,".git","index.lock"),"not ours");
    await expect(saveGitCommit(root,selection(s,"ordinary.txt"))).rejects.toThrow("GIT_BUSY");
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
    expect(await readGitCommitDiff(root,fileAt(s,"binary.bin"),s.revision)).toMatchObject({binary:true,text:""});
    expect((await readGitCommitDiff(root,fileAt(s,"large.log"),s.revision)).truncated).toBe(true);
  },60000);
  it("generates a one-line message from selected changes only and never creates a commit",async()=>{
    const head=base();write("ordinary.txt","unchanged context\nbefore\n");write(".env","PLACEHOLDER=before\n");
    git("add","--","ordinary.txt",".env");git("commit","-qm","fixture");
    const reviewHead=git("rev-parse","HEAD");expect(reviewHead).not.toBe(head);
    write("ordinary.txt","unchanged context\nafter\n");write(".env","PLACEHOLDER=after\n");
    write("other.txt","unselected content\n");write("new.txt","untracked content\n");
    const s=await readGitCommitStatus(root), index=readFileSync(path.join(root,".git","index"));
    const {revision,files}=selection(s,"ordinary.txt","new.txt",".env");
    const handlers=new Map<string,(event:IpcMainInvokeEvent,...args:unknown[])=>unknown>();
    const frame={}, sender=Object.assign(new EventEmitter(),{id:1,mainFrame:frame,isDestroyed:()=>false});
    const event={sender,senderFrame:frame} as unknown as IpcMainInvokeEvent;
    const completeSimple=vi.fn(async (_model:Model<Api>,_context:Context)=>fauxAssistantMessage("```text\n提交说明：修正本地配置\n\n调整配置加载方式。\n```"));
    const getBackend=vi.fn(async()=>({ model:{id:"session-model"} as Model<Api>,runtime:{completeSimple},isCurrent:()=>true }));
    registerGitCommitIpc({handle:(name,fn)=>{handlers.set(name,fn);}},(_e,id,session)=>{
      if(id!=="project"||session!=="bound")throw Error("denied");return root;
    },()=>"git",()=>{},undefined,{getBackend,language:()=>"zh-CN"});
    const generate=handlers.get("project:commit-generate-message")!;
    const cancel=handlers.get("project:commit-cancel-message")!;
    const token="687d26f2-9e9b-4f1a-849a-5adb9921525a";
    const request=()=>Promise.resolve(generate(event,"project",{revision,files},token,"bound"));
    await expect(Promise.resolve(generate(event,"wrong",{revision,files},token,"bound"))).rejects.toThrow("denied");
    expect(getBackend).not.toHaveBeenCalled();
    await expect(request()).resolves.toBe("修正本地配置");
    expect(getBackend).toHaveBeenCalledWith("bound");
    const context=completeSimple.mock.calls[0]![1];
    expect(context.systemPrompt).toContain("Simplified Chinese");
    expect(context.tools).toBeUndefined();
    expect(context.messages[0]).toMatchObject({content:JSON.stringify({
      files:[{path:"ordinary.txt",status:"modified"},{path:"new.txt",status:"untracked"}],
      samples:[{path:"ordinary.txt",changes:"-before\n+after"}],omittedFiles:1,
    })});
    const aborting=request();cancel(event,token);
    await expect(aborting).rejects.toThrow();
    expect(completeSimple).toHaveBeenCalledOnce();
    completeSimple.mockResolvedValueOnce({ ...fauxAssistantMessage(""), stopReason:"error", errorMessage:"401 Unauthorized: do not propagate upstream details" });
    await expect(request()).rejects.toThrow(/^GIT_COMMIT_AI_PROVIDER:authentication$/);
    completeSimple.mockResolvedValueOnce({ ...fauxAssistantMessage("partial"), stopReason:"length" });
    await expect(request()).rejects.toThrow("GIT_COMMIT_AI_OUTPUT");
    completeSimple.mockImplementationOnce(async()=>{
      write("ordinary.txt","changed since generation\n");return fauxAssistantMessage("stale suggestion");
    });
    await expect(request()).rejects.toThrow("GIT_STALE");
    expect(git("rev-parse","HEAD")).toBe(reviewHead);
    expect(readFileSync(path.join(root,".git","index"))).toEqual(index);
    expect(sender.listenerCount("destroyed")).toBe(0);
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
    expect(await invoke("diff","project",fileAt(s,"first.txt"),s.revision,"bound")).toMatchObject({path:"first.txt",binary:false});
    await expect(invoke("selected","project",selection(s,"first.txt"),"wrong")).rejects.toThrow("denied");
    const result=await invoke("selected","project",selection(s,"first.txt"),"bound");
    expect(result).toEqual({commit:git("rev-parse","HEAD")});
  },60000);
});
