import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { expect, it } from "vitest";
import { continuation } from "../../shared/continuation";
import { continuationContext } from "./continuation-context";

const marker: AgentMessage = { ...continuation, role: "custom", timestamp: 3 };
const result = (id: string): AgentMessage => ({
  role: "toolResult", toolName: "read", toolCallId: id, content: [fauxText("ok")], isError: false, timestamp: 2,
});
it("resumes an old thinking-only stop from the real tool result without replaying the draft", () => {
  const call = fauxAssistantMessage(fauxToolCall("read", { path: "a" }, { id: "a" }), { stopReason: "toolUse" });
  const draft = fauxAssistantMessage(fauxThinking("draft"), { stopReason: "stop" });
  const branch = [call, result("a"), draft, marker];
  expect(continuationContext(branch)).toEqual([call, result("a"), marker]);
  expect(branch[2]).toBe(draft);
});
it("pairs interrupted calls, retaining real results and visible aborted text without changing the branch", () => {
  const call = fauxToolCall("read", { path: "ok" }, { id: "done" });
  const partial = fauxToolCall("write", {}, { id: "partial" });
  const answer = fauxAssistantMessage([fauxThinking("private"), fauxText("half"), call, partial], { stopReason: "aborted" });
  const messages: AgentMessage[] = [answer, result("done"), result("duplicate"), result("done"), marker];
  const before = structuredClone(messages);
  expect(continuationContext(messages)).toEqual([
    expect.objectContaining({ stopReason: "toolUse", content: [fauxText("half"), call, partial] }), result("done"),
    expect.objectContaining({ role: "toolResult", toolName: "write", toolCallId: "partial", isError: true,
      content: [fauxText("[已由用户中断执行]")] }), marker,
  ]);
  expect(messages).toEqual(before);
});
it("leaves unrelated turns alone and pairs a tool-only interruption exactly once", () => {
  const first = fauxAssistantMessage("earlier", { stopReason: "aborted" });
  const normal: AgentMessage[] = [first, { role: "user", content: "new", timestamp: 1 }];
  expect(continuationContext(normal)).toBe(normal);
  const incomplete = fauxAssistantMessage(fauxToolCall("write", {}, { id: "pending" }), { stopReason: "toolUse" });
  expect(continuationContext([...normal, incomplete, marker])).toEqual([...normal, incomplete,
    expect.objectContaining({ role: "toolResult", toolCallId: "pending", isError: true }), marker]);
});
