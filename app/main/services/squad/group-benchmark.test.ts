import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createAssistantMessageEventStream, type Api, type Message, type Model, type ToolCall } from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import { flushMetrics } from "../performance-metrics";
import type { GroupBrief } from "./group-dialogue";
import { GroupWorkspaces } from "./group-workspace";
import type { SquadBackend } from "./models";
import { SquadRuntime } from "./runtime";
import { SquadStore } from "./store";

vi.mock("electron", () => ({ app: { isPackaged: false }, net: { isOnline: () => false } }));

type Finding = { source: string; net: number; refunds: number };
type Prompt = {
  role: string;
  question: string;
  group?: Pick<GroupBrief, "phase" | "targets" | "uncheckedFiles">;
  context: { replies: { text: string }[] };
};

function tally(source: string, amounts: number[]): Finding {
  return { source, net: amounts.reduce((sum, amount) => sum + amount, 0), refunds: amounts.filter(amount => amount < 0).length };
}

function report(rows: Finding[]) {
  return JSON.stringify({ rows: rows.sort((a, b) => a.source.localeCompare(b.source)),
    total: rows.reduce((sum, row) => sum + row.net, 0) });
}

// 单人可以一次核算全部数据。多人汇总只消费实际收到的答复，不用原题补回丢失的证据。
function answer({ role, question, group, context }: Prompt, messages: Message[], limit: number): string | ToolCall[] {
  if (group?.phase === "plan" || group?.phase === "review") {
    expect(group.uncheckedFiles ?? []).toEqual([]);
    return report(context.replies.flatMap(reply => (JSON.parse(reply.text) as { rows: Finding[] }).rows));
  }
  if (group?.phase === "inspect") {
    const files = group.targets ?? question.match(/\w+\.ts\b/gu) ?? [];
    const reads = messages.filter(message => message.role === "toolResult");
    const next = files.filter(file => !reads.some(read => read.toolCallId === file)).slice(0, limit);
    if (next.length) return next.map(file => ({ type: "toolCall", name: "read", id: file, arguments: { path: file } }));
    return report(reads.map(read => {
      expect(read.isError).toBe(false);
      const content = read.content.flatMap(block => block.type === "text" ? block.text : []).join("");
      return tally(read.toolCallId, JSON.parse(content.match(/\[[-\d, ]+\]/u)![0]));
    }));
  }
  const data: Record<string, number[]> = JSON.parse(question.split("\n").at(-1)!);
  return report(Object.entries(data).filter(([region]) => !group || region === role).map(([key, values]) => tally(key, values)));
}

async function measure(text: string, count: number, strategy?: "auto", directories?: GroupWorkspaces, limit = 1) {
  const models: Model<Api>[] = ["east", "west"].map(id => ({
    id, name: id, provider: "fixture", api: "openai-completions", baseUrl: "https://fixture.invalid",
    input: ["text"], reasoning: false, contextWindow: 65536, maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }));
  const pending: { prompt: Prompt; messages: Message[]; finish(reply: string | ToolCall[]): void }[] = [];
  const backend: SquadBackend = { current: () => true, runtime: {
    getModels: () => models, hasConfiguredAuth: () => true, isUsingSubscription: () => false,
    getPhysicalModel: (provider, id) => models.find(model => model.provider === provider && model.id === id),
    streamSimple(model, context) {
      const prompt = JSON.parse(String(context.messages.find(message => message.role === "user")?.content)) as Prompt;
      const stream = createAssistantMessageEventStream();
      pending.push({ prompt, messages: context.messages, finish(reply) {
        const reason = typeof reply === "string" ? "stop" : "toolUse";
        stream.push({ type: "done", reason, message: {
          role: "assistant", content: typeof reply === "string" ? [{ type: "text", text: reply }] : reply, stopReason: reason,
          model: model.id, provider: model.provider, api: model.api, timestamp: Date.now(),
          usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        } });
        stream.end();
      } });
      return stream;
    },
  } };
  const store = new SquadStore(":memory:", async () => null, () => {});
  const runtime = new SquadRuntime(store, async () => backend, () => {}, 12000, undefined, directories);
  const id = randomUUID();
  const run = () => store.ledger.history(id, 0).runs[0]!;
  try {
    const members = (await runtime.catalog()).map(({ provider, model, route }) => ({ name: model, provider, model, route }));
    const execution = directories && { mode: "readonly", workspace: directories.list()[0]!.key };
    await runtime.commit({ kind: "chat", id, text, version: null, initial: members.slice(0, count), strategy, execution });

    const waves: Prompt[][] = [];
    while (run().status === "running") {
      // 等本批已登记的调用都进入 Pi 流，再逆序放行。屏障不根据预期的调度结果放行。
      await vi.waitFor(() => {
        const { status, calls } = run();
        if (status !== "running") return;
        expect(pending.length).toBeGreaterThan(0);
        expect(pending).toHaveLength(calls.filter(call => !call.endedAt).length);
      }, { interval: 5, timeout: 10000 });
      if (!pending.length) break;
      const batch = pending.splice(0);
      waves.push(batch.map(item => item.prompt));
      const started = run().calls.length;
      for (const [index, { prompt, messages, finish }] of batch.reverse().entries()) {
        if (batch.length > 1) expect(prompt.context.replies).toEqual([]);
        const reply = answer(prompt, messages, limit);
        finish(reply);
        if (typeof reply === "string" && index + 1 < batch.length) {
          await vi.waitFor(() => expect(run().calls.some(call => call.modelName === prompt.role && call.endedAt))
            .toBe(true), { interval: 5 });
          expect(run().calls).toHaveLength(started);
        }
      }
    }
    const { status, calls } = run();
    expect(status).toBe("done");
    expect(calls.reduce((sum, call) => sum + call.usage!.requests!, 0)).toBe(waves.flat().length);
    expect(calls.at(-1)!.inputs.slice().sort()).toEqual(calls.slice(0, -1).map(call => call.id).sort());
    return { waves, calls, result: JSON.parse(runtime.room(0).items.at(-1)!.text) as unknown };
  } finally { runtime.close(); }
}

// 每行是一批在任一答复返回之前已发出的请求。只比较调度深度、峰值并发和证据完整性，
// 不把模拟用量、主机耗时或固定算法的准确率当成真实模型的速度与质量。
it.each([
  { mode: "solo", expected: [["solo"]] },
  { mode: "original", expected: [["open"], ["discuss"], ["plan"]] },
  { mode: "auto", expected: [["discuss", "discuss"], ["plan"]] },
])("checks both regions and measures request waves in $mode", async ({ mode, expected }) => {
  const question = "@all 逐区核算净额、退款笔数和全区总净额。多人时各核算同名区域，再统一汇总。\n" +
    JSON.stringify({ east: [120, -30, 10, -5], west: [30, -75, 0] });
  const { waves, result } = await measure(question, mode === "solo" ? 1 : 2, mode === "auto" ? "auto" : undefined);
  expect(waves.map(wave => wave.map(prompt => prompt.group?.phase ?? "solo"))).toEqual(expected);
  expect(result).toEqual({
    rows: [{ source: "east", net: 95, refunds: 2 }, { source: "west", net: -45, refunds: 1 }], total: 50,
  });
});

// 同一批读请求在 Pi 内仍逐条执行。链长按各成员的 inspect 请求计，末尾单列主持的 review。
it.each([
  { members: 1, limit: 1, chains: [5], requests: 5, depth: 5 },
  { members: 2, limit: 1, chains: [3, 3, 1], requests: 7, depth: 4 },
  { members: 1, limit: 4, chains: [2], requests: 2, depth: 2 },
  { members: 2, limit: 4, chains: [2, 2, 1], requests: 5, depth: 3 },
])("reads four independent files with $members member(s) and up to $limit reads per request", async ({
  members, limit, chains, requests, depth,
}) => {
  const parent = path.resolve("temp/tests");
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(path.join(parent, "squad-benchmark-"));
  vi.stubEnv("MOMENTUM_HOME", path.join(root, "isolated"));
  try {
    const directories = new GroupWorkspaces({ get: () => undefined }, () => root);
    const cwd = directories.list()[0]!.path;
    mkdirSync(cwd, { recursive: true });
    const data = { "a.ts": [21, -2, 7], "b.ts": [-8, -33, 5, 0], "c.ts": [17, 32], "d.ts": [-5, -6, -4, 3] };
    for (const [file, values] of Object.entries(data)) writeFileSync(path.join(cwd, file), "export default " + JSON.stringify(values));
    const question = "@all 审查项目文件 a.ts、b.ts、c.ts 和 d.ts，核算每个文件的净额、退款笔数及总净额。";
    const { waves, calls, result } = await measure(question, members, "auto", directories, limit);
    expect(calls.map(call => call.phase)).toEqual(members === 1 ? ["inspect"] : ["inspect", "inspect", "review"]);
    const sent = waves.flat();
    const lengths = calls.map(call => sent.filter(p => p.role === call.modelName && p.group?.phase === call.phase).length);
    expect({ chains: lengths, requests: sent.length, depth: waves.length }).toEqual({ chains, requests, depth });
    const actions = calls.flatMap(call => call.actions ?? []);
    expect(actions.every(action => action.tool === "read" && action.state === "ok")).toBe(true);
    expect(actions.map(action => action.path).sort()).toEqual(Object.keys(data));
    expect(result).toEqual({
      rows: [{ source: "a.ts", net: 26, refunds: 1 }, { source: "b.ts", net: -36, refunds: 2 },
        { source: "c.ts", net: 49, refunds: 0 }, { source: "d.ts", net: -12, refunds: 3 }], total: 27,
    });
  } finally {
    await flushMetrics();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
