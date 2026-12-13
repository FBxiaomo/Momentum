import fs, { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { MlinService } from "./mlin-service";
import { nextManagedDue, runKey } from "./mlin-schedule-bridge";
import type { MlinSchedule, MlinScheduleInput } from "../../shared/mlin";
import type { MlinManagedAction, MlinManagedStatus } from "../../shared/mlin-managed-runtime";
const start = new Date(2026,6,6,8,0).getTime();
const base:MlinScheduleInput={title:"Fixture",prompt:"fixture-private",kind:"once",runAt:start,enabled:true,notifyWechat:false};
const old=process.env.MOMENTUM_HOME;
let home="",now=start;
beforeEach(()=>{now=start;home=mkdtempSync(join(tmpdir(),"mlin-managed-schedule-"));process.env.MOMENTUM_HOME=home;});
afterEach(()=>{if(old===undefined)delete process.env.MOMENTUM_HOME;else process.env.MOMENTUM_HOME=old;rmSync(home,{recursive:true,force:true});});
function fixture(){
  const results=new Map<string,{status:MlinManagedStatus;changedAt:number}>();
  const calls:MlinManagedAction[]=[];
  const legacy=vi.fn(async()=> "legacy");
  let routeRevision="model-v1";
  const bridge={route:()=>({label:"fake/text",revision:routeRevision}),getOccurrence:(id:string)=>results.get(id),enqueue:(a:MlinManagedAction)=>{
    if(!results.has(a.id)){calls.push(a);results.set(a.id,{status:"waiting_approval",changedAt:now});}
  }};
  const open=()=>new MlinService({managed:bridge,executeScheduledPrompt:legacy,now:()=>now});
  return {open,service:open(),legacy,bridge,calls,results,changeRoute:()=>{routeRevision="model-v2";}};
}
describe("opt-in Mlin managed scheduler",()=>{
  it("uses the old executor only for legacy; manual, timer and process reopen never double-submit managed",async()=>{
    const f=fixture();
    f.service.addSchedule(base);
    const id=f.service.addSchedule({...base,managed:true}).config.schedules[0].id;
    await f.service.runScheduleNow(id);
    await f.service.tickSchedules();await f.open().tickSchedules();
    expect(f.legacy).toHaveBeenCalledTimes(1);expect(f.calls).toHaveLength(1);
    expect(f.service.isManagedCurrent(f.calls[0])).toBe(true);
    await expect(f.service.runScheduleNow(id)).rejects.toThrow();
    f.results.set(f.calls[0].id,{status:"completed",changedAt:now});
    await f.service.tickSchedules();expect(f.calls).toHaveLength(1);
  });
  it("fails closed for project/WeChat, downgrades, stale edits including change-back, identity and route changes",async()=>{
    const f=fixture();
    expect(()=>f.service.addSchedule({...base,managed:true,notifyWechat:true})).toThrow();
    expect(()=>f.service.addSchedule({...base,managed:true,target:{sessionId:"x"}})).toThrow();
    const id=f.service.addSchedule({...base,managed:true}).config.schedules[0].id;
    f.service.primeManaged();const first=f.calls[0];
    expect(()=>f.service.updateSchedule(id,{managed:false})).toThrow();
    f.service.updateSchedule(id,{prompt:"second"});f.service.updateSchedule(id,{prompt:base.prompt});f.service.primeManaged();
    expect(f.service.isManagedCurrent(first)).toBe(false);const second=f.calls[1]; expect(f.service.isManagedCurrent(second)).toBe(true);
    f.service.updateConfig({name:"alias"});f.service.updateConfig({name:"Mlin"});expect(f.service.isManagedCurrent(second)).toBe(false);
    f.service.updateSchedule(id,{title:"next"});f.service.primeManaged();expect(f.service.isManagedCurrent(f.calls[2])).toBe(true);
    f.changeRoute();expect(f.service.isManagedCurrent(f.calls[2])).toBe(false);expect(f.legacy).not.toHaveBeenCalled();
  });
  it("does not enqueue or advance the in-memory cursor if the config checkpoint cannot be committed",()=>{
    const f=fixture();f.service.addSchedule({...base,managed:true});
    const rename=vi.spyOn(fs,"renameSync").mockImplementationOnce(()=>{throw Error("fixture write denied");});
    try { f.service.primeManaged(); } finally { rename.mockRestore(); }
    expect(f.calls).toHaveLength(0);expect(f.service.getConfig().schedules[0].managedCursor).toBeUndefined();
    f.service.primeManaged(); f.open().primeManaged(); expect(f.calls).toHaveLength(1);
  });
  it("recovers durable handoff intent when SQLite enqueue fails; no second occurrence for retries",()=>{
    const f=fixture();f.service.addSchedule({...base,managed:true});
    const original=f.bridge.enqueue;let attempted="";
    f.bridge.enqueue=action=>{attempted=action.id;throw Error("fixture offline");};
    f.service.primeManaged();expect(attempted).not.toBe("");
    f.bridge.enqueue=original;f.open().primeManaged();expect(f.calls.map(a=>a.id)).toEqual([attempted]);
  });
  it("coalesces sleep gaps, intervals start at terminal time, unknown outcomes do not retry, daily follows host local clock",()=>{
    const f=fixture();const s:MlinSchedule={...base,id:"i",createdAt:start,kind:"interval",intervalMinutes:5,managed:true,managedGeneration:"g",managedSince:start};
    expect(nextManagedDue(s,start+4*60_000,f.bridge)).toBeUndefined();
    expect(nextManagedDue(s,start+100*60_000,f.bridge)).toBe(start+5*60_000);
    s.managedCursor=start+5*60_000;const key=runKey(s,s.managedCursor);
    f.results.set(key,{status:"result_unknown",changedAt:start+100*60_000});expect(nextManagedDue(s,start+200*60_000,f.bridge,true)).toBeUndefined();
    f.results.set(key,{status:"completed",changedAt:start+100*60_000});
    expect(nextManagedDue(s,start+104*60_000,f.bridge)).toBeUndefined();expect(nextManagedDue(s,start+105*60_000,f.bridge)).toBe(start+105*60_000);
    const daily={...s,kind:"daily" as const,managedCursor:undefined,dailyTime:"09:00"};
    expect(nextManagedDue(daily,new Date(2026,6,12,10).getTime(),f.bridge)).toBe(new Date(2026,6,12,9).getTime());
  });
});
