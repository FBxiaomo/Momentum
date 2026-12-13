import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { Store } from "../store";
import type { MemoryPort } from "./client";
import { MemoryDatabase } from "./database";
import { MemoryService, type MemorySessionContext } from "./service";

vi.mock("../session-cache",()=>({readCache:()=>undefined}));
it("isolates Mlin assistant global memory strictly from all project memories",async()=>{
  const root=mkdtempSync(path.join(tmpdir(),"mlin-memory-isolation-")), db=new MemoryDatabase(path.join(root,"memory","memory.sqlite"),Date.now()-10_000);
  const port={call:vi.fn(async (name:string,...args:unknown[])=>Reflect.apply(Reflect.get(db,name),db,args))} as unknown as MemoryPort;
  const project=path.join(root,"ordinary-project");
  const store={getDataDir:()=>root,getSettings:()=>({memory:{enabled:true,background:true,enabledAt:1}}),getProjects:()=>[{id:"p",path:project,name:"test"}]} as unknown as Store;
  const backend=vi.fn(async()=>{throw new Error("No external backend allowed in fixture");});
  const service=new MemoryService(store,{port,busy:()=>false,getBackend:backend});
  const now=Date.now(), context=(projectPath:string,userText="记住我偏好简洁中文回复"):MemorySessionContext=>({sessionId:`session-${path.basename(projectPath)}`,projectPath,entries:[
    {type:"message",id:"u",parentId:null,timestamp:new Date(now).toISOString(),message:{role:"user",content:userText,timestamp:now}},
    {type:"message",id:"a",parentId:"u",timestamp:new Date(now+1).toISOString(),message:{role:"assistant",content:[{type:"text",text:"已收到"}],stopReason:"stop",timestamp:now+1}}],projection:[]});
  try {
    await service.initialize();
    const projectItem=db.save({kind:"decision",text:"项目P专属技术栈决策"},{projectId:"p",confirmed:true,source:{type:"manual",ref:"proj-seed"}}).item;
    for(const assistantDir of ["mlin-workspace","molin-workspace","mlin-workspace/nested"]){
      const ctx=context(path.resolve(root,assistantDir));
      // 助手工作区映射为全局作用域，可记录全局记忆，但绝不能触达任何项目记忆
      expect(service.project(ctx.projectPath)).toBeUndefined();
      expect(service.canRecord(ctx)).toBe(true);
      await expect(service.saveFromAgent(ctx,{kind:"decision",text:"越权写入项目"},"project","记住我偏好简洁中文回复","explicit")).rejects.toThrow("助手会话只保存全局记忆");
      await expect(service.saveFromAgent(ctx,{kind:"decision",text:"越权写入项目"},"project","记住我偏好简洁中文回复","explicit",undefined,undefined,"p")).rejects.toThrow("助手会话只保存全局记忆");
      await expect(service.query(ctx,{projectId:"p"})).rejects.toThrow("严格隔离");
      await expect(service.forgetFromAgent(context(path.resolve(root,assistantDir),"忘记项目P的这条记忆"),projectItem.key,"忘记项目P的这条记忆")).rejects.toThrow("严格隔离");
    }
    const mlinCtx=context(path.resolve(root,"mlin-workspace"));
    const savedGlobal=await service.saveFromAgent(mlinCtx,{kind:"preference",text:"用户偏好简洁中文回复"},"global","记住我偏好简洁中文回复","explicit");
    expect(savedGlobal.item.projectId).toBeUndefined();
    expect(savedGlobal.item.scope).toBe("global");
    // 助手检索只看到全局记忆，绝不泄露项目 P 记忆
    const mlinQuery=await service.query(mlinCtx,{query:""});
    expect(mlinQuery.items.map(i=>i.key)).toContain(savedGlobal.item.key);
    expect(mlinQuery.items.map(i=>i.key)).not.toContain(projectItem.key);
    // 项目 P 绝不能修改或忘记助手记录的全局记忆
    const ordinary=context(project,"忘记我偏好简洁中文回复");
    await expect(service.saveFromAgent(ordinary,{kind:"preference",text:"项目污染全局"},"global","忘记我偏好简洁中文回复","explicit")).rejects.toThrow("项目会话只保存本项目记忆");
    await expect(service.forgetFromAgent(ordinary,savedGlobal.item.key,"忘记我偏好简洁中文回复")).rejects.toThrow("不能在项目会话中修改或删除全局记忆");
    expect(db.get(savedGlobal.item.key)?.text).toBe("用户偏好简洁中文回复");
    expect(db.get(projectItem.key,"p")?.text).toBe("项目P专属技术栈决策");
  } finally {await service.close();db.close();rmSync(root,{recursive:true,force:true});}
});
