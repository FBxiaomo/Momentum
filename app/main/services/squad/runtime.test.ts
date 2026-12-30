import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { createAssistantMessageEventStream, type Api, type Model } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SquadRole, SquadTeam } from "../../../shared/squad-team";
import type { SquadOptions } from "../../../shared/squad-routing";
import { SquadRuntime } from "./runtime";
import { SquadStore } from "./store";
import type { SquadBackend } from "./models";

const fileRoot = path.resolve("temp/tests");
const prices = { input: 1, output: 2, cacheRead: 1, cacheWrite: 1 };
let root: string, store: SquadStore, runtime: SquadRuntime, models: Model<Api>[], backend: SquadBackend;
let team: SquadTeam, version: string, taskId: string;
const sent: string[] = [];
const held = new Set<number>();
let controls: { finish: (text: string) => void; signal?: AbortSignal }[];
const data = { projectId: "p", sessionId: "p-1", entryId: "u" };
const connect = () => new SquadStore(path.join(root, "local.sqlite"),
  async () => ({ label: "test", prompts: new Map([["u", "public"], ["private", "never shared"]]) }), () => {});
async function save() {
  await runtime.commit({ kind: "configure", team, version: store.ledger.settings().version });
  version = store.ledger.settings().version!;
}
function start() {
  return runtime.commit({ kind: "start", runId: randomUUID(), version, revision: 1, id: taskId });
}
const latest = () => store.ledger.history(taskId, 0).runs[0];
const until = (fn: () => boolean) => vi.waitFor(() => expect(fn()).toBe(true), { timeout: 2000, interval: 10 });
beforeEach(async () => {
  mkdirSync(fileRoot, { recursive: true });
  root = mkdtempSync(path.join(fileRoot, "squad-flow-"));
  store = connect();
  held.clear();
  controls = [];
  sent.length = 0;
  models = ["a", "b"].map(provider => ({
    provider, id: "m" + provider, name: provider, baseUrl: "https://" + provider + ".example.invalid/v1?key=SECRET",
    api: "openai-completions", input: ["text"], cost: { ...prices }, contextWindow: 65536, maxTokens: 5000, reasoning: false,
  }));
  backend = { current: () => true, runtime: {
    getModels: () => models, hasConfiguredAuth: () => true, isUsingSubscription: () => false,
    getPhysicalModel: (provider, id) => models.find(model => model.provider === provider && model.id === id),
    streamSimple: (model, context, options) => {
      const index = sent.length;
      sent.push(JSON.stringify(context));
      const stream = createAssistantMessageEventStream();
      const finish = (text: string) => {
        stream.push({ type: "done", reason: "stop", message: { role: "assistant", content: [{ type: "text", text }],
          provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: "stop", api: model.api,
          usage: { input: 12, output: 4, totalTokens: 16, cacheWrite: 0, cacheRead: 0,
            cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 } } } });
        stream.end();
      };
      controls.push({ signal: options?.signal, finish });
      if (!held.has(index)) finish(context.systemPrompt?.includes("check the actual draft") ?
        '{"verdict":"pass","text":"Reviewed"}' : "Completed step " + index);
      return stream;
    },
  } };
  runtime = new SquadRuntime(store, async () => backend, () => {});
  const catalog = await runtime.catalog();
  expect(JSON.stringify(catalog)).not.toContain("SECRET");
  team = { budget: { tokens: 40000, usd: null }, members: catalog.map((item, i) => ({
    name: "member" + i, role: i ? "maker" : "lead", model: item.model, route: item.route,
    provider: item.provider, budget: { tokens: 25000, usd: null },
  })) };
  await save();
  taskId = randomUUID();
  await runtime.commit({ kind: "create", id: taskId, source: { kind: "project", ...data }, brief: "brief", criteria: "criteria" });
});
afterEach(() => {
  runtime.close();
  rmSync(root, { recursive: true, force: true });
});

it.each(["team", "member", "usd"] as const)("reserves the upcoming review and checks %s limits before requesting", async tier => {
  if (tier === "team") team.budget.tokens = 4800;
  else if (tier === "member") team.members[0].budget.tokens = 3000;
  else team.budget.usd = 0.001;
  await save();
  await start();
  await until(() => latest().status === "paused");
  expect(latest().problem).toBe("budget");
  expect(sent).toHaveLength(0);
  expect(store.tasks(0, true).items[0].activity).toBe("paused");
});

it("prevents spending more after retry by accounting for past attempts in both budgets", async () => {
  held.add(0);
  await start();
  await until(() => !!sent.length);
  const pending = store.ledger.history(taskId, 0).spent;
  expect(pending.estimated).toBe(true);
  await runtime.commit({ kind: "stop", id: latest().id });
  expect(controls[0].signal?.aborted).toBe(true);
  team.budget.tokens = pending.tokens + 100;
  await save();
  await start();
  await until(() => latest().problem === "budget");
  expect(sent).toHaveLength(1);
  expect(store.ledger.history(taskId, 0).spent.tokens).toBe(pending.tokens);
});

it.each(["cancel", "detach", "revoke", "close"] as const)("discards a late reply after %s without writing an artifact", async action => {
  held.add(2);
  await start();
  await until(() => sent.length === 3);
  await expect(runtime.commit({ kind: "deliver", id: taskId, result: "race" })).rejects.toThrow("SQUAD_CONFLICT");
  if (action === "cancel") await runtime.commit({ kind: "cancel", id: taskId });
  if (action === "detach") runtime.detach(data.projectId);
  if (action === "revoke") await runtime.commit({ kind: "configure", version, team: null });
  if (action === "close") {
    runtime.close();
    store = connect();
    runtime = new SquadRuntime(store, async () => backend, () => {});
    expect(latest().problem).toBe("uncertain");
  }
  expect(controls[2].signal?.aborted).toBe(true);
  controls[2].finish('{"verdict":"pass","text":"late"}');
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(latest().files).toEqual([]);
  expect(latest().status).toBe("paused");
  expect(store.tasks(0, true).items.every(item => item.status !== "delivered")).toBe(true);
  expect(sent.join("")).not.toContain("never shared");
});

it("makes in-flight replies wait only until the deadline even when the transport ignores abort", async () => {
  held.add(0);
  runtime.close();
  store = connect();
  runtime = new SquadRuntime(store, async () => backend, () => {}, 35);
  await start();
  await until(() => latest().problem === "timeout");
  expect(controls[0].signal?.aborted).toBe(true);
  expect(sent).toHaveLength(1);
});

it("rejects alias endpoints, incorrect versions, unpriced dollars and changed bindings without provider fallback", async () => {
  const old = team.members[1];
  team.members[1] = { ...team.members[0], name: "B", role: "maker" };
  await expect(save()).rejects.toThrow("SQUAD_DISTINCT");
  team.members[1] = old;
  await expect(runtime.commit({ kind: "chat", version: randomUUID(), text: "draft", id: randomUUID() })).rejects.toThrow("SQUAD_MODEL");
  models[1].cost.output = 0;
  team.members[1].route = (await runtime.catalog())[1].route;
  team.budget.usd = 0.5;
  await expect(save()).rejects.toThrow("SQUAD_UNPRICED");
  await start();
  await until(() => latest().problem === "model");
  expect(sent).toHaveLength(0);
});

it("ignores legacy task limits in a group, shares same-turn replies only with recipients and rejects unknown mentions", async () => {
  team.budget.tokens = 256;
  team.members[1].budget.tokens = 256;
  await save();
  held.add(0);
  const id = randomUUID();
  await expect(runtime.commit({ kind: "chat", id, text: "@unknown hi", version })).rejects.toThrow("SQUAD_MEMBER");
  await runtime.commit({ kind: "chat", id, text: "@all compare both designs", version });
  await until(() => controls.length === 1);
  controls[0].finish("first");
  await until(() => store.room(0).items[0].turn?.status === "done");
  expect(sent).toHaveLength(3);
  expect(sent[1]).toContain("first");
  expect(sent[2]).toContain("Completed step 1");
  expect(store.room(0).items[2].speaker?.name).toBe("member1");
});

it("keeps steering idempotent, scoped to the run and remembered by the same member after a normal response", async () => {
  held.add(0);
  const id = randomUUID();
  await runtime.commit({ kind: "chat", id, text: "Original", version });
  await until(() => sent.length === 1);
  const note = { kind: "interject", id: randomUUID(), runId: id, delivery: "steer", text: "Switch to dusk" };
  await expect(runtime.commit({ ...note, text: "@member1 not invited" })).rejects.toThrow("SQUAD_MEMBER");
  await expect(runtime.commit({ ...note, runId: randomUUID() })).rejects.toThrow("SQUAD_CONFLICT");
  await runtime.commit(note);
  await runtime.commit(note);
  await expect(runtime.commit({ ...note, text: "Overwritten" })).rejects.toThrow("SQUAD_CONFLICT");
  expect(store.room(0).items.at(-1)?.interjection?.status).toBe("pending");
  controls[0].finish("Superseded");
  await until(() => store.room(0).items[0]?.turn?.status === "done");
  expect(sent).toHaveLength(2);
  expect(sent[1]?.match(/Switch to dusk/g)).toHaveLength(1);
  expect(store.room(0).items.map(item => item.text)).toEqual(["Original", note.text, "Completed step 1"]);
  expect(store.room(0).items[1]?.interjection?.status).toBe("sent");
  await expect(runtime.commit({ ...note, id: randomUUID() })).rejects.toThrow("SQUAD_CONFLICT");
  await runtime.commit({ kind: "chat", id: randomUUID(), text: "follow up", version });
  await until(() => sent.length === 3);
  expect(sent[2]).toContain("Switch to dusk");
});

it("waits for every addressed member before acknowledging a broadcast", async () => {
  held.add(0);
  held.add(2);
  const id = randomUUID();
  await runtime.commit({ kind: "chat", id, text: "@all Original", version });
  await until(() => sent.length === 1);
  await runtime.commit({ kind: "interject", id: randomUUID(), runId: id, delivery: "steer",
    text: "Switch to sunset", audience: ["member0", "member1"] });
  controls[0].finish("Initial");
  await until(() => sent.length === 3);
  expect(sent[1]).toContain("Switch to sunset");
  expect(sent[2]).toContain("Switch to sunset");
  expect(store.room(0).items[1]?.interjection?.status).toBe("pending");
  controls[2].finish("Sunset confirmed");
  await until(() => store.room(0).items[0]?.turn?.status === "done");
  expect(store.room(0).items[1]?.interjection?.status).toBe("sent");
});

it("preempts discussion, waits on pause without inference, then resumes at a decision without another opening", async () => {
  held.add(0);
  const id = randomUUID();
  await runtime.commit({ kind: "chat", id, text: "@all design a scene", version });
  await until(() => sent.length === 1);
  const steer = (text: string) => runtime.commit({ kind: "interject", id: randomUUID(), runId: id, delivery: "steer", text });
  await steer("先停一下");
  await until(() => runtime.room(0).items[0]?.turn?.waiting === true);
  expect(controls[0].signal?.aborted).toBe(true);
  controls[0].finish("stale");
  expect(sent).toHaveLength(1);
  await steer("继续");
  await until(() => store.room(0).items[0].turn?.status === "done");
  expect(sent).toHaveLength(2);
  expect(store.room(0).items.at(-1)?.speaker?.phase).toBe("plan");
  expect(store.room(0).items.some(item => item.text === "stale")).toBe(false);
});

it.each(["别聊了", "停止", "不用验证了"])("applies %s while a model is hanging without waiting for a network response", async text => {
  const id = randomUUID();
  held.add(0);
  await runtime.commit({ kind: "chat", id, text: "@all discuss the plan", version });
  await until(() => sent.length === 1);
  await runtime.commit({ kind: "interject", runId: id, id: randomUUID(), text, delivery: "steer" });
  await until(() => store.room(0).items[0].turn?.status !== "running");
  expect(controls[0].signal?.aborted).toBe(true);
  expect(sent).toHaveLength(1);
  expect(store.room(0).items[1]?.interjection?.status).toBe("applied");
  expect(store.room(0).items[0].turn?.problem).toBe(text === "停止" ? "stopped" : undefined);
});

it("never auto-sends a queued item after a stop or restart, even when the transport finishes late", async () => {
  held.add(0);
  const id = randomUUID();
  await runtime.commit({ kind: "chat", id, text: "Original", version });
  await until(() => sent.length === 1);
  await runtime.commit({ kind: "interject", id: randomUUID(), runId: id, delivery: "queue", text: "Do not send" });
  await runtime.commit({ kind: "stop", id });
  controls[0].finish("late");
  runtime.close();
  store = connect();
  runtime = new SquadRuntime(store, async () => backend, () => {});
  expect(store.room(0).items[1]?.interjection?.status).toBe("cancelled");
  expect(sent).toHaveLength(1);
});

it("delivers queued messages in order and never shares a smaller audience's reply with the full group", async () => {
  held.add(0);
  held.add(3);
  held.add(4);
  const id = randomUUID();
  await runtime.commit({ kind: "chat", id, text: "@all Original", version });
  await until(() => sent.length === 1);
  for (const text of ["@member1 Just you", "@all Next topic"]) {
    await runtime.commit({ kind: "interject", id: randomUUID(), runId: id, delivery: "queue", text });
  }
  controls[0].finish("Opening");
  await until(() => sent.length === 4);
  expect(runtime.room(0).items[0]?.turn?.names).toEqual(["member1"]);
  expect(sent[3]).toContain("Just you");
  expect(sent[3]).not.toContain("Next topic");
  controls[3].finish("Private answer");
  await until(() => sent.length === 5);
  await expect(runtime.commit({ kind: "interject", id: randomUUID(), runId: id, delivery: "steer",
    text: "Private follow-up", audience: ["member1"] })).rejects.toThrow("SQUAD_CONFLICT");
  controls[4].finish("New public opening");
  await until(() => store.room(0).items[0]?.turn?.status === "done");
  expect(sent).toHaveLength(7);
  expect(sent[4]).toContain("Next topic");
  expect(sent.slice(4).join("")).not.toContain("Private answer");
  expect(store.room(0).items.slice(1, 3).every(item => item.interjection?.status === "sent")).toBe(true);
  const history = (index: number) => store.ledger.context(team.members[index], randomUUID(), version).history;
  expect(history(0).map(row => row.text)).toEqual(["@all Original", "@all Next topic"]);
  expect(history(1).map(row => row.text)).toEqual(["@all Original", "@member1 Just you", "@all Next topic"]);
  expect(history(1)[1]?.answer).toBe("Private answer");
});

it("isolates a missing route without sending it any data and supports repairing it separately", async () => {
  const original = team.members.map(({ name, model, route, provider }) => ({ name, model, route, provider }));
  models.forEach(model => { model.baseUrl = model.baseUrl + "&new=1"; });
  const catalog = await runtime.catalog();
  const repaired = original.map((member, index) => ({ ...member, route: catalog[index].route }));
  await runtime.commit({ kind: "members", version, members: [repaired[0], original[1]] });
  const partial = store.ledger.settings().version;
  await runtime.commit({ kind: "chat", id: randomUUID(), version: partial, text: "@all do this" });
  await until(() => store.room(0).items[0].turn?.status === "done");
  expect(sent).toHaveLength(2);
  expect(store.room(0).items.find(item => item.failure)?.failure).toMatchObject({ name: "member1", problem: "model" });
  expect(sent[1]).toContain("unavailable");
  await expect(runtime.commit({ kind: "members", version: partial, members: [
    repaired[0], { ...original[1], provider: "unconfigured" },
  ] })).rejects.toThrow("SQUAD_MODEL");
  await runtime.commit({ kind: "members", version: partial, members: repaired });
  const retryId = randomUUID();
  await runtime.commit({ kind: "chat", id: retryId, version: store.ledger.settings().version, text: "@all retry" });
  await until(() => store.room(0).items.find(item => item.id === retryId)?.turn?.status === "done");
  expect(sent).toHaveLength(5);
});

it("preflights an offline host, promotes an invited participant and never sends a request to the old route", async () => {
  models[0]!.baseUrl += "&changed=1";
  const id = randomUUID();
  await runtime.commit({ kind: "chat", id, text: "@all compare these proposals", version, strategy: "auto" });
  await until(() => runtime.room(0).items[0]?.turn?.status !== "running");
  const rows = runtime.room(0).items;
  expect(rows[0]?.turn?.status).toBe("done");
  expect(rows.find(row => row.failure)?.failure).toMatchObject({ name: "member0", problem: "model" });
  expect(rows.at(-1)?.speaker).toMatchObject({ name: "member1", phase: "plan" });
  expect(sent).toHaveLength(2);
  for (const request of sent) {
    const { messages } = JSON.parse(request) as { messages: { content: string }[] };
    expect(JSON.parse(messages.at(-1)!.content)).toMatchObject({ role: "member1",
      group: { unavailable: ["member0"], participants: [
        { name: "member0", coordinator: false }, { name: "member1", coordinator: true },
      ] },
    });
  }
});

it("fits very long peer replies to the receiving context without changing the saved reply or hiding a short proposal", async () => {
  held.add(0);
  models[1].contextWindow = 12000;
  const id = randomUUID();
  await runtime.commit({ kind: "chat", id, text: "@all Review the room", version });
  await until(() => sent.length === 1);
  const opening = "Opening marker " + "沙🌊".repeat(18000) + " Final marker";
  controls[0].finish(opening);
  await until(() => store.room(0).items[0]?.turn?.status === "done");
  expect(store.room(0).items[1]?.text).toBe(opening);
  for (const request of sent.slice(1)) {
    expect(request).toContain("Opening marker");
    expect(request).toContain("excerpt");
    expect(request).toContain("Final marker");
    expect(request).not.toMatch(/�|\\ud[89ab][\da-f]{2}/iu);
  }
  expect(sent[2]).toContain("Completed step 1");
});

it("makes room for the next question by dropping old exchanges but keeps explicit quotes", async () => {
  models[0].contextWindow = 8000;
  async function ask(text: string, quote?: string) {
    const id = randomUUID();
    await runtime.commit({ kind: "chat", id, version, text, quote });
    await until(() => store.room(0).items.find(item => item.id === id)?.turn?.status === "done");
    return id;
  }
  const longId = await ask("old marker " + "a".repeat(5500));
  const answer = store.room(0).items.at(-1)!;
  await ask("recent marker");
  await ask("current marker " + "b".repeat(2400), answer.id);
  expect(sent[2]).toContain("recent marker");
  expect(sent[2]).toContain("current marker");
  expect(sent[2]).toContain(answer.text);
  expect(sent[2]).not.toContain("old marker");
  expect(sent[2]).not.toContain(longId);
  expect(sent[2]).not.toContain(answer.id);
});

it("keeps the same delivery in two windows without starting duplicate jobs", async () => {
  held.add(0);
  await start();
  await until(() => sent.length === 1);
  await expect(start()).rejects.toThrow("SQUAD_BUSY");
  controls[0].finish("plan");
  await until(() => latest().status === "done");
  const other = connect();
  try {
    expect((await other.receipts(data))[0].result).toBe("Completed step 1");
    expect(store.ledger.history(taskId, 0).runs).toHaveLength(1);
    expect(latest().files[0]).toMatchObject({ bytes: 16, name: "report.md" });
  } finally { other.close(); }
});

async function revision(scope: "all" | "output" | "review", note = "New constraint") {
  const item = (await store.detail(taskId))!;
  return {
    kind: "revise" as const, id: item.id, requestId: randomUUID(), runId: item.runId, revision: item.revision,
    note, scope, from: "source" as const, status: item.status, questionId: item.question?.id,
  };
}
const runRevision = (revision: number) =>
  runtime.commit({ kind: "start", runId: randomUUID(), version, revision, id: taskId });

async function addWorkers() {
  team.budget.tokens = 400000;
  team.members[0].budget.tokens = 200000;
  for (const role of ["specialist", "partner"] as const) {
    models.push({ ...models[1], id: role, provider: role, baseUrl: "https://" + role + ".example.invalid" });
    const model = (await runtime.catalog()).at(-1)!;
    team.members.push({ ...team.members[1], name: role, role, model: model.model, route: model.route, provider: role });
  }
  await save();
}
const dispatch = (roles: SquadRole[], options?: Partial<SquadOptions>, revision = 1) =>
  runtime.commit({ kind: "start", id: taskId, runId: randomUUID(), revision, version,
    options: { roles, mlin: false, materialIds: [], method: "manual", ...options } });

it("runs a two-slot team in isolated namespaces and revises only the requested work", async () => {
  await addWorkers();
  const roles = team.members.map(member => member.role);
  held.add(1); held.add(2); held.add(3);
  await dispatch(roles);
  await until(() => sent.length === 3);
  const report = (content: string) => JSON.stringify({ summary: content, files: [{ name: "scene.obj", content }] });
  controls[2].finish(report("specialist mesh"));
  await until(() => sent.length === 4);
  expect(sent[3]).not.toContain("specialist mesh");
  expect(sent[3]).toContain("completedFiles");
  expect(sent[3]).toContain("scene.obj");
  expect(latest().calls[3].manifests?.[0].role).toBe("specialist");
  expect(latest().files).toEqual([]);
  controls[1].finish(report("maker mesh"));
  controls[3].finish(report("partner mesh"));
  await until(() => latest().status === "done");
  expect(latest().files.map(file => file.name)).toEqual(["scene.obj","scene.obj","scene.obj"]);
  const originals = latest().files.map(file => store.ledger.artifact(file.id));
  expect(originals.map(file => file.content)).toEqual(["maker mesh", "specialist mesh", "partner mesh"]);
  expect(new Set(originals.map(file => file.file.sha256)).size).toBe(3);
  for (const part of originals) expect(sent[4]).toContain(part.content);
  const change = await revision("output", "Redo specialist only");
  await expect(runtime.commit({ ...change, preserve: roles.slice(1) })).rejects.toThrow("SQUAD_CONFLICT");
  const keep = ["maker", "partner"];
  await runtime.commit({ ...change, preserve: keep });
  await expect(runtime.commit({ ...change, preserve: ["partner"] })).rejects.toThrow("SQUAD_CONFLICT");
  await expect(dispatch(["lead","maker","partner"], {}, 2)).rejects.toThrow("SQUAD_CONFLICT");
  await dispatch(roles, {}, 2);
  await until(() => latest().status === "done");
  expect(latest().calls.map(item => item.role)).toEqual(["specialist", "lead"]);
  expect(latest().files.map(file => file.owner?.revision)).toEqual([1,2,1]);
  expect(latest().files[0].sha256).toBe(originals[0].file.sha256);
  expect(latest().files[2].sha256).toBe(originals[2].file.sha256);
  await runtime.commit(await revision("review"));
  await dispatch(roles, {}, 3);
  await until(() => latest().status === "done");
  expect(latest().calls.map(call => call.step)).toEqual(["review"]);
  expect(latest().files.map(file => file.owner?.revision)).toEqual([1,2,1]);
});

it("requires all valid outputs before allowing a review-only revision", async () => {
  await addWorkers();
  held.add(1); held.add(2);
  await dispatch(["lead","specialist","partner"]);
  await until(() => sent.length === 3);
  controls[1].finish("Completed work");
  await until(() => latest().calls.some(call => call.text === "Completed work"));
  controls[2].finish('{"summary":"bad","files":[{"name":"../outside.md","content":"x"}]}');
  await until(() => latest().problem === "protocol");
  expect(latest().files).toEqual([]);
  const task = (await store.detail(taskId))!;
  expect(Object.keys(task.reusable.parts)).toEqual(["specialist"]);
  expect(task.reusable.draft).toBeUndefined();
  await expect(runtime.commit(await revision("review"))).rejects.toThrow("SQUAD_CONFLICT");
  await runtime.commit({ ...await revision("output"), preserve: ["specialist"] });
  await dispatch(["lead","specialist","partner"], {}, 2);
  await until(() => latest().status === "done");
  expect(latest().calls.map(call => call.role)).toEqual(["partner","lead"]);
  expect((await store.detail(taskId))!.reusable.draft).toBeDefined();
});

it("counts solo runs only on human acceptance, rolls failures into costs and isolates changed routes", async () => {
  await dispatch(["lead"]);
  await until(() => latest().status === "done");
  expect((await store.detail(taskId))!.solo).toBe(true);
  expect(latest().calls.map(call => call.step)).toEqual(["produce"]);
  const stats = () => store.ledger.metrics({ type: "general", level: 1 })[0];
  expect(stats()).toMatchObject({ attempts: 1, passed: 0, accepted: 0, spend: { tokens: 16, usd: 0.002 } });
  await runtime.commit({ kind: "accept", id: taskId });
  await runtime.commit(await revision("all"));
  held.add(1);
  await dispatch(["lead"], {}, 2);
  await until(() => sent.length === 2);
  await runtime.commit({ kind: "stop", id: latest().id });
  expect(stats()).toMatchObject({ attempts: 2, failures: 1, passed: 1, firstPass: 1, revised: 1, accepted: 1, interventions: 1 });
  expect(stats().spend.estimated).toBe(true);
  expect(stats().spend.tokens).toBeGreaterThan(16);
  models[0].baseUrl = "https://other.example.invalid";
  team.members[0].route = (await runtime.catalog())[0].route;
  await save();
  await dispatch(["lead"], {}, 2);
  await until(() => latest().status === "done");
  expect(store.ledger.metrics({ type: "general", level: 1 })).toHaveLength(2);
  expect(store.ledger.metrics({ type: "design", level: 1 })).toEqual([]);
});

it("keeps plans and exact artifacts across bounded revisions, and prevents stale acceptance", async () => {
  await start();
  await until(() => latest().status === "done");
  const first = latest();
  const change = await revision("output");
  await runtime.commit(change);
  await runtime.commit(change);
  expect((await store.detail(taskId))?.status).toBe("open");
  expect(store.revisions(taskId, 0).items[0]).toMatchObject({ previous: "Completed step 1", planId: first.calls[0].id });
  await runRevision(2);
  await until(() => latest().status === "done");
  expect(latest().calls.map(call => call.step)).toEqual(["produce", "review"]);
  expect(sent[3]).toContain("New constraint");
  expect(sent[3]).toContain(first.calls[0].id);
  expect(sent[3]).not.toContain("Completed step 1");
  await expect(runtime.commit({ kind: "accept", id: taskId, revision: 1 })).rejects.toThrow("SQUAD_CONFLICT");
  const second = latest();
  await runtime.commit(await revision("review"));
  await runRevision(3);
  await until(() => latest().status === "done");
  expect(latest().calls.map(call => call.step)).toEqual(["review"]);
  expect(latest().calls[0].inputs).toEqual([first.calls[0].id, second.calls[0].id]);
  expect(latest().files[0].sha256).toBe(second.files[0].sha256);
  expect(latest().files[0].previous).toEqual({ id: second.files[0].id, revision: 2 });
  expect(store.ledger.artifact(first.files[0].id).content).toBe("Completed step 1");
  await Promise.all([runtime.commit({ kind: "accept", id: taskId, revision: 3 }),
    runtime.commit({ kind: "accept", id: taskId, revision: 3 })]);
  expect(store.pending()).toBe(0);
  expect(store.ledger.history(taskId, 0).spent.tokens).toBe(96);
  expect(store.tasks(0, false).items).toHaveLength(1);
});

it("user intervention invalidates the active revision before an old provider can publish", async () => {
  held.add(1);
  await start();
  await until(() => sent.length === 2);
  const first = latest().id;
  await runtime.commit(await revision("output"));
  expect(controls[1].signal?.aborted).toBe(true);
  controls[1].finish("OLD");
  await runRevision(2);
  await until(() => latest().status === "done");
  expect(store.ledger.history(taskId, 0).runs.find(run => run.id === first)).toMatchObject({ problem: "superseded", files: [] });
  expect((await store.detail(taskId))?.result).not.toContain("OLD");
  expect(sent.join("")).not.toContain("OLD");
});

it("requires an answer to the same question and admits exactly one decision from two windows", async () => {
  held.add(0);
  await start();
  await until(() => sent.length === 1);
  controls[0].finish('{"askUser":"Day or night?"}');
  await until(() => latest().problem === "question");
  const item = (await store.receipts(data))[0];
  expect(item.question?.text).toBe("Day or night?");
  await expect(start()).rejects.toThrow("SQUAD_QUESTION");
  const first = await revision("all", "Day");
  const other = connect();
  try {
    await expect(runtime.commit({ ...first, questionId: randomUUID() })).rejects.toThrow("SQUAD_CONFLICT");
    const answers = await Promise.allSettled([runtime.commit(first), other.commit({ ...first, requestId: randomUUID(), note: "Night" })]);
    expect(answers.filter(answer => answer.status === "fulfilled")).toHaveLength(1);
    expect(store.revisions(taskId, 0).items).toHaveLength(1);
    await runRevision(2);
    await until(() => latest().status === "done");
    expect(sent[1]).toContain("Day or night?");
    expect(sent[1]).toContain(store.revisions(taskId, 0).items[0].note);
    expect((await store.receipts(data))[0].question).toBeUndefined();
  } finally { other.close(); }
});

it("never shares archived versions or unrelated project context without selecting them", async () => {
  await runtime.commit({ kind: "deliver", id: taskId, result: "Private local delivery" });
  await runtime.commit({ ...await revision("all"), reference: true });
  await runRevision(2);
  await until(() => latest().status === "done");
  expect(sent[0]).toContain("Private local delivery");
  await runtime.commit(await revision("all"));
  await runRevision(3);
  await until(() => latest().status === "done");
  expect(sent[3]).not.toContain("Private local delivery");
  expect(sent.join("")).not.toContain("never shared");
});

it("unlocks learned selection only after accepted history and restricts the lead to the approved pool", async () => {
  await addWorkers();
  const pool: SquadRole[] = ["lead", "maker", "specialist"];
  await expect(dispatch(pool, { method: "adaptive" })).rejects.toThrow("SQUAD_CONFLICT");
  await expect(dispatch(["lead","maker"], { method: "auto" })).rejects.toThrow("SQUAD_CONFLICT");
  expect(sent).toHaveLength(0);
  for (const role of ["maker", "specialist"] as const) {
    for (let i = 0; i < 5; i++) {
      expect((await runtime.recommend(taskId))?.auto).toBeUndefined();
      await dispatch(["lead", role]);
      await until(() => latest().status === "done");
      await runtime.commit({ kind: "accept", id: taskId });
      taskId = randomUUID();
      await runtime.commit({ kind: "create", id: taskId, source: { kind: "direct" }, brief: "brief", criteria: "" });
    }
  }
  const selection = (await runtime.recommend(taskId))!;
  expect(selection.alternatives).toHaveLength(2);
  expect(selection.auto).toBeDefined();
  expect(selection.metrics.map(item => item.accepted)).toEqual([5,5]);
  await expect(dispatch([...pool, "partner"], { method: "adaptive" })).rejects.toThrow("SQUAD_CONFLICT");
  held.add(30);
  await dispatch(pool, { method: "adaptive" });
  await until(() => sent.length === 31);
  expect(sent[30]).toContain("workerChoices");
  controls[30].finish('{"plan":"not authorized","workers":["partner"]}');
  await until(() => latest().problem === "member");
  expect(sent).toHaveLength(31);
  expect((await store.detail(taskId))?.reusable.plan).toBeUndefined();
  held.add(31);
  await dispatch(pool, { method: "adaptive" });
  await until(() => sent.length === 32);
  controls[31].finish('{"plan":"plan S","workers":["specialist"]}');
  await until(() => latest().status === "done");
  expect(latest().roles).toEqual(["lead","specialist"]);
  expect(latest().calls.map(item => item.role)).toEqual(["lead","specialist","lead"]);
  expect(sent[32]).toContain("plan S");
  expect(sent[32]).not.toContain("member1");
  expect(sent[32]).not.toContain("not authorized");
  models[1].baseUrl = "https://new-gateway.example.invalid";
  team.members[1].route = (await runtime.catalog())[1].route;
  await save();
  expect((await runtime.recommend(taskId))?.auto).toBeUndefined();
});

it("sends only approved material snapshots, records their hash and does not silently reuse them", async () => {
  const material = { id: randomUUID(), name: "asset.txt", text: "snapshot-only", bytes: 13, sha256: "a".repeat(64) };
  const roles = ["lead","maker"];
  const command = { kind: "start", id: taskId, runId: randomUUID(), revision: 1, version,
    options: { roles, method: "manual", mlin: false, materialIds: [material.id] } };
  await expect(runtime.commit(command)).rejects.toThrow("SQUAD_MATERIAL");
  expect(sent).toHaveLength(0);
  await runtime.commit(command, (id, revision, ids) => {
    expect([id, revision, ids]).toEqual([taskId, 1, [material.id]]);
    return [material];
  });
  await until(() => latest().status === "done");
  expect(sent.every(item => item.includes("snapshot-only"))).toBe(true);
  expect(latest().materialNames).toEqual(["asset.txt · " + material.sha256]);
  expect(JSON.stringify(latest())).not.toContain("snapshot-only");
  await runtime.commit(await revision("all"));
  await runRevision(2);
  await until(() => latest().status === "done");
  expect(sent.slice(3).join("")).not.toContain("snapshot-only");
});

it("requires an exact per-run notification destination and updates only opted-in counts", async () => {
  runtime.close();
  store = connect();
  const key = "a".repeat(64);
  const wechat = vi.fn(async () => true);
  runtime = new SquadRuntime(store, async () => backend, () => {}, 1000, {
    channels: () => ({ wechat: { key, label: "mask" } }), wechat,
  });
  await expect(dispatch(["lead"], { wechat: "b".repeat(64) })).rejects.toThrow("SQUAD_CHANNEL");
  expect(sent).toHaveLength(0);
  await dispatch(["lead"], { mlin: true, wechat: key });
  await until(() => latest().wechat === "sent");
  expect(store.ledger.mlinPending()).toBe(1);
  expect(wechat.mock.calls).toEqual([[key, true]]);
  expect(JSON.stringify(latest())).not.toContain(key);
  await runtime.commit({ kind: "accept", id: taskId });
  expect(store.ledger.mlinPending()).toBe(0);
  await runtime.commit(await revision("all"));
  await runRevision(2);
  await until(() => latest().status === "done");
  expect(store.ledger.mlinPending()).toBe(0);
  expect(store.pending()).toBe(1);
  expect(wechat).toHaveBeenCalledTimes(1);
});

it("does not send or repeat a pending notification after cancellation or restart", async () => {
  runtime.close();
  store = connect();
  const key = "a".repeat(64);
  const wechat = vi.fn(async () => true);
  const notifier = { channels: () => ({ wechat: { key, label: "mask" } }), wechat };
  runtime = new SquadRuntime(store, async () => backend, () => {}, 1000, notifier);
  held.add(0);
  await dispatch(["lead"], { mlin: true, wechat: key });
  await until(() => sent.length === 1);
  expect(latest().wechat).toBe("pending");
  await runtime.commit({ kind: "cancel", id: taskId });
  await until(() => latest().wechat === "failed");
  expect(store.ledger.mlinPending()).toBe(0);
  taskId = randomUUID();
  await runtime.commit({ kind: "create", id: taskId, source: { kind: "direct" }, brief: "restart", criteria: "" });
  held.add(1);
  await dispatch(["lead"], { mlin: true, wechat: key });
  await until(() => sent.length === 2);
  runtime.close();
  store = connect();
  runtime = new SquadRuntime(store, async () => backend, () => {}, 1000, notifier);
  expect(latest().wechat).toBe("failed");
  expect(store.ledger.mlinPending()).toBe(1);
  expect(wechat).not.toHaveBeenCalled();
});

it.each(["@所有人", "@所有人 嗯哼"])("uses the quoted goal for discussion without running it: %s", async text => {
  const quote = randomUUID();
  await runtime.commit({ kind: "chat", id: quote, version, text: "前面那个项目的房间小了点，帮我改大" });
  await until(() => store.ledger.history(quote, 0).runs[0]?.status === "done");
  const id = randomUUID();
  await runtime.commit({ kind: "chat", id, version, text, quote });
  await until(() => store.ledger.history(id, 0).runs[0]?.status === "done");
  expect(sent.slice(1)).toHaveLength(2);
  for (const input of sent.slice(1)) expect(input).toContain("房间小了点");
  expect(store.ledger.history(id, 0).runs[0].calls.map(c => c.phase)).toEqual(["answer","answer"]);
});
