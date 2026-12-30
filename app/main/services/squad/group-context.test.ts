import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { normalizeContext, type Message } from "@earendil-works/pi-ai";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vitest";
import { flushMetrics } from "../performance-metrics";
import { groupRoster } from "../../../shared/squad-team";
import { replyInGroup } from "./group-reply";
import { squadCatalog, type SquadBackend } from "./models";
import { userUpdatesPayload } from "./protocol";

vi.mock("electron", () => ({ app: { isPackaged: false }, net: { isOnline: () => true } }));

it("shortens only the large read on the next Pi request, retaining its pairing, user correction and on-disk text", async () => {
  const base = path.resolve("temp/tests");
  mkdirSync(base, { recursive: true });
  const cwd = mkdtempSync(path.join(base, "squad-context-"));
  vi.stubEnv("MOMENTUM_HOME", path.join(cwd, "isolated"));
  try {
    const file = "notes.txt";
    const contents = "开头 " + "海浪🌊".repeat(1600) + " 结尾";
    writeFileSync(path.join(cwd, file), contents);
    const faux = createFauxCore({ models: [{ id: "faux-1", contextWindow: 16384, maxTokens: 2048 }] });
    const requests: Message[][] = [];
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read", { path: file }, { id: "first-read" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("已核对结尾"),
    ]);
    const backend: SquadBackend = { current: () => true, runtime: {
      getModels: () => faux.models, getPhysicalModel: () => faux.getModel(),
      hasConfiguredAuth: () => true, isUsingSubscription: () => false,
      streamSimple: (model, context) => {
        requests.push(context.messages);
        return faux.streamSimple(model, normalizeContext(context));
      },
    } };
    const member = groupRoster(squadCatalog(backend.runtime).map(model => ({ ...model, name: "核对" }))).members[0]!;
    const question = "检查 notes.txt";
    const correction = userUpdatesPayload([{ text: "改为只核对最后一句" }], 16384);
    let pending = false;
    const reply = await replyInGroup({
      backend, member, input: { system: "Read only.", body: question, limit: 2048 },
      reservation: { input: 20, output: 2048, cached: 0, usd: null, estimated: true },
      turn: { mode: "readonly", question, owner: "squad-test", memberRoute: member.route, directory: {
        workspace: { key: "a".repeat(64), path: cwd, name: "Test" }, check() {}, ensure() {},
      } },
      inbox: { pending: () => pending, pauseWork: () => false, goal: () => question, acknowledge() {},
        news: () => undefined, take: () => {
          if (!pending) return;
          pending = false;
          return correction;
        } },
      signal: new AbortController().signal, guard() {},
      preview: (_text, actions, changed) => { if (changed && actions.at(-1)?.state === "ok") pending = true; },
    });
    expect(reply.message.content).toEqual([{ type: "text", text: "已核对结尾" }]);
    expect(requests).toHaveLength(2);
    const second = requests[1]!;
    expect(second.filter(item => item.role === "user").map(item => item.content)).toEqual([question, correction]);
    expect(second.filter(item => item.role === "assistant")).toMatchObject([
      { content: [{ type: "toolCall", id: "first-read", name: "read" }] },
    ]);
    const result = second.find(item => item.role === "toolResult");
    expect(result).toMatchObject({ toolCallId: "first-read", isError: false });
    const excerpt = result?.content.flatMap(item => item.type === "text" ? [item.text] : []).join("") ?? "";
    expect(excerpt).toMatch(/开头.*tool output shortened.*结尾/s);
    expect(excerpt).not.toContain("�");
    expect(Buffer.byteLength(excerpt)).toBeLessThanOrEqual(8192);
    expect(readFileSync(path.join(cwd, file), "utf8")).toBe(contents);
    expect(faux.getPendingResponseCount()).toBe(0);
  } finally {
    await flushMetrics();
    vi.unstubAllEnvs();
    rmSync(cwd, { recursive: true, force: true });
  }
});
