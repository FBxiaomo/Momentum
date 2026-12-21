import { expect, it } from "vitest";
import { AgentPool, writeTargets, runTaskGraph, taskDependencies } from "./parallel";

it("validates task references and rejects cycles", () => {
  expect(() => taskDependencies([{ dependsOn: ["missing"] }])).toThrow("Unknown");
  expect(() => taskDependencies([{ taskId: "a", dependsOn: ["b"] }, { taskId: "b", dependsOn: ["a"] }])).toThrow("Circular");
});

it("passes prior results and skips dependents of failed work while serializing writers", async () => {
  const tasks = [
    { taskId: "final", dependsOn: ["implement"], read: true },
    { taskId: "implement", dependsOn: ["design"], read: false },
    { taskId: "design", read: true },
    { taskId: "independent", read: false },
    { taskId: "another", read: false },
  ];
  let writers = 0;
  let highest = 0;
  const calls: string[] = [];
  const result = await runTaskGraph<typeof tasks[number], string>(
    tasks, taskDependencies(tasks), 4, task => task.read, value => value !== "failed",
    async (task, _index, _signal, input, blocked) => {
      if (blocked) { calls.push("skip:" + task.taskId); return "failed"; }
      calls.push(task.taskId);
      if (!task.read) { writers++; highest = Math.max(highest, writers); }
      await Promise.resolve();
      if (!task.read) writers--;
      if (task.taskId === "implement") { expect(input).toEqual(["design"]); return "failed"; }
      return task.taskId;
    }, new AbortController().signal,
  );
  expect(calls).toHaveLength(5);
  expect(calls.indexOf("design")).toBeLessThan(calls.indexOf("implement"));
  expect(calls.indexOf("implement")).toBeLessThan(calls.indexOf("skip:final"));
  expect(highest).toBe(1);
  expect(result.results).toEqual(["failed", "failed", "design", "independent", "another"]);
});

it("starts five of nine independent writers and fills a free slot without a batch barrier", async () => {
  const tasks = Array.from({ length: 9 }, (_, index) => "skin-" + index);
  const started: number[] = [];
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const result = runTaskGraph(tasks, taskDependencies(tasks.map(() => ({}))), 5, () => false, () => true,
    async (_, i) => { started.push(i); if (i !== 2) await gate; return i; },
    new AbortController().signal, { targets: name => writeTargets(".", [name]) });
  await Promise.resolve();
  expect(started).toEqual([0, 1, 2, 3, 4]);
  await new Promise(resolve => setImmediate(resolve));
  expect(started).toEqual([0, 1, 2, 3, 4, 5]);
  resume();
  expect((await result).results).toEqual([0,1,2,3,4,5,6,7,8]);
});

it("shares capacity across batches, skips conflicts, and removes cancelled waiters", async () => {
  const pool = new AgentPool(2);
  const controller = new AbortController();
  const reasons: string[] = [];
  const reserve = (name: string, signal = new AbortController().signal) =>
    pool.acquire(Symbol(), 8, writeTargets(".", [name]), signal, reason => reasons.push(reason));
  const release = await reserve("skin");
  const nested = reserve("other/../skin/style.css", controller.signal);
  const second = await reserve("skin-alt");
  const next = reserve("gallery");
  expect(reasons).toEqual(["conflict", "capacity"]);
  controller.abort();
  expect(await nested).toBeUndefined();
  second!();
  (await next)!();
  release!();
});

it("releases a dependency immediately while an unrelated sibling is still busy", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const work = runTaskGraph(["build","slow","review"], [[],[],[0]], 2, () => true, () => true,
    async (name, _, _signal, inputs) => {
      if (name === "slow") await gate;
      if (name === "review") { expect(inputs).toEqual(["build"]); release(); }
      return name;
    }, new AbortController().signal);
  expect((await work).results).toEqual(["build","slow","review"]);
});

it("stops a dependent before its prerequisite finishes", async () => {
  const child = new AbortController();
  const parent = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const work = runTaskGraph(["first","second"], [[],[0]], 2, () => true, () => true,
    async (name, _, signal) => {
      if (name === "first") await gate;
      else { expect(signal.aborted).toBe(true); release(); }
      return name;
    }, parent.signal, { signal: index => index ? child.signal : parent.signal });
  child.abort();
  await work;
});
