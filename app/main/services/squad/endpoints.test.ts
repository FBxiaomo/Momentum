import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import type { SquadChange } from "../../../shared/squad";
import type { SquadTeam } from "../../../shared/squad-team";
import { installRequestRecovery } from "../request-recovery";
import { SquadRuntime } from "./runtime";
import { SquadStore } from "./store";

vi.mock("electron", () => ({ net: { isOnline: () => true } }));
const servers: Server[] = [];
const events: SquadChange[] = [];
const requests: { provider: string; body: string; system: string; messages: string; toolCount: number }[] = [];
const responses: Record<string, (body: string, system: string) => string | number | { cut: string }> = {};
let root: string, modelRuntime: ModelRuntime, store: SquadStore, squad: SquadRuntime, version: string, team: SquadTeam;
async function endpoint(provider: string) {
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw) as { model: string; messages: { role: string; content: string }[]; tools?: unknown[] };
    const body = payload.messages.at(-1)!.content;
    const system = payload.messages[0].content;
    requests.push({ provider, body, system, messages: JSON.stringify(payload.messages), toolCount: payload.tools?.length ?? 0 });
    const reply = responses[provider](body, system);
    if (typeof reply === "number") { res.writeHead(reply).end("Unavailable"); return; }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const base = { id: "test", object: "chat.completion.chunk", created: 1, model: payload.model };
    const data = (item: object) => res.write("data: " + JSON.stringify({ ...base, ...item }) + "\n\n");
    const cut = typeof reply !== "string";
    data({ choices: [{ index: 0, delta: { role: "assistant", content: cut ? reply.cut : reply }, finish_reason: null }] });
    data({ choices: [{ index: 0, delta: {}, finish_reason: cut ? "length" : "stop" }],
      usage: { prompt_tokens: 29, completion_tokens: 11, total_tokens: 40 } });
    res.end("data: [DONE]\n\n");
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("missing listener");
  return { api: "openai-completions", baseUrl: "http://127.0.0.1:" + address.port + "/v1", apiKey: "test-only",
    models: [{ id: provider + "-model", name: provider, contextWindow: 65536, maxTokens: 8192, input: ["text"],
      cost: { input: 1, output: 2, cacheWrite: 1, cacheRead: 1 }, reasoning: false }] };
}
beforeAll(async () => {
  const base = path.resolve("temp/tests");
  mkdirSync(base, { recursive: true });
  root = mkdtempSync(path.join(base, "squad-transports-"));
  const modelsPath = path.join(root, "models.json");
  const providers = { alpha: await endpoint("alpha"), beta: await endpoint("beta") };
  writeFileSync(modelsPath, JSON.stringify({ providers }));
  modelRuntime = await ModelRuntime.create({ modelsPath, authPath: path.join(root, "auth.json"),
    modelsStorePath: path.join(root, "cache.json"), allowModelNetwork: false });
  await installRequestRecovery(modelRuntime, {});
});
beforeEach(async () => {
  requests.length = events.length = 0;
  responses.alpha = () => "From A";
  responses.beta = () => "From B";
  const notify = (event: SquadChange) => { events.push(event); };
  store = new SquadStore(":memory:", async () => null, notify);
  squad = new SquadRuntime(store, async () => ({ runtime: modelRuntime, current: () => true }), notify);
  const models = await squad.catalog();
  expect(JSON.stringify(models)).not.toContain("test-only");
  const budget = { tokens: 60000, usd: 0.5 };
  team = { budget, members: (["lead", "maker"] as const).map((role, index) => {
    const provider = index === 0 ? "alpha" : "beta";
    const item = models.find(m => m.provider === provider)!;
    return { provider, model: item.model, route: item.route, name: index === 0 ? "甲" : "乙", role, budget };
  }) };
  await squad.commit({ kind: "configure", version: null, team });
  version = store.ledger.settings().version!;
});
afterEach(() => squad.close());
afterAll(async () => {
  await Promise.all(servers.map(server => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); })));
  if (root) rmSync(root, { recursive: true, force: true });
});

const task = async () => {
  const id = randomUUID();
  await squad.commit({ kind: "create", id, source: { kind: "direct" }, brief: "Ask the lead for a label.", criteria: "Use the label" });
  const command = { kind: "start", id, revision: 1, version, runId: randomUUID() };
  await Promise.all([squad.commit(command), squad.commit(command)]);
  await vi.waitFor(() => expect(store.ledger.history(id, 0).runs[0].status).not.toBe("running"), { timeout: 6000 });
  return { id, run: store.ledger.history(id, 0).runs[0] };
};
it("delivers a fresh marker strictly through the correlated answer between two independent Pi HTTP endpoints", async () => {
  const marker = randomUUID();
  responses.alpha = (_, system) => system.includes("Answer the directed") ? marker :
    system.includes("check the actual draft") ? JSON.stringify({ verdict: "pass", text: "Verified" }) : "Ask me for the label.";
  responses.beta = body => body.includes(marker) ? "Label " + marker : '{"ask":"Which label?"}';
  const { id, run } = await task();
  expect(run.problem).toBeFalsy();
  expect(run.calls.map(call => call.step)).toEqual(["plan", "ask", "answer", "produce", "review"]);
  expect(requests.map(item => item.provider)).toEqual(["alpha", "beta", "alpha", "beta", "alpha"]);
  expect(requests.every(item => !item.toolCount)).toBe(true);
  expect(requests.slice(0, 3).every(item => !item.body.includes(marker))).toBe(true);
  expect(requests[3].body).toContain(marker);
  expect(requests[3].body).toContain(run.calls[2].id);
  expect(run.calls[2].replyTo).toBe(run.calls[1].id);
  expect(run.calls[3].inputs).toContain(run.calls[2].id);
  expect(JSON.stringify(events)).not.toContain(marker);
  expect(store.room(0).items).toHaveLength(0);
  expect((await store.detail(id))?.result).toBe("Label " + marker);
  expect(store.ledger.artifact(run.files[0].id).content).toBe("Label " + marker);
  expect(store.ledger.history(id, 0).spent).toMatchObject({ tokens: 200, estimated: false, unknown: false });
  expect(store.pending()).toBe(1);
});
it("never retries, invents a reply or delivers when the only answer channel fails", async () => {
  const unused = randomUUID();
  responses.alpha = (_, system) => system.includes("Answer the directed") ? 503 : "Ask for label";
  responses.beta = () => '{"ask":"Label?"}';
  const { id, run } = await task();
  expect(run.problem).toBe("request");
  expect(requests).toHaveLength(3);
  expect(JSON.stringify(requests)).not.toContain(unused);
  expect((await store.detail(id))?.result).toBeNull();
  expect(store.pending()).toBe(1);
  expect(store.tasks(0, true).items[0].status).toBe("open");
});
it("addresses only named members, keeps the prior private note local, and passes quoted data only on demand", async () => {
  await squad.commit({ kind: "message", id: randomUUID(), text: "LocalOnly" });
  const send = async (text: string, quote?: string) => {
    const id = randomUUID();
    await squad.commit({ kind: "chat", id, version, text, quote });
    await vi.waitFor(() => expect(store.room(0).items.find(item => item.id === id)?.turn?.status).toBe("done"));
  };
  await send("leadOnly");
  const first = store.room(0).items.at(-1)!;
  expect(first.speaker).toMatchObject({ role: "lead", provider: "alpha", model: "alpha-model" });
  await send("@乙 workerOnly");
  expect(requests[1].provider).toBe("beta");
  expect(requests[1].body).not.toContain("leadOnly");
  await send("@乙 follow up", first.id);
  expect(requests[2].body).toContain("From A");
  expect(requests[2].body).toContain("workerOnly");
  await send("@甲 @乙 discuss");
  expect(requests).toHaveLength(6);
  expect(requests[5]?.provider).toBe("alpha");
  expect(requests[5]?.body).toContain("From B");
  expect(requests.every(item => !item.body.includes("LocalOnly"))).toBe(true);
  expect(store.tasks(0, false).items).toHaveLength(0);
});
it("delivers a directed update to one provider and returns a public answer to the actual questioner", async () => {
  const id = randomUUID(), secret = randomUUID(), answer = randomUUID(), proposal = randomUUID();
  responses.alpha = (_body, system) => {
    if (requests.length === 1) {
      void squad.commit({ kind: "interject", id: randomUUID(), runId: id, delivery: "steer", text: "@乙 " + secret });
      return "Which approach?";
    }
    return system.includes("Respond directly") ? answer : "Approved";
  };
  responses.beta = () => requests.at(-1)!.messages.includes(answer) ? proposal : 'SQUAD {"to":"甲","ask":"Which style?"}';
  await squad.commit({ kind: "chat", id, version, text: "@所有人 Plan a room" });
  await vi.waitFor(() => expect(store.room(0).items[0]?.turn?.status).toBe("done"));
  expect(requests.map(item => item.provider)).toEqual(["alpha", "beta", "alpha", "beta", "alpha"]);
  expect(requests.every(item => !item.toolCount)).toBe(true);
  expect(requests[1].body).toContain(secret);
  expect(requests[2].messages).toContain("Which style?");
  expect(requests[3].messages).toContain(answer);
  expect(requests[4].messages).toContain(proposal);
  expect(requests.filter(item => item.provider === "alpha").every(item => !item.messages.includes(secret))).toBe(true);
  expect(store.room(0).items[0]?.turn?.spent).toMatchObject({ tokens: 200, estimated: false });
  expect(store.room(0).items[1].interjection?.status).toBe("sent");
  responses.alpha = responses.beta = () => "Understood";
  await squad.commit({ kind: "chat", id: randomUUID(), version, text: "@所有人 Follow up" });
  await vi.waitFor(() => expect(requests).toHaveLength(8));
  expect(requests[5].messages).not.toContain(secret);
  expect(requests[6].messages).toContain(secret);
  expect(requests[7].messages).not.toContain(secret);
});
it("keeps the coordinator running when the worker fails and exposes only a safe error code", async () => {
  const id = randomUUID();
  responses.alpha = () => requests.length === 1 ? "Contributions?" : "I can answer independently";
  responses.beta = () => 401;
  await squad.commit({ kind: "chat", id, version, text: "@所有人 compare these proposals" });
  await vi.waitFor(() => expect(store.room(0).items[0]?.turn?.status).toBe("done"));
  expect(requests.map(item => item.provider)).toEqual(["alpha", "beta", "alpha"]);
  expect(requests[2]!.messages).toContain("unavailable");
  const rows = store.room(0).items;
  expect(rows[2]!.failure).toMatchObject({ name: "乙", phase: "discuss", problem: "request", reason: "authentication" });
  expect(rows.at(-1)?.text).toBe("I can answer independently");
  expect(JSON.stringify(rows)).not.toContain("test-only");
});

it("keeps the participant's answer but does not report a complete plan after the coordinator goes offline", async () => {
  responses.alpha = () => 401;
  responses.beta = () => "An independent proposal";
  await squad.commit({ kind: "chat", id: randomUUID(), version, text: "@所有人 设计页面" });
  await vi.waitFor(() => expect(store.room(0).items[0]?.turn?.status).toBe("paused"));
  const rows = store.room(0).items;
  expect(rows[1]?.failure).toMatchObject({ name: "甲", phase: "open", reason: "authentication" });
  expect(rows[2]?.text).toBe("An independent proposal");
  expect(rows.at(-1)?.text).toContain("尚未分工");
  expect(requests.map(item => item.provider)).toEqual(["alpha", "beta"]);
  expect(requests.every(item => !item.toolCount)).toBe(true);
});

it("offers a real contact request from a single coordinator without sending the draft to another provider", async () => {
  responses.alpha = () => 'Can we confirm?\nSQUAD {"to":"乙","ask":"Is it ready?"}';
  await squad.commit({ kind: "chat", id: randomUUID(), version, text: "Check with the team if needed" });
  await vi.waitFor(() => expect(store.room(0).items[0]?.turn?.status).toBe("done"));
  expect(requests).toHaveLength(1);
  expect(requests[0]!.messages).toContain("乙");
  expect(store.room(0).items.at(-1)).toMatchObject({ text: "Can we confirm?", speaker: { contact: { to: "乙", ask: "Is it ready?" } } });
});

it("continues only group replies through the recovery layer and keeps unfinished content local to its author", async () => {
  responses.alpha = () => ({ cut: "fragment " + requests.length });
  const id = randomUUID();
  await squad.commit({ kind: "chat", id, version, text: "@all build a room" });
  await vi.waitFor(() => expect(store.room(0).items[0]?.turn?.problem).toBe("truncated"));
  expect(requests.map(item => item.provider)).toEqual(["alpha", "alpha", "alpha", "beta"]);
  expect(requests[3]!.body).not.toContain("fragment");
  const partial = store.room(0).items[1]!;
  expect(partial.speaker?.truncated).toBe(true);
  expect(store.room(0).items[0]?.turn?.spent).toMatchObject({ tokens: 160, estimated: false });
  responses.alpha = () => "Done";
  await squad.commit({ kind: "chat", id: randomUUID(), version, text: "@甲 continue", quote: partial.id });
  await vi.waitFor(() => expect(store.room(0).items.at(-1)?.text).toBe("Done"));
  expect(requests[4]!.body.match(/fragment 1/g)).toHaveLength(1);
  expect(requests[4]!.body).toContain("build a room");
  expect(requests[4]!.body).not.toContain(partial.id);
});

it("keeps the existing strict length check for structured task steps", async () => {
  responses.alpha = () => ({ cut: "Incomplete plan" });
  const { run } = await task();
  expect(run.problem).toBe("truncated");
  expect(requests).toHaveLength(1);
  expect(run.calls[0]?.text).toBeUndefined();
});

it("stops mutual waiting before either member can re-enter and records the reason", async () => {
  responses.alpha = (_, system) => system.includes("Answer the directed") ? '{"ask":"Can you decide?"}' : "plan";
  responses.beta = () => '{"ask":"Choose a label"}';
  const { run } = await task();
  expect(run.problem).toBe("cycle");
  expect(requests).toHaveLength(3);
  expect(run.files).toHaveLength(0);
});

it("recovers a transient, empty group response once without replaying the whole turn", async () => {
  responses.alpha = () => requests.length === 1 ? 503 : "Recovered answer";
  const id = randomUUID();
  await squad.commit({ kind: "chat", id, version, text: "What is the sky color?" });
  await vi.waitFor(() => expect(store.room(0).items[0]?.turn?.status).toBe("done"), { timeout: 4500 });
  expect(requests).toHaveLength(2);
  expect(requests[0].messages).toBe(requests[1].messages);
  expect(store.room(0).items.map(item => item.text)).toEqual(["What is the sky color?", "Recovered answer"]);
});

it("does not repeatedly retry a broken provider or treat a permanent rejection as transient", async () => {
  for (const code of [503, 401]) {
    responses.alpha = () => code;
    const id = randomUUID();
    await squad.commit({ kind: "chat", id, version, text: "Please respond." });
    await vi.waitFor(() => expect(store.room(0).items.find(item => item.id === id)?.turn?.status).not.toBe("running"), { timeout: 4500 });
    expect(requests).toHaveLength(code === 503 ? 2 : 3);
  }
});
