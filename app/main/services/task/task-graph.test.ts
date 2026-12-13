import { expect, it } from "vitest";
import { runTaskGraph, taskDependencies } from "./parallel";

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
  expect(calls).toEqual(["design", "implement", "skip:final", "independent", "another"]);
  expect(highest).toBe(1);
  expect(result.results).toEqual(["failed", "failed", "design", "independent", "another"]);
});
