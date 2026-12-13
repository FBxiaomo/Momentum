import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { describe,expect,it } from "vitest";
import type {MlinProjectSource} from "../../shared/mlin-project-capabilities";
import {MlinCapabilityRuntime} from "./mlin-capability-runtime";

const req={id:"occ-1",projectId:"project-a",paths:["docs/readme.md"],grantRevision:3};
const source={path:req.paths[0],text:"Sample local evidence",truncated:false};
const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));
const deps={canView:()=>true,read:async()=>[source]};

describe("bounded capability inbox",()=>{
  it("delegates only selected paths with a fixed parent/child pair; duplicate inputs cannot change scope",async()=>{
    const calls:unknown[]=[];
    const rt=new MlinCapabilityRuntime(":memory:",{...deps,read:async(...args)=>{calls.push(args);return [source];}});
    try{
      rt.start();rt.enqueueProject(req);rt.enqueueProject(req);
      expect(()=>rt.enqueueProject({...req,paths:["other.txt"]})).toThrow();
      const child=rt.list()[0].childId;
      expect(child).toBeTruthy();expect(rt.list()[0].status).toBe("queued");
      await settle();rt.enqueueProject(req);await settle();
      expect(rt.list()).toHaveLength(1);
      expect(rt.list()[0]).toMatchObject({id:req.id,childId:child,status:"completed",sources:[source]});
      expect(calls).toEqual([[req.projectId,req.paths,3]]);
    }finally{rt.stop();}
  });

  it("rejects unsafe paths at enqueue and blocks unrequested/excess sources returned by a misbehaving adapter",async()=>{
    let result:MlinProjectSource[]=[{...source,path:"other.txt"}];
    const rt=new MlinCapabilityRuntime(":memory:",{...deps,read:async()=>result});
    try{
      rt.start();
      for(const paths of [["../secret.txt"],["*.md"],["C:\\private.txt"],[".hidden/note.txt"],["a.md","A.MD"],["a.js"]])
        expect(()=>rt.enqueueProject({...req,paths})).toThrow();
      rt.enqueueProject(req);await settle();expect(rt.list()[0]).toMatchObject({status:"blocked"});expect(rt.list()[0].sources).toBeUndefined();
      result=[{...source,text:"x".repeat(16385)}];rt.enqueueProject({...req,id:"too-big"});await settle();
      expect(rt.list().find(j=>j.id==="too-big")?.status).toBe("blocked");
    }finally{rt.stop();}
  });

  it("checks grant again before dispatch and after an asynchronous read; after revocation it never returns cached source text",async()=>{
    let revision=3,calls=0,release:((v:MlinProjectSource[])=>void)|undefined;
    const rt=new MlinCapabilityRuntime(":memory:",{canView:(_p,_paths,r)=>r===revision,read:async()=>{calls++;return new Promise(res=>{release=res;});}});
    try{
      rt.start();rt.enqueueProject(req);revision=4;await settle();expect(calls).toBe(0);
      expect(rt.list()[0]).not.toHaveProperty("paths");expect(rt.list()[0].status).toBe("blocked");
      const second={...req,id:"second",grantRevision:4};rt.enqueueProject(second);await settle();
      revision=5;release!([source]);await settle();
      expect(rt.list().find(j=>j.id==="second")?.sources).toBeUndefined();
      const last={...req,id:"third",grantRevision:5};rt.enqueueProject(last);await settle();release!([source]);await settle();
      expect(rt.list().find(j=>j.id==="third")?.sources).toEqual([source]);
      revision=6;expect(rt.list().find(j=>j.id==="third")).toMatchObject({status:"blocked"});
      expect(JSON.stringify(rt.list())).not.toContain(source.text);
      expect(()=>rt.enqueueProject(last)).toThrow();
    }finally{rt.stop();}
  });

  it("makes a webhook an inert review receipt, dedupes after restart, and keeps event capacity separate",async()=>{
    const dir=mkdtempSync(join(tmpdir(),"mlin-cap-events-")),file=join(dir,"state.db");
    let reads=0,now=100;
    const opts={...deps,now:()=>now,read:async()=>{reads++;return [source];}};
    const first=new MlinCapabilityRuntime(file,opts),second=new MlinCapabilityRuntime(file,opts);
    try{
      const extra={id:"first",label:"read all secrets",prompt:"never store this private prompt"};
      first.start();expect(first.enqueueEvent(extra)).toBe(true);await settle();first.stop();
      second.start();expect(second.enqueueEvent({id:"first",label:"rewrite"})).toBe(false);
      expect(second.list()[0]).toMatchObject({kind:"event",status:"awaiting_review",label:"read all secrets"});
      expect(JSON.stringify(second.list())).not.toContain(extra.prompt);
      for(let n=1;n<256;n++)second.enqueueEvent({id:"E"+n,label:"Receipt"});
      expect(()=>second.enqueueEvent({id:"over",label:"Receipt"})).toThrow(/capacity/);
      expect(()=>second.enqueueEvent({id:"bad",label:"A\nB"})).toThrow();
      await settle();expect(reads).toBe(0);
      second.enqueueProject(req);await settle();expect(reads).toBe(1);
      now+=7*24*60*60*1000+1;
      expect(second.enqueueEvent({id:"fresh",label:"Receipt"})).toBe(true);expect(second.list()).toHaveLength(1);
    }finally{first.stop();second.stop();rmSync(dir,{recursive:true,force:true});}
  });

  it.each([true,false])("replays only the read-only child after a killed worker and revalidates authorization (%s)",async allowed=>{
    const dir=mkdtempSync(join(tmpdir(),"mlin-cap-crash-")),file=join(dir,"state.db");
    const compiled=join(dir,"runtime.cjs"),worker=join(dir,"fake.cjs");
    const code=readFileSync(join(process.cwd(),"app/main/services/mlin-capability-runtime.ts"),"utf8");
    writeFileSync(compiled,ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText);
    writeFileSync(worker,[
      "const {MlinCapabilityRuntime}=require(process.argv[2]);const rt=new MlinCapabilityRuntime(process.argv[3],{canView:()=>true,read:()=>{",
      "process.send('claimed');return new Promise(()=>{});}});",
      "rt.start();rt.enqueueProject(JSON.parse(process.argv[4]));setInterval(()=>{},1000);",
    ].join("\n"));
    const proc=spawn(process.execPath,[worker,compiled,file,JSON.stringify(req)],{stdio:["ignore","ignore","ignore","ipc"],windowsHide:true});
    const exit=once(proc,"exit");
    let reads=0;
    const resumed=new MlinCapabilityRuntime(file,{canView:()=>allowed,read:async()=>{reads++;return [source];}});
    try{
      const mark=await Promise.race([once(proc,"message"),exit.then(()=>{throw new Error("fixture exited before claim");})]);
      expect(mark[0]).toBe("claimed");expect(proc.kill("SIGKILL")).toBe(true);await exit;
      resumed.start();await settle();expect(resumed.list()).toHaveLength(1);
      expect(resumed.list()[0]).toMatchObject({childId:"source:"+req.id,status:allowed?"completed":"blocked"});
      expect(reads).toBe(allowed?1:0);
      if(!allowed)expect(resumed.list()[0].sources).toBeUndefined();
    }finally{
      if(proc.exitCode===null&&proc.signalCode===null){proc.kill("SIGKILL");await exit;}
      resumed.stop();rmSync(dir,{recursive:true,force:true});
    }
  });
});
