import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import { readGitCommitCount, readGitCommitDiff, readGitCommitStatus, saveGitCommit } from "./git-commit";

// Opt-in: avoids creating a large test repository on normal unit-test runs.
it.skipIf(process.env.MOMENTUM_GIT_SAVE_SCALE !== "1")("records bounded-workspace operations on 200 branch tips, 5,200 commits, 1,200 dirty files",async()=>{
  const root=mkdtempSync(path.join(tmpdir(),"momentum-selective-scale-"));
  const git=(args:string[], input?:string)=>execFileSync("git",args,{cwd:root,input,encoding:"utf8",windowsHide:true}).trimEnd();
  try {
    git(["init","-q","-b","main"]);git(["config","user.name","QA"]);git(["config","user.email","qa@example.invalid"]);
    git(["config","core.autocrlf","false"]);git(["config","core.hooksPath",path.join(root,"no-hooks")]);git(["config","commit.gpgSign","false"]);
    let batch="";
    for(let n=1;n<=5200;n++){
      const base=n<=5001,ref=base?"main":"topic/"+n;
      batch+="commit refs/heads/"+ref+"\nmark :"+n+"\ncommitter QA <qa@example.invalid> "+(1700000000+n)+" +0000\ndata 1\nx\n"+
        (n===1?"":"from :"+(base?n-1:n-202)+"\n")+"\n";
    }
    git(["fast-import","--quiet"],batch);
    expect(git(["rev-list","--count","--all"])).toBe("5200");expect(git(["for-each-ref","--format=%(refname)","refs/heads"]).split("\n")).toHaveLength(200);
    for(let group=0;group<12;group++){
      const dir=path.join(root,"group-"+group);mkdirSync(dir);
      for(let i=0;i<100;i++)writeFileSync(path.join(dir,"item-"+i+".txt"),"example\n");
    }
    git(["add","--","group-*"]);
    const round=(n:number)=>Math.round(n*10)/10;
    const countMs:number[]=[],snapshotMs:number[]=[];
    let status:Awaited<ReturnType<typeof readGitCommitStatus>>|undefined;
    for(let n=0;n<3;n++) {
      let start=performance.now();
      expect(await readGitCommitCount(root)).toBe(1200);countMs.push(round(performance.now()-start));
      start=performance.now();status=await readGitCommitStatus(root);snapshotMs.push(round(performance.now()-start));expect(status.files).toHaveLength(1200);
    }
    if(!status)throw Error("No snapshot");
    const name="group-2/item-17.txt";
    const file=status.files.find(file=>file.path===name)!;
    let start=performance.now();const diff=await readGitCommitDiff(root,file,status.revision);const diffMs=round(performance.now()-start);expect(diff.text).toContain("+example");
    start=performance.now();await saveGitCommit(root,{revision:status.revision,files:[file],message:"pick exactly one file"});const saveMs=round(performance.now()-start);
    expect(git(["diff-tree","--no-commit-id","--name-only","-r","HEAD"])).toBe(name);
    expect(await readGitCommitCount(root)).toBe(1199);expect(git(["rev-list","--count","--all"])).toBe("5201");
    console.info("MOMENTUM_GIT_COMMIT_SCALE",JSON.stringify({branches:200,commits:5200,dirtyFiles:1200,countMs,snapshotMs,diffMs,saveMs,remaining:1199}));
  } finally { rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:30}); }
},120000);
