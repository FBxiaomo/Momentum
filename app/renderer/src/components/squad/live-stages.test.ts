import { expect, it } from "vitest";
import { groupRoster, type SquadCall, type SquadRun } from "@shared/squad-team";
import { stagesFor } from "./LiveStages";
import { assignmentCount, assignmentLabel, liveText, requestCount, type Assignment } from "./live-model";

it("counts model requests including tool follow-ups without inventing old or unfinished usage", () => {
  const call: SquadCall = { id: "call", role: "lead", step: "chat", inputs: [], startedAt: 0, endedAt: 30,
    usage: { requests: 3, input: 20, output: 6, cached: 0, usd: null, estimated: false } };
  expect(requestCount([call, { ...call, id: "second", usage: { ...call.usage!, requests: 2 } }])).toBe(5);
  expect(requestCount([call, { ...call, id: "old", usage: { ...call.usage!, requests: undefined } }])).toBeUndefined();
  expect(requestCount([{ ...call, endedAt: undefined }])).toBeUndefined();
});

it("credits a repair once and keeps the original assignment linked to the actual worker", () => {
  const tasks: Assignment[] = [
    { id: "first", status: "blocked", resolvedBy: "second", name: "A", task: "fix", after: [] },
    { id: "second", status: "done", retryOf: "first", name: "B", task: "fix", after: [] },
  ];
  expect(assignmentCount(tasks)).toBe(liveText("count", { done: 1, total: 1 }));
  expect(assignmentLabel(tasks[0]!, tasks)).toContain("B");
});

it("combines concurrent work, identifies repairs and never merges phases across queued topics", () => {
  const team = groupRoster(["A", "B"].map((name, i) => ({ name, provider: "demo", model: name, route: String(i).repeat(64) })));
  function call(id: string, role: SquadCall["role"], phase: SquadCall["phase"], topicId?: string): SquadCall {
    return { id, role, phase, step: "chat", inputs: [], startedAt: 1, topicId };
  }
  const run: SquadRun = {
    id: "run", taskId: null, revision: 1, team, roles: ["lead", "maker"], status: "done", startedAt: 1, files: [],
    calls: [call("a", "lead", "inspect"), call("b", "maker", "inspect"), call("c", "lead", "review"),
      call("d", "maker", "execute"), call("e", "maker", "execute", "new")],
  };
  expect(stagesFor(run).map(stage => [stage.phase, stage.repair, stage.entries.map(e => e.name)])).toEqual([
    ["inspect", false, ["A", "B"]], ["review", false, ["A"]], ["execute", true, ["B"]], ["execute", false, ["B"]],
  ]);
});
