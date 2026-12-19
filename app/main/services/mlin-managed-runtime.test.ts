import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { MlinManagedAction } from "../../shared/mlin-managed-runtime";
import { MlinManagedRuntime } from "./mlin-managed-runtime";

const snapshot: MlinManagedAction = {
  id: "occ-1", scheduleId: "schedule-1", title: "Demo", prompt: "A", targetLabel: "Local fixture", dueAt: 100, fingerprint: "v1",
};
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const options = { now: () => 100, isCurrent: () => true, execute: async () => "OK" };

describe("managed Mlin approval runtime", () => {
  it("同计划的已批准任务在前一项完成后唤醒，等待时不轮询", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let finish!: (result: string) => void;
    const execute = vi.fn(() => Promise.resolve("done"))
      .mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
    const runtime = new MlinManagedRuntime(":memory:", { ...options, execute });
    try {
      runtime.start();
      runtime.enqueue(snapshot);
      runtime.decide(snapshot.id, 1, "approve");
      await settle();
      runtime.enqueue({ ...snapshot, id: "next", dueAt: 99 });
      runtime.decide("next", 1, "approve");
      await settle();
      expect(execute).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      finish("OK");
      await settle();
      expect(execute).toHaveBeenCalledTimes(2);
      expect(runtime.getOccurrence("next")?.status).toBe("completed");
      expect(vi.getTimerCount()).toBe(0);
      runtime.enqueue({ ...snapshot, id: "pending", dueAt: 200 });
      await settle();
      expect(vi.getTimerCount()).toBe(1);
      runtime.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally { runtime.stop(); vi.useRealTimers(); }
  });

  it("only executes the immutable occurrence once, after exact revision approval", async () => {
    const calls: MlinManagedAction[] = [];
    const runtime = new MlinManagedRuntime(":memory:", {...options,execute: async action => { calls.push(action); return "done"; }});
    try {
      runtime.start();
      const input = {...snapshot}; runtime.enqueue(input); input.prompt = "changed after enqueue";
      runtime.enqueue({...snapshot,prompt:"other"}); runtime.enqueue({...snapshot,id:"unstable-redelivery-id"});
      await settle();
      expect(calls).toEqual([]); expect(runtime.list()).toHaveLength(1);
      const run = runtime.list()[0];
      expect(run).toMatchObject({status:"waiting_approval",prompt:"A"});
      expect(() => runtime.decide(run.id,run.revision + 1,"approve")).toThrow();
      runtime.decide(run.id,run.revision,"approve");
      expect(() => runtime.decide(run.id,run.revision,"approve")).toThrow();
      await settle(); runtime.enqueue(snapshot); await settle();
      expect(calls).toEqual([snapshot]);
      expect(runtime.list()[0]).toMatchObject({status:"completed",summary:"done"});
    } finally { runtime.stop(); }
  });

  it("persists a pause across restart; resume does not approve; rejection is terminal", async () => {
    const dir = mkdtempSync(join(tmpdir(),"mlin-managed-pause-")), file = join(dir,"state.db");
    let count = 0;
    const opts = {...options,execute:async () => { count++; return "done"; }};
    const first = new MlinManagedRuntime(file,opts), second = new MlinManagedRuntime(file,opts);
    try {
      first.start(); first.enqueue(snapshot); first.decide(snapshot.id,1,"approve");
      first.decide(snapshot.id,2,"pause"); first.stop();
      second.start(); await settle(); expect(second.list()[0].status).toBe("paused");
      second.decide(snapshot.id,3,"resume"); await settle();
      expect(second.list()[0].status).toBe("waiting_approval");
      second.decide(snapshot.id,4,"reject"); expect(() => second.decide(snapshot.id,5,"resume")).toThrow();
      second.enqueue(snapshot); await settle(); expect(count).toBe(0); expect(second.list()[0].status).toBe("rejected");
    } finally { first.stop(); second.stop(); rmSync(dir,{recursive:true,force:true}); }
  });

  it("fails closed when the schedule changes after approval or validation throws", async () => {
    let valid = true, calls = 0;
    const runtime = new MlinManagedRuntime(":memory:",{...options,isCurrent:() => {
      if (!valid) throw new Error("cannot verify"); return true;
    },execute:async () => {calls++;return "ok";}});
    try {
      runtime.start(); runtime.enqueue(snapshot); runtime.decide(snapshot.id,1,"approve"); valid = false;
      await settle();
      expect(runtime.list()[0].status).toBe("invalidated"); expect(calls).toBe(0);
      runtime.enqueue({...snapshot,id:"second",dueAt:99});
      expect(() => runtime.decide("second",1,"approve")).toThrow();
      expect(runtime.list().find(x=>x.id==="second")?.status).toBe("invalidated");
    } finally { runtime.stop(); }
  });

  it("does not authorize a future or paused occurrence; due time is not an approval", async () => {
    let now = 10, calls = 0;
    const runtime = new MlinManagedRuntime(":memory:",{...options,now:()=>now,execute:async () => {calls++;return "ok";}});
    try {
      runtime.start(); runtime.enqueue(snapshot);
      expect(runtime.list()[0].status).toBe("scheduled");
      expect(() => runtime.decide(snapshot.id,1,"approve")).toThrow();
      runtime.decide(snapshot.id,1,"pause"); runtime.decide(snapshot.id,2,"resume");
      expect(runtime.list()[0].status).toBe("scheduled");
      now=101; runtime.enqueue(snapshot); await settle();
      expect(runtime.list()[0].status).toBe("waiting_approval"); expect(calls).toBe(0);
    } finally { runtime.stop(); }
  });

  it("refuses to cancel in-flight work; ambiguous execution failure is never retried", async () => {
    let calls=0, rejectCall: ((reason: Error) => void) | undefined;
    const runtime = new MlinManagedRuntime(":memory:",{...options,execute:() => {
      calls++; return new Promise<string>((_resolve,reject) => {rejectCall=reject;});
    }});
    try {
      runtime.start(); runtime.enqueue(snapshot); runtime.decide(snapshot.id,1,"approve"); await settle();
      const running = runtime.list()[0]; expect(running.status).toBe("running");
      expect(() => runtime.decide(snapshot.id,running.revision,"pause")).toThrow();
      rejectCall!(new Error("lost response")); await settle(); runtime.enqueue(snapshot); await settle();
      expect(runtime.list()[0].status).toBe("result_unknown"); expect(calls).toBe(1);
    } finally { runtime.stop(); }
  });

  it("does not dispatch again after killing its own worker after a fake side effect", async () => {
    const dir = mkdtempSync(join(tmpdir(),"mlin-managed-crash-")), file = join(dir,"state.db");
    const service = join(dir,"runtime.cjs"), worker = join(dir,"fixture.cjs"), effects = join(dir,"effects.txt");
    const source = readFileSync(join(process.cwd(),"app/main/services/mlin-managed-runtime.ts"),"utf8");
    writeFileSync(service,ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText);
    writeFileSync(worker,[
      "const {MlinManagedRuntime}=require(process.argv[2]); const fs=require('node:fs');",
      "const runtime=new MlinManagedRuntime(process.argv[3],{now:()=>100,isCurrent:()=>true,execute:()=>{",
      "fs.appendFileSync(process.argv[4],'once');process.send('effect');return new Promise(()=>{});}});",
      "runtime.start();runtime.enqueue(JSON.parse(process.argv[5]));runtime.decide('occ-1',1,'approve');",
      "setInterval(()=>{},1000);",
    ].join("\n"));
    const proc = spawn(process.execPath,[worker,service,file,effects,JSON.stringify(snapshot)],{stdio:["ignore","ignore","ignore","ipc"],windowsHide:true});
    const exit = once(proc,"exit");
    const restart = new MlinManagedRuntime(file,{...options,execute:async () => {throw new Error("must not replay");}});
    try {
      const marker = await Promise.race([once(proc,"message"),exit.then(() => {throw new Error("worker exited before claim");})]);
      expect(marker[0]).toBe("effect"); expect(proc.kill("SIGKILL")).toBe(true); await exit;
      restart.start(); restart.enqueue(snapshot); await settle();
      const run = restart.list()[0]; expect(run.status).toBe("result_unknown"); expect(run.revision).toBe(4);
      expect(() => restart.decide(run.id,run.revision,"approve")).toThrow();
      expect(readFileSync(effects,"utf8")).toBe("once");
    } finally {
      if (proc.exitCode===null && proc.signalCode===null) {proc.kill("SIGKILL");await exit;}
      restart.stop(); rmSync(dir,{recursive:true,force:true});
    }
  });
});
