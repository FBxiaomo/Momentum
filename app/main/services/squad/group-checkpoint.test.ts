import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { createAssistantMessageEventStream, type Api, type Model } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { groupRoster, type SquadCall } from "../../../shared/squad-team";
import { GroupWorkspaces } from "./group-workspace";
import type { SquadBackend } from "./models";
import { SquadRuntime } from "./runtime";
import { SquadStore } from "./store";

vi.mock("electron", () => ({ app: { isPackaged: false }, net: { isOnline: () => true } }));
const usage = { input: 12, output: 4, cached: 0, usd: null, estimated: true };
const actions = [{ tool: "write", label: "index.html", state: "ok" as const }];
const workspace = "a".repeat(64);
let db: SquadStore;
beforeEach(() => { db = new SquadStore(":memory:", async () => null, () => {}); });
afterEach(() => db.close());

function begin() {
  const team = groupRoster(["lead", "worker"].map((name, i) => ({
    name, route: String(i).repeat(64), model: "m" + i, provider: "p" + i,
  })));
  db.ledger.configure(null, team);
  const version = db.ledger.settings().version!;
  const start = () => {
    const id = randomUUID();
    db.ledger.start({ id, taskId: null, version, revision: 1, roles: ["lead"], text: "Build a page",
      execution: { mode: "standard", workspace } });
    return id;
  };
  const run = start();
  const call: SquadCall = { id: randomUUID(), role: "lead", step: "chat", startedAt: Date.now(),
    inputs: [], usage: { ...usage, output: 65536 } };
  db.ledger.reserve(run, call);
  return { run, call, version, start, lead: team.members[0]! };
}

it("settles a stop after the run was closed exactly once, retaining finished and uncertain operations", () => {
  const { run, call } = begin();
  const performed = [...actions, { tool: "read", label: "index.html", state: "running" as const }];
  db.ledger.progress(run, { ...call, actions: performed });
  db.ledger.finish(run, "stopped");
  expect(db.ledger.interruptCall(run, call.id, usage)).toMatchObject({ id: call.id, reason: "interrupted", actions: performed });
  expect(db.ledger.interruptCall(run, call.id, usage)).toBeUndefined();
  const rows = db.room(0).items;
  expect(rows).toHaveLength(2);
  expect(rows[0]?.turn).toMatchObject({ problem: "stopped", spent: { tokens: 16 }, interruptedActions: [] });
  expect(rows[0]?.turn?.failures).toBeUndefined();
  expect(rows[1]).toMatchObject({ text: "", speaker: { interrupted: true, actions: performed } });
  expect(rows[1]?.failure).toBeUndefined();
});

it("does not create an empty bubble or attribute an unrelated later failure to a superseded request", () => {
  const { run, call } = begin();
  db.ledger.interruptCall(run, call.id, usage);
  db.ledger.finish(run, "timeout");
  const rows = db.room(0).items;
  expect(rows).toHaveLength(1);
  expect(rows[0]?.turn?.failures).toBeUndefined();
});

it("returns a timed-out writer's checkpoint and preserves completed work for the next request", () => {
  const { run, call, start, version, lead } = begin();
  db.ledger.progress(run, { ...call, actions });
  const failed = db.ledger.failCall(run, call.id, "timeout", "deadline", usage);
  expect(failed).toMatchObject({ id: call.id, actions, problem: "timeout", reason: "deadline", usage });
  expect(db.ledger.failCall(run, call.id, "request")).toEqual(failed);
  db.ledger.finish(run, "timeout");
  expect(db.room(0).items[0]?.turn?.spent.tokens).toBe(16);
  expect(db.room(0).items[1]?.failure).toMatchObject({ actions, reason: "deadline" });
  expect(db.ledger.context(lead, start(), version).history[0]).toMatchObject({ operations: actions, incomplete: 1 });
});

it.each(["redirect", "failure"])("keeps a real write and only reported tokens after follow-up %s", async outcome => {
  const base = path.resolve("temp/tests");
  mkdirSync(base, { recursive: true });
  const cwd = mkdtempSync(path.join(base, "group-checkpoint-"));
  vi.stubEnv("MOMENTUM_HOME", path.join(cwd, "test-home"));
  const project = () => ({ id: "p", name: "Test", path: cwd, exists: true });
  const dirs = new GroupWorkspaces({ get: project, list: () => [project()] }, () => path.join(cwd, "base"));
  const models: Model<Api>[] = ["a", "b"].map(provider => ({
    provider, id: "m" + provider, name: provider, baseUrl: "https://" + provider + ".invalid",
    api: "openai-completions", input: ["text"], reasoning: false, contextWindow: 131072, maxTokens: 65536,
    cost: { input: 1, output: 2, cacheRead: 1, cacheWrite: 1 },
  }));
  let requests = 0;
  const backend: SquadBackend = { current: () => true, runtime: {
    getModels: () => models, getPhysicalModel: provider => models.find(model => model.provider === provider),
    hasConfiguredAuth: () => true, isUsingSubscription: () => false,
    streamSimple: (model, _context, options) => {
      const stream = createAssistantMessageEventStream();
      if (++requests === 1) {
        stream.push({ type: "done", reason: "toolUse", message: { role: "assistant", timestamp: Date.now(),
          provider: model.provider, model: model.id, api: model.api, stopReason: "toolUse",
          content: [{ type: "toolCall", id: "t1", name: "write", arguments: { path: "index.html", content: "ready" } }],
          usage: { input: 12, output: 4, totalTokens: 16, cacheRead: 0, cacheWrite: 0,
            cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 } } } });
        stream.end();
      } else if (outcome === "failure") {
        stream.push({ type: "error", reason: "error", error: { role: "assistant", timestamp: Date.now(),
          provider: model.provider, model: model.id, api: model.api, stopReason: "error", content: [],
          errorMessage: "408 Request timeout", usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } });
        stream.end();
      } else options?.signal?.addEventListener("abort", () => stream.end(), { once: true });
      return stream;
    },
  } };
  const runtime = new SquadRuntime(db, async () => backend, () => {}, 5000, undefined, dirs);
  try {
    const id = randomUUID();
    const initial = (await runtime.catalog()).map(({ provider, model, route }) => ({ provider, model, route, name: model }));
    await runtime.commit({ kind: "chat", id, initial, version: null, text: "Build a page",
      execution: { mode: "standard", workspace: dirs.list()[1]!.key } });
    await vi.waitFor(() => expect(requests).toBe(2), { timeout: 8000 });
    if (outcome === "redirect") {
      await runtime.commit({ kind: "interject", runId: id, id: randomUUID(), delivery: "steer", text: "别聊了" });
    }
    await vi.waitFor(() => expect(db.room(0).items[0]?.turn?.status).toBe(outcome === "redirect" ? "done" : "paused"));
    const rows = db.room(0).items;
    expect(readFileSync(path.join(cwd, "index.html"), "utf8")).toBe("ready");
    expect(rows[0]?.turn?.spent).toMatchObject({ tokens: 16, estimated: true });
    if (outcome === "redirect") {
      expect(rows[0]?.turn?.failures).toBeUndefined();
      expect(rows.filter(row => row.speaker)).toMatchObject([{ speaker: { interrupted: true, actions },
        files: [{ path: "index.html" }] }]);
    } else {
      expect(rows[0]?.turn?.problem).toBe("timeout");
      expect(rows.filter(row => row.failure)).toMatchObject([{ failure: { reason: "timeout", actions },
        files: [{ path: "index.html" }] }]);
    }
    expect(requests).toBe(2);
  } finally {
    runtime.close();
    vi.unstubAllEnvs();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 15000);
