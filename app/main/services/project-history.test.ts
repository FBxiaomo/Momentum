import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HistoryBlockCache, readProjectHistory, readHistoryBranches, readHistoryDetail, readHistoryFileDiff } from "./project-history";
const root=mkdtempSync(path.join(tmpdir(),"momentum-git-graph-test-"));
const git=(...args:string[])=>execFileSync("git",["-c","user.name=QA","-c","user.email=qa@example.invalid","-c","commit.gpgSign=false",
  "-c","core.hooksPath="+path.join(root,"unused"),...args],{cwd:root,encoding:"utf8",windowsHide:true}).trim();
const commit=(name:string)=>{writeFileSync(path.join(root,name),name+"\n");git("add","--",name);git("commit","-qm",name);return git("rev-parse","HEAD");};
let first:string,merge:string,side:string;
beforeAll(()=>{git("init","-q","-b","main");first=commit("base.txt");git("switch","-qc","experiment");side=commit("侧栏.txt");
  git("switch","-q","main");commit("core.txt");git("merge","--no-ff","-qm","merge","experiment");merge=git("rev-parse","HEAD");
  writeFileSync(path.join(root,"pending.txt"),"do not touch");git("add","pending.txt");});
afterAll(()=>rmSync(root,{recursive:true,force:true}));
it("reads ordered real parents, including both sides of a merge, without touching the staged work",async()=>{
  const status=git("status","--porcelain=v1"), tree=git("write-tree");
  const h=await readProjectHistory(root);
  expect(h.head).toBe(merge);expect(h.branch).toBe("main");expect(h.commits[0].parents).toHaveLength(2);
  expect(h.commits[0].parents).toContain(side);expect(h.commits.map(x=>x.id)).toContain(first);
  expect(git("status","--porcelain=v1")).toBe(status);expect(git("write-tree")).toBe(tree);expect(git("rev-parse","HEAD")).toBe(merge);
});
it("bounds history and marks older parents outside the view",async()=>{const h=await readProjectHistory(root,1);expect(h.hasMore).toBe(true);expect(h.commits.length).toBe(1);expect(h.commits[0].parents.length).toBe(2)});
it("shows a root snapshot and merge diff against first parent, preserving unicode",async()=>{
  expect((await readHistoryDetail(root,first)).files[0]).toEqual({path:"base.txt",added:1,removed:0});
  expect((await readHistoryDetail(root,merge)).files.map(f=>f.path)).toEqual(["侧栏.txt"]);
  const firstDiff=await readHistoryFileDiff(root,first,"base.txt");
  expect(firstDiff.binary).toBe(false);expect(firstDiff.truncated).toBe(false);
  expect(firstDiff.patch).toContain("+base.txt");
  const mergeDiff=await readHistoryFileDiff(root,merge,"侧栏.txt");
  expect(mergeDiff.binary).toBe(false);expect(mergeDiff.patch).toContain("+侧栏.txt");
  await expect(readHistoryFileDiff(root,"--all","base.txt")).rejects.toThrow("Invalid commit id");
  await expect(readHistoryFileDiff(root,first,"")).rejects.toThrow("Invalid file path");
  await expect(readHistoryFileDiff(root,first,"a\0b")).rejects.toThrow("Invalid file path");
});
it("rejects flags, arbitrary revisions, oversized requests and subdirectories",async()=>{
  await expect(readHistoryDetail(root,"--all")).rejects.toThrow();await expect(readHistoryDetail(root,"main")).rejects.toThrow();
  await expect(readProjectHistory(root,99999)).rejects.toThrow();const dir=path.join(root,"child");mkdirSync(dir);
  await expect(readProjectHistory(dir)).rejects.toThrow("root");
});
it("represents an unborn HEAD and detached HEAD honestly",async()=>{
  const tmp=mkdtempSync(path.join(tmpdir(),"momentum-empty-"));
  try {execFileSync("git",["init","-q","-b","blank",tmp]);const h=await readProjectHistory(tmp);
    expect(h).toMatchObject({branch:"blank",head:null,commits:[],hasMore:false});
  }finally{rmSync(tmp,{recursive:true,force:true})}
  git("switch","--detach","-q","HEAD");try{expect((await readProjectHistory(root)).branch).toBeNull()}finally{git("switch","-q","main")}
});

it("pages history without overlap; a selected tip excludes other branches and remains pinned",async()=>{
  const all=await readProjectHistory(root);
  const pages=await Promise.all([0,2].map(skip=>readProjectHistory(root,2,undefined,skip)));
  expect(pages[0].revision).toBe(pages[1].revision);
  expect(pages.flatMap(p=>p.commits.map(c=>c.id))).toEqual(all.commits.map(c=>c.id));
  const branches=await readHistoryBranches(root);
  expect(branches).toEqual([{name:"experiment",id:side,kind:"local"},{name:"main",id:merge,kind:"local"}]);
  const scoped=await readProjectHistory(root,2,undefined,0,side);
  expect(scoped.commits.map(c=>c.id)).toEqual([side,first]); expect(scoped.head).toBe(merge);
  for(const bad of ["HEAD","--all","f".repeat(41),"a".repeat(40)+"\n--all"]) {
    await expect(readProjectHistory(root,2,undefined,0,bad)).rejects.toThrow("tip");
  }
  for(const bad of [-1,1.25,Number.MAX_SAFE_INTEGER]) await expect(readProjectHistory(root,2,undefined,bad)).rejects.toThrow("offset");
  await expect(readProjectHistory(root,2,undefined,0,"e".repeat(40))).rejects.toThrow();
  const bySubject=await readProjectHistory(root,10,undefined,0,undefined,"侧栏");
  expect(bySubject.commits.map(c=>c.id)).toEqual([side]);
  const bySha=await readProjectHistory(root,10,undefined,0,undefined,first.slice(0,8));
  expect(bySha.commits.map(c=>c.id)).toContain(first);
  const byAuthor=await readProjectHistory(root,10,undefined,0,undefined,"author:QA");
  expect(byAuthor.commits.length).toBeGreaterThanOrEqual(4);
  await expect(readProjectHistory(root,10,undefined,0,undefined,"a\0b")).rejects.toThrow("query");
});
it("reaches an off-page branch among 200 distinct tips and pages beyond the previous 384-record limit",async()=>{
  const tmp=mkdtempSync(path.join(tmpdir(),"momentum-many-refs-"));
  try {
    execFileSync("git",["init","-q","-b","main",tmp]);
    let batch="";
    for(let i=1;i<=620;i++){
      const ref=i<=421?"main":"topic/"+i;
      batch+="commit refs/heads/"+ref+"\nmark :"+i+"\ncommitter QA <qa@example.invalid> "+(1700000000+i)+" +0000\ndata 1\nx\n"+(i===1?"":"from :"+(i<=421?i-1:1)+"\n")+"\n";
    }
    execFileSync("git",["fast-import","--quiet"],{cwd:tmp,input:batch,windowsHide:true});
    const branches=await readHistoryBranches(tmp);
    expect(branches.length).toBe(200); expect(new Set(branches.map(b=>b.id)).size).toBe(200);
    const front=await readProjectHistory(tmp,48);
    const known=new Set(front.commits.map(c=>c.id)), outside=branches.find(b=>!known.has(b.id))!;
    expect((await readProjectHistory(tmp,2,undefined,0,outside.id)).commits[0].id).toBe(outside.id);
    const reference=execFileSync("git",["rev-list","--topo-order","HEAD","--branches","--remotes","--tags"],{cwd:tmp,encoding:"utf8"}).trim().split(/\r?\n/);
    const collected:string[]=[];
    let page=front;
    for(;;) {
      collected.push(...page.commits.map(c=>c.id));
      if(!page.hasMore) break;
      page=await readProjectHistory(tmp,48,undefined,collected.length);
      expect(page.revision).toBe(front.revision);
    }
    expect(collected).toEqual(reference);
    expect(new Set(collected).size).toBe(620);
    const expected=reference.slice(400,404);
    expect((await readProjectHistory(tmp,4,undefined,400)).commits.map(c=>c.id)).toEqual(expected);
    const longName="release/"+("season-".repeat(20))+"winter";
    execFileSync("git",["update-ref","refs/heads/"+longName,outside.id],{cwd:tmp});
    expect(await readHistoryBranches(tmp)).toContainEqual({name:longName,id:outside.id,kind:"local"});
    execFileSync("git",["tag","qa-previous",outside.id],{cwd:tmp});
    const tagged=await readProjectHistory(tmp,1);
    execFileSync("git",["tag","qa-next",outside.id],{cwd:tmp});
    // A second label pointing at an existing object must also invalidate decorations.
    expect((await readProjectHistory(tmp,1)).revision).not.toBe(tagged.revision);
    execFileSync("git",["update-ref","refs/heads/topic/620",branches[0].id],{cwd:tmp});
    expect((await readProjectHistory(tmp,1)).revision).not.toBe(front.revision);
  } finally {rmSync(tmp,{recursive:true,force:true});}
},60000);

it("one-process commit detail validates exact object type and handles empty commits",async()=>{
  const tmp=mkdtempSync(path.join(tmpdir(),"momentum-detail-types-"));
  const run=(...args:string[])=>execFileSync("git",["-c","user.name=QA","-c","user.email=qa@example.invalid","-c","commit.gpgSign=false","-c","tag.gpgSign=false",...args],{cwd:tmp,encoding:"utf8",windowsHide:true}).trim();
  try{
    run("init","-q","-b","main");run("commit","--allow-empty","-qm","empty");
    const id=run("rev-parse","HEAD"), tree=run("rev-parse","HEAD^{tree}");
    expect(await readHistoryDetail(tmp,id)).toEqual({files:[],total:0});
    run("tag","-a","label","-m","a label",id);
    await expect(readHistoryDetail(tmp,run("rev-parse","label"))).rejects.toThrow();
    await expect(readHistoryDetail(tmp,tree)).rejects.toThrow();
    writeFileSync(path.join(tmp,"special spaces.txt"),"hello");
    run("add","special spaces.txt");run("commit","-qm","filename");
    const next=run("rev-parse","HEAD"), blob=run("rev-parse","HEAD:special spaces.txt");
    expect(await readHistoryDetail(tmp,next)).toEqual({files:[{path:"special spaces.txt",added:1,removed:0}],total:1});
    await expect(readHistoryDetail(tmp,blob)).rejects.toThrow();
  }finally{rmSync(tmp,{recursive:true,force:true})}
});

it("lists remote-tracking branches offline without symbolic aliases or identity loss",async()=>{
  git("update-ref","refs/remotes/origin/main",merge);
  git("update-ref","refs/remotes/origin/remote-only",side);
  git("update-ref","refs/heads/origin/main",side);
  git("symbolic-ref","refs/remotes/origin/HEAD","refs/remotes/origin/main");
  try {
    const rows=await readHistoryBranches(root);
    expect(rows).toContainEqual({name:"origin/main",id:side,kind:"local"});
    expect(rows).toContainEqual({name:"origin/main",id:merge,kind:"remote"});
    expect(rows).toContainEqual({name:"origin/remote-only",id:side,kind:"remote"});
    expect(rows.find(b=>b.name==="origin/HEAD")).toBeUndefined();
  }finally {
    git("symbolic-ref","--delete","refs/remotes/origin/HEAD");
    git("update-ref","-d","refs/remotes/origin/main");
    git("update-ref","-d","refs/remotes/origin/remote-only");
    git("update-ref","-d","refs/heads/origin/main");
  }
});

it("shares one demand-loaded block across pages and invalidates references, repos and explicit refresh",async()=>{
  const cache=new HistoryBlockCache();
  let launches=0;
  const load=async()=>{launches++;return []};
  await cache.read("repo","revision",0,true,load);
  for(let i=0;i<3;i++) await cache.read("repo","revision",0,false,load);
  expect(launches).toBe(1);
  await cache.read("repo","revision",192,false,load);
  expect(launches).toBe(2);
  await cache.read("repo","new-revision",0,false,load);
  await cache.read("other repo","revision",0,false,load);
  expect(launches).toBe(4);
  await cache.read("repo","revision",0,true,load);
  await cache.read("repo","revision",192,false,load);
  expect(launches).toBe(6);
});

it("does not retain an oversized block and releases idle cache timers",async()=>{
  vi.useFakeTimers();
  try {
    const cache=new HistoryBlockCache(),big={id:"c",parents:[],refs:"",subject:"a".repeat(300_000),author:"A",date:""};
    let loads=0;const load=async()=>{loads++;return [big]};
    await cache.read("repo","revision",0,false,load);await cache.read("repo","revision",0,false,load);
    expect(loads).toBe(2);
    const small=async()=>{loads++;return []};
    await cache.read("repo","revision",192,false,small);await cache.read("repo","revision",192,false,small);
    expect(loads).toBe(3);expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(20_001);expect(vi.getTimerCount()).toBe(0);
    await cache.read("repo","revision",192,false,small);expect(loads).toBe(4);
  } finally {vi.useRealTimers()}
});
