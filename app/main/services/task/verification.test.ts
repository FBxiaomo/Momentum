import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { claimTask, interruptedTasks, loadCheckpoint } from "./checkpoint";
import { reviewTools, runVerifiedTask } from "./verification";
import type { SubagentOptions } from "./executor";
import type { SingleResult } from "./types";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-checkpoints-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const item = { task: "fix", taskId: "T1", verify: true };
const options: SubagentOptions = { ...item, cwd: ".", agentDir: ".", store: {} as SubagentOptions["store"],
  sessionDir: ".", index: 0, delegationId: "fixture", childSessionFiles: [], childSessionIds: [] };
const result = (output: string, inspected = true): SingleResult => ({
  id: "r", task: "fix", index: 0, tokens: 3, requests: 1, agent: "coder", durationMs: 1,
  exitCode: 0, stderr: "", truncated: false, output, inspected,
});
const pass = '{"pass":true,"evidence":"checked index.ts"}';
const fail = '{"pass":false,"evidence":"index.ts is broken"}';
it("does not publish completion before an independent review, one repair and recheck", async () => {
  const journal = claimTask(dir, item);
  const states: string[] = [];
  const phases: string[] = [];
  const responses = ["first", fail, "fixed", pass];
  const task = await runVerifiedTask({ ...options, onProgress: p => states.push(p.status) },
    journal, async o => {
      if (o.readOnly) expect(o.agent).toBe("default-evaluator");
      o.onProgress?.({ status: "completed" } as never);
      return result(responses.shift()!);
    }, p => phases.push(p));
  expect(task.output).toContain("checked index.ts");
  expect(task.tokens).toBe(12);
  expect(states).toEqual(["completed"]);
  expect(phases).toEqual(["build","review","repair","recheck"]);
  journal.release(true);
  expect(interruptedTasks(dir)).toEqual([]);
});
it.each([[pass,false],["done",true],[fail,true]] as const)("rejects unsupported verdicts or a second failure (%s)", async (text, inspected) => {
  const journal = claimTask(dir, item);
  const runner = vi.fn(async (o: SubagentOptions) => result(o.readOnly ? text : "built", inspected));
  const task = await runVerifiedTask(options,journal,runner,vi.fn());
  expect(task.exitCode).toBe(1);
  expect(runner.mock.calls.length).toBeLessThanOrEqual(4);
  journal.release(true);
});
it("resumes review after interruption without replaying the build or claiming a live job", async () => {
  const journal = claimTask(dir,item);
  journal.state.phase = "review";
  journal.state.result = result("already built");
  journal.save();
  const id = journal.state.id;
  expect(() => loadCheckpoint(dir, id)).toThrow();
  expect(() => loadCheckpoint(dir, "../other")).toThrow();
  journal.release(false);
  expect(interruptedTasks(dir)[0]?.id).toBe(id);
  const next = claimTask(dir,{...item,resumeId:id});
  const runner = vi.fn(async (o:SubagentOptions) => { expect(o.readOnly).toBe(true); return result(pass); });
  const task = await runVerifiedTask(options,next,runner,vi.fn());
  expect(task.output).toContain("already built");
  expect(runner).toHaveBeenCalledTimes(1);
  next.release(true);
});

it("blocks writes and shell calls even for a full-access parent", async () => {
  const parent = vi.fn(async () => ({ behavior: "allow" as const }));
  const guard = reviewTools(parent);
  for (const name of ["write", "edit", "powershell", "bash", "mcp__tool", "task"]) {
    expect((await guard(name, {}, {})).behavior).toBe("deny");
  }
  expect(parent).not.toHaveBeenCalled();
  expect((await guard("read", {}, {})).behavior).toBe("allow");
  expect((await reviewTools(undefined)("read", {}, {})).behavior).toBe("deny");
});
