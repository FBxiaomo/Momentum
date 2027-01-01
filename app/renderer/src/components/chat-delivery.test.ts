import { expect, it } from "vitest";
import { EMPTY_REPLY_MESSAGE } from "@shared/empty-reply";
import { buildChatPresentation } from "./chat-turn-presentation";
import { mapSessionMessages, type ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";

const question: ChatMessage = { id: 1, role: "user", timestamp: 1, text: "给我一个文件" };
const answer = (text: string): ChatMessage => ({ id: 3, role: "ai", timestamp: 3, stopReason: "stop",
  entries: [{ kind: "text", text, timestamp: 3 }] });
const tool = (name = "write", input: unknown = { path: "temp/drafts/out.md" }, isError = false): ChatMessage =>
  ({ id: 2, role: "ai", timestamp: 2, stopReason: "toolUse", entries: [
    { kind: "tool_use", name, input, id: "id", timestamp: 2, collapsed: true },
    { kind: "tool_result", toolUseId: "id", content: "private", isError, timestamp: 2 },
  ] });
const rows = (...messages: ChatMessage[]) => buildChatPresentation([question, ...messages], false).deliveries;

it("restores empty replies with one clear receipt, even after a recovered tool error", () => {
  for (const message of [
    { stopReason: "stop", content: [{ type: "thinking", thinking: "draft" }] },
    { stopReason: "error", content: [], errorMessage: EMPTY_REPLY_MESSAGE },
  ]) {
    const [last] = mapSessionMessages([{ type: "assistant", message }]);
    expect(last).toMatchObject({ emptyReply: true, turnOutcome: "failed" });
    expect(rows(last!).get(1)).toEqual({ paths: [], receipt: "emptyReply" });
    const result = rows(tool("read", {}, true), tool(), last!);
    expect(result.size).toBe(1);
    expect(result.get(3)).toEqual({ paths: ["temp/drafts/out.md"], receipt: "emptyReply" });
    expect(rows({ ...last!, turnOutcome: "cancelled" }).size).toBe(0);
    expect(rows(last!, { ...answer("已完成"), continuationOfTurnId: String(last!.id) }).size).toBe(0);
  }
});

it.each([
  ["已生成：\x60D:\\project\\temp\\drafts\\系统提示词全文.md\x60（53 KB）", "D:\\project\\temp\\drafts\\系统提示词全文.md"],
  ["已生成：temp/drafts/报告.md", "temp/drafts/报告.md"],
  ["已生成：D:\\project\\报告 1.md（53 KB 文本）", "D:\\project\\报告 1.md"],
  ["交付文件：\x60示例.html\x60", "示例.html"],
  ["交付文件：\x60example.json\x60", "example.json"],
  ["已生成：\x60报告.md\x60，如果要 PDF 也可以。", "报告.md"],
  ["[下载](temp/drafts/one%20two.json)", "temp/drafts/one two.json"],
  ["[下载](/D:/project/年度 报告 (终稿).pdf)", "D:/project/年度 报告 (终稿).pdf"],
  ["已生成：[报告](<docs/年度 报告.md#L2-L8>)", "docs/年度 报告.md"],
  ['[下载](docs/报告.md "文件说明")', "docs/报告.md"],
  ["[下载][doc]\n\n[doc]: <docs/年度 报告.md#L12>", "docs/年度 报告.md"],
  ["temp/drafts/test.md", "temp/drafts/test.md"],
])("recognizes %s only on settlement", (text, file) => {
  expect(rows(answer(text)).get(1)).toEqual({ paths: [file] });
  expect(buildChatPresentation([question, answer(text)], true).deliveries.size).toBe(0);
});

it("does not promote examples, source references, failed writes or private output", () => {
  for (const text of ["\x60\x60\x60md\n交付文件：\x60example.md\x60\n\x60\x60\x60", "参考 \x60domain-guidance.md\x60",
    "[参考资料](doc.md)", "[下载](https://example.test/report.pdf)", "[下载](//server/share/file.md)",
    "已生成：\x60draft.mjs\x60", "未生成：\x60a.md\x60"]) expect(rows(answer(text)).size).toBe(0);
  expect(rows(tool(), answer("文件未生成，验证失败。")).size).toBe(0);
  expect(rows(tool("write", { path: "a.md" }, true), answer("")).get(2)).toEqual({ paths: [], receipt: "toolFailed" });
  expect(rows(tool("read", { path: "secret.md" }), answer("")).get(2)).toEqual({ paths: [], receipt: "noSummary" });
});

it("only reads explicit delivery lines from successful shell results", () => {
  const shell = tool("powershell", { command: "generate" });
  const result = shell.entries![1]!;
  if (result.kind !== "tool_result") throw Error("missing result");
  result.content = "config.json\n交付文件：temp/drafts/out.json";
  expect(rows(shell, answer("已生成")).get(2)?.paths).toEqual(["temp/drafts/out.json"]);
  result.isError = true;
  expect(rows(shell, answer("")).get(2)).toEqual({ paths: [], receipt: "toolFailed" });
});

it("shows a single receipt for tool-only, blank, thinking or commentary endings, never for cancellation or errors", () => {
  for (const entry of [
    { kind: "text", text: " \n\u200B" }, { kind: "thinking", text: "private" },
    { kind: "text", text: "working", phase: "commentary" },
  ] as StreamEntry[]) {
    const end = { ...answer(""), entries: [entry] };
    expect(rows(tool(), end).get(2)).toEqual({ paths: ["temp/drafts/out.md"], receipt: "noSummary" });
    for (const turnOutcome of ["cancelled", "failed"] as const) expect(rows(tool(), { ...end, turnOutcome }).size).toBe(0);
  }
  const done = { ...tool("powershell", { command: "Get-Date" }), turnOutcome: "completed" as const };
  expect(rows(done, { ...question, id: 4 }).get(1)?.receipt).toBe("noSummary");
  expect(rows({ ...done, entries: done.entries?.slice(0, 1) }).get(1)?.receipt).toBe("noResult");
  expect(rows(tool("edit", { file_path: "a.json" }), answer("已保存")).get(2)?.paths).toEqual(["a.json"]);
  expect(rows(tool(), answer("交付文件：\x60final.md\x60")).get(2)).toEqual({ paths: ["final.md"] });
});

it.each([
  ["bash", 'cd /d/project && cp "temp/drafts/报告.md" "报告.md" && ls -la "报告.md"'],
  ["powershell", "Copy-Item -Force -LiteralPath 'temp/drafts/报告.md' -Destination '报告.md'"],
])("retains %s copy before a queued follow-up without splitting the SDK execution", (name, command) => {
  const copied = tool(name, { command });
  const next = { ...question, id: 4, text: "你咋了呀" };
  const snapshot = [question, copied, next, answer("文件在根目录。")];
  const result = buildChatPresentation(snapshot, false);
  expect(result.turnPresentations.get(1)).toBe(result.turnPresentations.get(3));
  expect(result.deliveries.get(1)).toEqual({ paths: ["报告.md"], receipt: "noSummary" });
  expect(rows(copied, next, { ...answer(""), turnOutcome: "cancelled" }).get(1)?.paths).toEqual(["报告.md"]);
});

it("restores a real empty stop without inventing a message or treating a truncated transcript as settled", () => {
  const records = [
    { type: "user", message: { content: "给我一个文件" } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "x", name: "write", input: { path: "data.json" } }], stopReason: "toolUse" } },
    { type: "toolResult", message: { toolCallId: "x", content: "ok" } },
  ];
  expect(buildChatPresentation(mapSessionMessages(records), false).deliveries.size).toBe(0);
  const history = mapSessionMessages([...records, { type: "assistant", message: { content: [], stopReason: "stop" } }]);
  const continued = mapSessionMessages([...records, { type: "assistant", message: {
    continuesInterruptedTurn: true, content: [], stopReason: "stop",
  } }]);
  expect(continued).toHaveLength(2);
  expect(continued[1]?.silentContinuation).toBe(true);
  expect(buildChatPresentation(continued, false).deliveries.get(1)).toEqual({ paths: ["data.json"] });
  expect(history).toHaveLength(2);
  expect(buildChatPresentation(history, false).deliveries.get(1)).toEqual({ paths: ["data.json"], receipt: "noSummary" });
});

it("keeps real files without fallback receipts only across a marked continuation", () => {
  const interrupted = { ...tool(), turnOutcome: "cancelled" as const };
  expect(rows(interrupted).size).toBe(0);
  const continuation = { ...answer(""), continuationOfTurnId: "2" };
  const resumed = rows(interrupted, continuation);
  expect(rows(interrupted, answer("")).size).toBe(0);
  expect(rows({ ...interrupted, entries: interrupted.entries?.slice(0, 1) }, continuation).size).toBe(0);
  expect(resumed.size).toBe(1);
  expect(resumed.get(2)).toEqual({ paths: ["temp/drafts/out.md"] });
  expect(rows(interrupted, { ...question, id: 4 }, answer("")).get(3)?.paths ?? []).toEqual([]);
});
