import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { MlinRuntime } from "./mlin-runtime";

function newFixture() {
  const dir = mkdtempSync(join(tmpdir(), "momentum-mlin-acceptance-"));
  return { dir, file: join(dir, "fixture.sqlite"), clean: () => rmSync(dir, { recursive: true, force: true }) };
}
function actions(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare("SELECT step, recorded_at FROM mlin_local_actions ORDER BY step").all().map(row => [row.step,row.recorded_at]); }
  finally { db.close(); }
}
describe("Mlin durable runtime acceptance", () => {
  it("只在启动后为最近到期的任务保留一个定时器，停止和空队列均无唤醒", () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const runtime = new MlinRuntime(":memory:", { stepDelayMs: 10 });
    try {
      runtime.enqueue("later", 100);
      expect(vi.getTimerCount()).toBe(0);
      runtime.start();
      runtime.enqueue("first", 20);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(30);
      expect(runtime.list().find(run => run.id === "first")?.status).toBe("completed");
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(80);
      expect(runtime.list().every(run => run.status === "completed")).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      runtime.enqueue("pending", 100);
      runtime.stop();
      runtime.enqueue("stopped", 20);
      expect(vi.getTimerCount()).toBe(0);
    } finally { runtime.stop(); vi.useRealTimers(); }
  });

  it("does not run early, alter an existing due time, or repeat completed work when redelivered", () => {
    const f = newFixture();
    let now = 1000;
    const one = new MlinRuntime(f.file, { now: () => now, stepDelayMs: 50 });
    const two = new MlinRuntime(f.file, { now: () => now, stepDelayMs: 50 });
    try {
      const run = one.enqueue("fixture-local-report", 100);
      expect(run).toMatchObject({ id: "fixture-local-report", status: "scheduled", step: 0, dueAt: 1100 });
      expect(two.enqueue(run.id, 0)).toEqual(run);
      now = 1099; two.tick(); expect(actions(f.file)).toEqual([]);
      now = 1100; one.tick(); two.tick(); expect(two.list()[0]).toMatchObject({ status: "running", step: 1 });
      now = 1149; one.tick(); expect(actions(f.file)).toEqual([[1,1100]]);
      now = 1150; two.tick(); one.tick(); expect(two.enqueue(run.id, 0)).toMatchObject({ status: "completed", step: 2 });
      one.tick(); expect(one.list()).toHaveLength(1); expect(actions(f.file)).toEqual([[1,1100],[2,1150]]);
    } finally { one.stop(); two.stop(); f.clean(); }
  });

  it("recovers a committed checkpoint after abrupt termination of its own child process", async () => {
    const f = newFixture();
    const moduleFile = join(f.dir, "fixture-runtime.cjs");
    const worker = join(f.dir, "worker.cjs");
    const source = readFileSync(join(process.cwd(), "app/main/services/mlin-runtime.ts"), "utf8");
    // Use the checked-out runtime, compiled in the temp fixture, not a stale distribution.
    writeFileSync(moduleFile, ts.transpileModule(source, { compilerOptions: { module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022 } }).outputText);
    writeFileSync(worker, [
      'const { MlinRuntime } = require("./fixture-runtime.cjs");',
      'const runtime = new MlinRuntime(process.argv[2], { now: () => 2000, stepDelayMs: 10 });',
      'runtime.enqueue("crash-probe", 0); runtime.tick();',
      'process.send(runtime.list()[0]);',
      'setInterval(() => {}, 60000);',
    ].join("\n"));
    const child = spawn(process.execPath, [worker, f.file], { stdio:["ignore","ignore","pipe","ipc"], windowsHide:true });
    const exited = once(child, "exit");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stderr = "";
    child.stderr?.on("data", chunk => { stderr += String(chunk); });
    try {
      const row = await Promise.race([
        once(child, "message").then(([msg]) => msg),
        exited.then(() => { throw new Error("Fixture exited before commit: " + stderr); }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Fixture timed out: " + stderr)), 8000); }),
      ]);
      expect(row).toMatchObject({ id:"crash-probe", status:"running", step:1 });
      expect(actions(f.file)).toEqual([[1,2000]]);
      expect(child.kill("SIGKILL")).toBe(true);
      await exited;
      const restarted = new MlinRuntime(f.file, { now:() => 2010 });
      try {
        expect(restarted.list()[0]).toMatchObject({ status:"running", step:1 });
        restarted.start(); restarted.tick();
        expect(restarted.list()[0]).toMatchObject({ status:"completed", step:2 });
        expect(actions(f.file)).toEqual([[1,2000],[2,2010]]);
      } finally { restarted.stop(); }
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null && child.pid) { child.kill("SIGKILL"); await exited; }
      f.clean();
    }
  });
});
