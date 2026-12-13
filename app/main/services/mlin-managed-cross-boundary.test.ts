import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { MlinManagedRuntime } from "./mlin-managed-runtime";
import { managedAction, nextManagedDue, type MlinManagedBridge } from "./mlin-schedule-bridge";
import type { MlinSchedule } from "../../shared/mlin";

it("does not replay a managed action after killing its only process between dispatch and recording the result", async () => {
  const root = mkdtempSync(join(tmpdir(), "mlin-managed-crash-"));
  const file = join(root, "fixture.sqlite"), worker = join(root, "worker.cjs"), ledger = join(root, "external.txt");
  const schedule: MlinSchedule = { id: "fixture-schedule", kind: "interval", intervalMinutes:5, createdAt:0, title:"Local fixture",prompt:"Fixture only",enabled:true,notifyWechat:false,managed:true,managedGeneration:"gen1",managedSince:0 };
  const route = () => ({label:"Fixture only",revision:"p1"});
  const bridgeBefore: MlinManagedBridge = {route, enqueue:()=>{},getOccurrence:()=>undefined};
  const due = nextManagedDue(schedule, 300000, bridgeBefore)!;
  const subject = managedAction(schedule, due, bridgeBefore)!;
  schedule.managedCursor = due;
  buildSync({ entryPoints: [join(process.cwd(), "app/main/services/mlin-managed-runtime.ts")], outfile: join(root, "runtime.cjs"), bundle: true, platform: "node", format: "cjs" });
  writeFileSync(worker, [
    'const fs = require("node:fs"); const { MlinManagedRuntime } = require("./runtime.cjs");',
    'const a = JSON.parse(process.argv[4]); const runtime = new MlinManagedRuntime(process.argv[2], { now:()=>300000,isCurrent:()=>true, execute:async () => {',
    'fs.appendFileSync(process.argv[3],"fixture dispatch\\n");process.send({status:runtime.list().find(x=>x.id===a.id)?.status});return new Promise(()=>{}); }});',
    'runtime.start();runtime.enqueue(a);',
    'const poll = setInterval(()=>{const r=runtime.list().find(x=>x.id===a.id);if(r?.status==="waiting_approval"){clearInterval(poll);runtime.decide(r.id,r.revision,"approve");}},25);',
    'setInterval(()=>{},30000);'
  ].join("\n"));
  const child = spawn(process.execPath, [worker, file, ledger, JSON.stringify(subject)], { windowsHide: true, stdio: ["ignore", "ignore", "pipe", "ipc"] });
  const exit = once(child, "exit"); let timer: ReturnType<typeof setTimeout> | undefined, errors = "";
  child.stderr?.on("data", data => { errors += String(data); });
  try {
    const reached = await Promise.race([
      once(child, "message").then(([data]) => data),
      exit.then(() => { throw new Error("Fixture exited early: " + errors); }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("No dispatch: " + errors)), 10000); }),
    ]);
    expect(reached).toMatchObject({status:"running"});
    expect(readFileSync(ledger, "utf8")).toBe("fixture dispatch\n");
    expect(child.kill("SIGKILL")).toBe(true); await exit;
    const execute = vi.fn(async () => "must not run");
    const restored = new MlinManagedRuntime(file, { now: () => 600000, isCurrent: () => true, execute });
    try {
      restored.start();
      await vi.waitFor(() => expect(restored.list().find(x=>x.id === subject.id)?.status).toBe("result_unknown"));
      const bridgeAfter: MlinManagedBridge = {route, enqueue: a => restored.enqueue(a),getOccurrence: id => restored.getOccurrence(id)};
      expect(nextManagedDue(schedule, 86400000, bridgeAfter)).toBeUndefined();
      expect(nextManagedDue(schedule, 86400000, bridgeAfter,true)).toBeUndefined();
      restored.enqueue(subject);
      const unknown = restored.list().find(x => x.id === subject.id)!;
      try { restored.decide(subject.id, unknown.revision, "approve"); } catch { /* rejecting unknown is expected */ }
      expect(restored.list().find(x=>x.id === subject.id)?.status).toBe("result_unknown");
      expect(execute).not.toHaveBeenCalled();
    } finally { restored.stop(); }
  } finally {
    clearTimeout(timer);
    if (child.pid && child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exit; }
    rmSync(root, { recursive: true, force: true });
  }
}, 16000);

it("requires a fresh decision after pausing and revalidates the exact snapshot after approval, before the executor runs", async () => {
  const dispatch = vi.fn(async () => "fixture result");
  const schedule: MlinSchedule={id:"review-race",kind:"once",runAt:10,title:"Review",prompt:"Only fixture A",createdAt:0,managed:true,managedGeneration:"1",enabled:true,notifyWechat:false};
  let routeRevision="route-1";
  const bridge: MlinManagedBridge={route:()=>({label:"fixture",revision:routeRevision}),enqueue:()=>{},getOccurrence:()=>undefined};
  const action=managedAction(schedule,10,bridge)!;
  const rt = new MlinManagedRuntime(":memory:", {
    now:()=>20, execute:dispatch,
    isCurrent: a => a.fingerprint === managedAction(schedule, a.dueAt, bridge)?.fingerprint,
  });
  try {
    rt.start(); rt.enqueue(action);
    const read = () => rt.list().find(r=>r.id===action.id)!;
    const first = read();
    expect(first.status).toBe("waiting_approval"); expect(dispatch).not.toHaveBeenCalled();
    rt.decide(first.id, first.revision, "pause"); const paused = read();
    expect(paused.status).toBe("paused");
    expect(()=>rt.decide(first.id,first.revision,"approve")).toThrow();
    rt.decide(first.id,paused.revision,"resume");
    expect(read().status).toBe("waiting_approval");
    rt.decide(first.id,read().revision,"approve");
    schedule.prompt="New text"; routeRevision="route-2";
    await vi.waitFor(()=>expect(read().status).toBe("invalidated"));
    expect(dispatch).not.toHaveBeenCalled();
  } finally { rt.stop(); }
});
