import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { groupRoster, type SquadCall, type SquadMember } from "../../../shared/squad-team";
import { SquadStore } from "./store";
import { chatInput } from "./protocol";
import { inputBytes } from "./models";
import { recentOperations } from "./group-history";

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

it("restores a started queue goal for an idle recipient after restart, without a peer's answer, tools or private updates", () => {
  const roster = groupRoster([...team.members, { name: "观察者", route: "a".repeat(64), model: "third", provider: "third" }]);
  const observer = roster.members[2]!;
  store.ledger.configure(version, roster);
  version = store.ledger.settings().version!;
  const id = begin("@all Create red.txt", roster.members);
  call(id, lead, "First review");
  const topicId = randomUUID(), update = randomUUID();
  const text = "@all Create blue.txt";
  store.ledger.interject({ kind: "interject", id: topicId, runId: id, delivery: "queue", text });
  call(id, lead, "Plan", { topicId });
  store.ledger.markTopicStarted(id, topicId, [lead.role, worker.role, observer.role]);
  store.ledger.markTopicStarted(id, topicId, [observer.role, worker.role, lead.role]);
  store.ledger.interject({ kind: "interject", id: update, runId: id, delivery: "steer", text: "@负责人 private update" });
  store.ledger.sent(id, [update]);
  call(id, worker, "Wrote blue", { topicId, actions: [{ tool: "write", state: "ok", label: "blue.txt" }] });
  call(id, lead, "Second review", { topicId, updateIds: [update] });
  store.ledger.finish(id);
  store.close();
  store = open();
  expect(store.room(0).items.find(item => item.id === topicId)?.interjection?.status).toBe("sent");
  const recent = roster.members.map(member => store.ledger.recentGroup(workspace, member));
  expect(recent.map(history => history.map(row => row.id))).toEqual(roster.members.map(() => [topicId, id]));
  expect(recent[0]?.[0]?.text).toContain("private update");
  expect(recent[1]?.[0]).toMatchObject({ answer: "Wrote blue", actions: [{ label: "blue.txt" }] });
  expect(recent[2]?.[0]).toMatchObject({ text, answer: "", actions: [], incomplete: 0 });
  expect(recent[2]?.[0]?.reply).toBeUndefined();
  const next = begin("@观察者 继续", [observer]);
  expect(store.ledger.context(observer, next, version).history.at(-1)).toMatchObject({ id: topicId, text, answer: "" });
  expect(store.ledger.recentGroup("b".repeat(64), observer)).toEqual([]);
  for (const replacement of [{ route: "c".repeat(64) }, { model: "other" }, { provider: "other" }]) {
    expect(store.ledger.recentGroup(workspace, { ...observer, ...replacement }).map(row => row.id)).toEqual([id]);
  }
  expect(store.ledger.recentGroup(workspace, { ...observer, role: "lead", name: "新昵称" })[0]?.id).toBe(topicId);
});

it("never expands a narrower queue audience, an unsent request, a steering note or a legacy entry without recipients", () => {
  const id = begin("@all First task", [lead, worker]);
  call(id, worker, "First answer");
  const note = (text: string, delivery: "queue" | "steer" = "queue") => {
    const key = randomUUID();
    store.ledger.interject({ kind: "interject", id: key, runId: id, delivery, text });
    return key;
  };
  const legacy = note("@all Old request");
  store.ledger.sent(id, [legacy]);
  call(id, lead, "Older answer", { topicId: legacy });
  const direct = note("@负责人 private task");
  call(id, lead, "Private", { topicId: direct });
  store.ledger.markTopicStarted(id, direct, [lead.role]);
  expect(() => store.ledger.markTopicStarted(id, direct, [lead.role, worker.role])).toThrow("SQUAD_CONFLICT");
  const nested = note("@all Only the current participants");
  call(id, lead, "Nested", { topicId: nested });
  store.ledger.markTopicStarted(id, nested, [lead.role]);
  const steer = note("@负责人 private update", "steer");
  expect(() => store.ledger.markTopicStarted(id, steer, [lead.role])).toThrow("SQUAD_CONFLICT");
  const pending = note("@all Never sent");
  expect(() => store.ledger.markTopicStarted(id, pending, ["partner"])).toThrow("SQUAD_MEMBER");
  const reserved = call(id, lead, undefined, { topicId: pending });
  store.ledger.interruptCall(id, reserved.id, usage);
  store.ledger.finish(id, "stopped");
  expect(store.room(0).items.find(item => item.id === pending)?.interjection?.status).toBe("cancelled");
  expect(store.ledger.recentGroup(workspace, worker).map(row => row.id)).toEqual([id]);
  expect(store.ledger.recentGroup(workspace, lead).map(row => row.id)).toEqual([nested, direct, legacy, id]);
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

it("remembers an unverified delivery despite a confident verbal review without blaming a member", () => {
  const id = begin("@所有人 修改页面", [lead, worker]);
  call(id, worker, "看过文件", { phase: "execute", actions: [{ tool: "read", state: "ok", label: "page.html" }] });
  call(id, lead, "已经完成", { phase: "review" });
  store.ledger.finish(id, "uncertain");
  const next = begin("继续");
  expect(store.ledger.context(lead, next, version).history[0]).toMatchObject({
    answer: "已经完成", incomplete: 1, problem: "uncertain",
  });
  expect(store.ledger.recentGroup(workspace, worker)[0]).toMatchObject({
    incomplete: 1, problem: "uncertain", failed: undefined, actions: [{ label: "page.html" }],
  });
});

it("retains different writes and a failed check when newer reads fill the progress window", () => {
  const changes = [
    { tool: "write", state: "ok", path: "first.ts" },
    { tool: "edit", state: "ok", path: "second.ts" },
    { tool: "bash", state: "failed" },
  ];
  const actions = [...changes, ...Array.from({ length: 12 }, (_, i) => ({ tool: "read", state: "ok", path: String(i) }))];
  expect(recentOperations(actions, 3)).toEqual(changes);
  expect(recentOperations(actions, 1)).toEqual([changes[1]]);
  expect(recentOperations(actions, 0)).toEqual([]);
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
