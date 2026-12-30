import { expect, it } from "vitest";
import type { GroupAction, SquadCall } from "./squad-team";
import { groupFileChecks, recordedChange } from "./squad-evidence";

function call(role: SquadCall["role"], phase: SquadCall["phase"], ...actions: GroupAction[]): SquadCall {
  return { id: role + phase, step: "chat", role, phase, actions, startedAt: 1, inputs: [] };
}
const write: GroupAction = { tool: "edit", label: "file", path: "file", state: "ok" };
const read: GroupAction = { ...write, tool: "read" };

it("only counts an independent read of the latest version, and a revision reopens the check", () => {
  const version = call("maker", "execute", write, { ...write, path: "other" });
  const review = call("lead", "challenge", read);
  expect(groupFileChecks([version, review], false)).toEqual({ total: 2, read: 1, pending: ["other"] });
  expect(groupFileChecks([version, review, call("maker", "execute", write)], false).read).toBe(0);
  expect(groupFileChecks([version, call("maker", "review", read)], false).read).toBe(0);
  expect(groupFileChecks([version, { ...review, problem: "request" }], false).read).toBe(0);
  expect(groupFileChecks([version, call("lead", "challenge", { ...read, state: "failed" })], false).read).toBe(0);
});

it("counts a same-model read only in the explicitly independent second pass", () => {
  const draft = call("lead", undefined, write, read);
  expect(groupFileChecks([draft], true).pending).toEqual(["file"]);
  expect(groupFileChecks([draft, call("lead", "challenge", read)], true).pending).toEqual([]);
});

it("excludes no-op edits, pending and rejected operations while counting an empty new file", () => {
  const diff = { created: false, added: 0, removed: 0, truncated: false };
  expect(recordedChange({ ...write, change: diff })).toBe(false);
  expect(recordedChange({ ...write, state: "failed" })).toBe(false);
  expect(recordedChange({ ...write, state: "running" })).toBe(false);
  expect(recordedChange({ ...write, change: { ...diff, created: true } })).toBe(true);
});
