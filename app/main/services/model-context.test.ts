import { expect, it } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { estimateTokens } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { projectModelContext } from "./model-context";

const project = (messages: AgentMessage[], contextWindow = 1_000_000, maxRequestBytes?: number) =>
  projectModelContext(messages, { contextWindow, inputLimits: { maxRequestBytes } }, estimateTokens);
const image = (length: number) => ({ type: "image" as const, mimeType: "image/png", data: "x".repeat(length) });
const user = (text: string): AgentMessage => ({ role: "user", content: text, timestamp: 1 });
const done = () => fauxAssistantMessage("decision");
type Result = Extract<AgentMessage, { role: "toolResult" }>;
function pair(id: string, content: Result["content"], name = "read", args: Record<string, string> = { path: "image.png" },
  isError = false): AgentMessage[] {
  return [fauxAssistantMessage(fauxToolCall(name, args, { id }), { stopReason: "toolUse" }),
    { role: "toolResult", content, toolCallId: id, toolName: name, isError, timestamp: 1, details: { unchanged: true } }];
}

it("omits only recoverable old file images under wire pressure and rebuilds the same prefix on resume", () => {
  const attachment: AgentMessage = { role: "user", content: [fauxText("match this"), image(30000)], timestamp: 1 };
  const history = [
    attachment, ...pair("a", [fauxText("caption"), image(1_100_000), image(3000)], "Read"),
    ...pair("b", [image(5000)], "browser"), ...pair("c", [image(5000)], "read", {}),
    ...pair("d", [image(5000)], "read", { path: "x" }, true), done(),
    user("recent"), ...pair("e", [image(5000)]), done(), user("now"), ...pair("f", [image(5000)]),
  ];
  const original = structuredClone(history);
  const result = project(history);
  expect(result.stats).toMatchObject({ foldedImages: 2, foldedToolResults: 1 });
  expect(result.stats.toolBytesSaved).toBeGreaterThan(1_102_000);
  expect(result.messages[0]).toBe(attachment);
  expect(result.messages[2]).toMatchObject({ role: "toolResult", toolCallId: "a", details: { unchanged: true },
    content: [fauxText("caption"), { type: "text", text: expect.stringContaining("read") }, { type: "text" }] });
  expect(result.messages.slice(3)).toEqual(history.slice(3));
  expect(project(structuredClone(history))).toEqual(result);
  expect(project([...history, ...pair("g", [fauxText("text")])]).messages.slice(0, history.length)).toEqual(result.messages);
  expect(history).toEqual(original);
});

it("does not refold a prefix on each new turn after a single large read", () => {
  const history = [user("first"), ...pair("a", [image(1_100_000)]), done(), user("second"), ...pair("b", [image(5000)]), done()];
  const before = project(history);
  expect(before.stats.foldedImages).toBe(1);
  const resumed = project([...structuredClone(history), user("third"), ...pair("c", [image(5000)]), done(), user("next")]);
  expect(resumed.messages.slice(0, history.length)).toEqual(before.messages);
  expect(resumed.stats).toEqual(before.stats);
});

it("keeps small image histories intact until a model-specific request limit creates pressure", () => {
  const history = [user("first"), ...pair("old", [image(20480)]), done(), user("recent"), done(), user("now")];
  expect(project(history).messages).toBe(history);
  expect(project(history, 1_000_000, 32768).stats.foldedImages).toBe(1);
  const recent = history.slice(0, 5);
  expect(project(recent, 1_000_000, 32768).messages).toBe(recent);
});

it("ages out batches inside a long tool chain without touching the latest or unfinished calls", () => {
  const history: AgentMessage[] = [user("analyze")];
  for (let i = 0; i < 9; i++) history.push(...pair(String(i), [fauxText("x".repeat(35000) + i), image(400000)]));
  const { messages, stats } = project(history, 128000);
  expect(stats.foldedImages).toBeGreaterThan(0);
  expect((messages[2] as Result).content[0]).toMatchObject({ text: expect.stringContaining("folded") });
  expect(messages.slice(-6)).toEqual(history.slice(-6));
  expect(messages.filter(m => m.role === "toolResult").map(m => m.toolCallId)).toEqual(
    history.filter(m => m.role === "toolResult").map(m => m.toolCallId));
});

it("bounds unsigned text across blocks with intact UTF-8, preserves edits and never truncates user instructions", () => {
  const signed = { ...fauxText("signed block"), textSignature: "sig" };
  const large = "data🚀中文".repeat(4000);
  const history = [user(large), ...pair("edit", [fauxText(large)], "edit"), ...pair("tool", [
    fauxText("start" + large), signed, fauxText(large), image(2000), fauxText(large + "end"),
  ], "powershell")];
  const { messages, stats } = project(history, 32000);
  expect(messages.slice(0, -1)).toEqual(history.slice(0, -1));
  const result = messages.at(-1) as Result;
  const text = result.content.flatMap(block => block.type === "text" ? [block.text] : []).join("");
  expect(text.startsWith("start")).toBe(true);
  expect(text.endsWith("end")).toBe(true);
  expect(text).not.toContain("�");
  expect(text.match(/shortened/g)).toHaveLength(1);
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16000 + signed.text.length);
  expect(result.content).toContain(signed);
  expect(result.content).toContainEqual(image(2000));
  expect(stats).toMatchObject({ foldedToolResults: 1, foldedImages: 0 });
  expect((history.at(-1) as Result).content).toHaveLength(5);
});

it("does not make empty tool content when a whole block falls on a budget boundary", () => {
  const history = pair("a", Array.from({ length: 100 }, () => fauxText("文".repeat(80))));
  const result = project(history, 8192);
  const text = (result.messages[1] as Result).content.map(b => "text" in b ? b.text : "").join("");
  expect(text).toMatch(/^文+.*shortened.*文+$/s);
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4096);
});

it("budgets older uploads and screenshots only in the outgoing copy", () => {
  const old: AgentMessage = { role: "user", content: [fauxText("path"), image(16000)], timestamp: 1 };
  const current: AgentMessage = { role: "user", content: [image(12000)], timestamp: 2 };
  const history = [old, ...pair("old", [image(16000)], "browser"), done(), current, ...pair("new", [image(11000)], "browser")];
  const original = structuredClone(history);
  const result = project(history, 1000000, 32768);
  expect(result.stats.foldedImages).toBe(2);
  expect(result.messages[0]).toMatchObject({ content: [fauxText("path"), { type: "text" }] });
  expect(result.messages.slice(4)).toEqual(original.slice(4));
  expect(history).toEqual(original);
  expect(project(history).messages).toBe(history);
});

it("handles 38.8 MiB of history without a provider limit and keeps the newest screenshot", () => {
  const history = [user("start"), ...pair("a", [image(30000000)], "browser"),
    ...pair("b", [image(10700000)], "browser"), done(), user("continue")];
  const result = project(history);
  expect(result.stats.foldedImages).toBe(1);
  expect(result.messages[4]).toBe(history[4]);
});
