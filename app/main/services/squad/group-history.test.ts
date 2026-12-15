import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { groupRoster, type SquadCall, type SquadMember } from "../../../shared/squad-team";
import { SquadStore } from "./store";
import { chatInput } from "./protocol";
import { inputBytes } from "./models";

const workspace = "e".repeat(64);
const file = { workspace, path: "场景/index.html", bytes: 2087, previewable: true };
const team = groupRoster(["负责人", "执行者"].map((name, index) => ({
  name, route: String(index).repeat(64), model: "model" + index, provider: "provider" + index,
})));
const [lead, worker] = team.members;
const usage = { input: 12, output: 4, cached: 0, usd: null, estimated: false };
let store: SquadStore, dir: string, version: string;
const open = () => new SquadStore(path.join(dir, "test.sqlite"), async () => null, () => {});
beforeEach(() => {
  const base = path.resolve("temp/tests");
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(path.join(base, "squad-history-"));
  store = open();
  store.ledger.configure(null, team);
  version = store.ledger.settings().version!;
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
function begin(text: string, members = [lead], key = workspace) {
  const id = randomUUID();
  store.ledger.start({ id, taskId: null, revision: 1, version, text, roles: members.map(item => item.role),
    execution: { workspace: key, mode: "standard" } });
  return id;
}
function call(runId: string, member: SquadMember, text?: string, extra: Partial<SquadCall> = {}) {
  const entry: SquadCall = { id: randomUUID(), startedAt: Date.now(), step: "chat", role: member.role, inputs: [], usage, ...extra };
  store.ledger.reserve(runId, entry);
  if (text) {
    store.ledger.settle(runId, entry, usage);
    store.ledger.record(runId, entry.id, { step: "chat", text, contact: extra.contact });
  }
  return entry;
}

it("restores a failed request and work already done by the same route after replacing a teammate", () => {
  const request = "把可运行的文件链接发给我";
  const id = begin(request);
  const actions = [{ tool: "write", label: "场景/index.html", state: "ok" as const }];
  const active = call(id, lead, undefined, { actions });
  store.ledger.failCall(id, active.id, "timeout", "timeout");
  store.ledger.finish(id, "timeout");
  const next = groupRoster([lead, { ...worker, route: "a".repeat(64), model: "replacement" }]);
  store.ledger.configure(version, next);
  version = store.ledger.settings().version!;
  const current = begin("@所有人 发给我", next.members);
  expect(store.ledger.context(next.members[0], current, version).history).toMatchObject([
    { id, text: request, incomplete: 1, answer: "", problem: "timeout", operations: actions },
  ]);
  expect(store.ledger.context(next.members[1], current, version).history).toEqual([]);
  expect(store.ledger.recentGroup(workspace)).toMatchObject([{ text: request, failed: lead, actions }]);
  expect(store.ledger.recentGroup("f".repeat(64))).toEqual([]);
});

it("shares explicit public questions only and follows a private route even if it changes role and nickname", () => {
  const privateId = begin("@执行者 private question", [worker]);
  call(privateId, worker, "private answer");
  store.ledger.finish(privateId);
  const broadcast = begin("@所有人 public topic", [lead, worker]);
  const note = randomUUID();
  store.ledger.interject({ kind: "interject", id: note, runId: broadcast, text: "@执行者 private update", delivery: "steer" });
  store.ledger.sent(broadcast, [note]);
  call(broadcast, worker, "old reply", { updateIds: [note] });
  call(broadcast, lead, "lead reply");
  store.ledger.finish(broadcast);
  const next = groupRoster([{ ...worker, name: "newLead" }, { ...lead, route: "b".repeat(64), name: "执行者" }]);
  store.ledger.configure(version, next);
  version = store.ledger.settings().version!;
  const id = begin("@all follow up", next.members);
  const known = store.ledger.context(next.members[0], id, version).history;
  expect(known.map(item => item.answer)).toEqual(["private answer", "old reply"]);
  expect(known[1]?.text).toContain("private update");
  const other = store.ledger.context(next.members[1], id, version).history;
  expect(other).toHaveLength(1);
  expect(other[0]).toMatchObject({ text: "@所有人 public topic", answer: "" });
  expect(JSON.stringify(other)).not.toMatch(/private|old reply|lead reply/);
});

it("places a failed member at the right point in the transcript without losing the successful reply", () => {
  const id = begin("@所有人 讨论", [lead, worker]);
  const contact = { to: worker.name, ask: "Which file?" };
  call(id, lead, "Please check", { contact });
  const entry = call(id, worker, undefined, { phase: "answer" });
  store.ledger.settle(id, entry, usage);
  store.ledger.failCall(id, entry.id, "request", "rate_limit");
  store.ledger.failCall(id, entry.id, "request", "rate_limit");
  call(id, lead, "Other work completed");
  store.ledger.finish(id);
  store.close();
  store = open();
  const rows = store.room(0).items;
  expect(rows).toHaveLength(4);
  expect(rows[0]?.turn).toMatchObject({ status: "done", failures: [{ name: worker.name, reason: "rate_limit" }] });
  expect(rows[1]?.speaker?.contact).toEqual(contact);
  expect(rows[2]).toMatchObject({ id: entry.id, local: true, text: "", failure: {
    runId: id, phase: "answer", workspace, mode: "standard", original: "@所有人 讨论", provider: worker.provider,
    model: worker.model, name: worker.name, route: worker.route, reason: "rate_limit",
  } });
  expect(rows[2]?.speaker).toBeUndefined();
  expect(rows[3]?.text).toBe("Other work completed");
  expect(store.questions("", 0).items.map(q => q.text)).toEqual(["@所有人 讨论"]);
});

it("keeps queued retry prompts independent, sends no raw provider errors and excludes unacknowledged updates", () => {
  const id = begin("First task");
  call(id, lead, "First answer");
  const topicId = randomUUID(), pending = randomUUID();
  store.ledger.interject({ kind: "interject", id: topicId, runId: id, text: "Second task", delivery: "queue" });
  store.ledger.interject({ kind: "interject", id: pending, runId: id, text: "Not sent", delivery: "steer" });
  const item = call(id, lead, undefined, { topicId, updateIds: [pending] });
  store.ledger.failCall(id, item.id, "request", "https://invalid/?secret=hidden");
  store.ledger.finish(id, "request");
  const failure = store.room(0).items.at(-1)?.failure;
  expect(failure?.original).toBe("Second task");
  expect(failure?.reason).toBeUndefined();
  const history = store.ledger.recentGroup(workspace, lead);
  expect(history.map(row => row.text)).toEqual(["Second task", "First task"]);
  expect(history[0]).toMatchObject({ incomplete: 1, problem: "request", failed: lead });
  expect(history[1]).toMatchObject({ incomplete: 0, answer: "First answer" });
  expect(history[1]?.problem).toBeUndefined();
  expect(JSON.stringify(history)).not.toMatch(/hidden|Not sent/);
});

it("keeps local deliveries and applied controls separate from model replies, with workspace-bound cards after restart", () => {
  const id = begin("Give me the link");
  const note = randomUUID();
  store.ledger.interject({ kind: "interject", id: note, runId: id, delivery: "steer", text: "别聊了" });
  store.ledger.applied(id, [note]);
  store.ledger.sent(id, [note]);
  expect(() => store.ledger.localReply(id, "Must roll back", [{ ...file, workspace: "a".repeat(64) }])).toThrow("SQUAD_WORKSPACE");
  store.ledger.localReply(id, "Entry found", [file]);
  store.ledger.finish(id);
  store.close();
  store = open();
  const rows = store.room(0).items;
  expect(rows).toHaveLength(3);
  expect(rows[1]?.interjection?.status).toBe("applied");
  expect(rows[2]).toMatchObject({ local: true, text: "Entry found", files: [file] });
  expect(rows[2]?.speaker).toBeUndefined();
  expect(store.ledger.files(rows[2]!.id)).toEqual([file]);
  expect(store.ledger.files(randomUUID())).toEqual([]);
  expect(store.questions("", 0).items.map(q => q.text)).toEqual(["别聊了", "Give me the link"]);
  expect(rows[0]?.turn?.spent.tokens).toBe(0);
  expect(store.ledger.recentGroup(workspace)[0]?.files).toEqual([file]);
  expect(store.ledger.recentGroup(workspace, lead)).toEqual([]);
});

it("preserves updates acknowledged by one recipient when another member times out before receipt", () => {
  const id = begin("@所有人 提出方案", [lead, worker]);
  const update = randomUUID();
  store.ledger.interject({ kind: "interject", id: update, runId: id, text: "改成日落", delivery: "steer" });
  call(id, lead, "已经收到", { updateIds: [update] });
  const failed = call(id, worker, undefined, { updateIds: [update] });
  store.ledger.failCall(id, failed.id, "timeout");
  store.ledger.finish(id, "timeout");
  expect(store.ledger.recentGroup(workspace, lead)[0]).toMatchObject({ text: "@所有人 提出方案\n改成日落", incomplete: 0 });
  expect(store.ledger.recentGroup(workspace, worker)[0]).toMatchObject({ text: "@所有人 提出方案", incomplete: 1 });
  expect(store.room(0).items[1]?.interjection?.status).toBe("cancelled");
});

it("keeps the failed goal and its write checkpoint when long peer messages would otherwise evict all history", () => {
  const id = begin("将海浪改为日落，保留房间");
  const actions = [{ tool: "write", label: "场景/index.html", state: "ok" as const },
    ...Array.from({ length: 16 }, (_, i) => ({ tool: "read", label: "诊断".repeat(45) + i, state: "ok" as const }))];
  const failed = call(id, lead, undefined, { actions });
  store.ledger.failCall(id, failed.id, "timeout");
  store.ledger.finish(id, "timeout");
  const current = begin("继续");
  const context = store.ledger.context(lead, current, version);
  expect(context.history[0]?.operations?.[0]).toEqual(actions[0]);
  const { input, inputs } = chatInput(lead, "继续", { ...context,
    replies: [{ name: worker.name, text: "开头" + "海浪🌊".repeat(9000) + "结尾" }] },
  { contextWindow: 6400, maxTokens: 4096 });
  expect(inputBytes(input)).toBeLessThanOrEqual(4800);
  expect(input.body).toContain("将海浪改为日落，保留房间");
  expect(input.body).toContain("场景/index.html");
  expect(input.body).toContain("开头");
  expect(input.body).toContain("结尾");
  expect(input.body).not.toContain(id);
  expect(inputs).toContain(id);
});

it("keeps a concise follow-up grounded when the last completed answer is larger than the next model window", () => {
  const answer = "第一次判断" + "日落🌇".repeat(20000) + "结论在这里";
  const previous = { id: randomUUID(), text: "检查海浪", answer, reply: randomUUID() };
  const { input, inputs } = chatInput(lead, "继续", { history: [previous], replies: [] },
    { contextWindow: 6400, maxTokens: 4096 });
  expect(inputBytes(input)).toBeLessThanOrEqual(4800);
  expect(inputs).toEqual([previous.id, previous.reply]);
  expect(input.body).toContain("第一次判断");
  expect(input.body).toContain("结论在这里");
  expect(input.body).toContain("检查海浪");
  expect(input.body).not.toMatch(/�|\\ud[89ab][\da-f]{2}/iu);
  expect(input.body).not.toContain(previous.reply);
  expect(previous.answer).toBe(answer);
});

it("groups live calls under their chat run and invalidates unfinished tasks after restart", () => {
  const id = begin("@所有人 修改房间", [lead, worker]);
  call(id, lead, "ready");
  const tasks = [{ id: "t1", task: "set dimensions", name: lead.name, status: "done" as const, after: [] },
    { id: "t2", task: "verify", name: worker.name, status: "running" as const, after: [lead.name] }];
  store.ledger.saveTasks(id, tasks);
  expect(store.room(0).items.map(item => item.groupRunId)).toEqual([id, id]);
  expect(store.ledger.history(id, 0).runs[0]).toMatchObject({ tasks, calls: [{ text: "ready" }] });
  expect(store.ledger.history(id, 1).runs).toEqual([]);
  store.ledger.finish(id, "stopped");
  store.close();
  store = open();
  expect(store.room(0).items[0]?.turn?.tasks?.map(item => item.status)).toEqual(["done","cancelled"]);
  expect(store.ledger.history(id, 0).runs[0]?.tasks?.[1]?.status).toBe("cancelled");
});
