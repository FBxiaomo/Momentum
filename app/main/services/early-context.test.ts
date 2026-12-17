import { expect, it } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { estimateTokens } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { foldEarlyContext } from "./early-context";

function pair(name: string, id: string, text: string, isError = false): AgentMessage[] {
  return [
    fauxAssistantMessage(fauxToolCall(name, { path: "a.ts" }, { id }), { stopReason: "toolUse" }),
    { role: "toolResult", toolName: name, toolCallId: id, content: [fauxText(text)], isError, timestamp: 1 },
  ];
}
const user = (content: string): AgentMessage => ({ role: "user", content, timestamp: 1 });
const size = (messages: AgentMessage[]) => messages.reduce((sum, message) => sum + estimateTokens(message), 0);
const project = (messages: AgentMessage[], window = 128000) => foldEarlyContext(messages, window, estimateTokens);

it("uses the current model window and preserves a byte-stable prefix across batches", () => {
  const prefix: AgentMessage[] = [
    { role: "system", content: "rules", sections: { project: "same" }, timestamp: 1 },
    user("never publish"), fauxAssistantMessage("agreed"), user("inspect"),
  ];
  const messages = [...prefix, ...pair("read", "a", "x".repeat(240000)), fauxAssistantMessage("decision"),
    user("modify"), ...pair("edit", "b", "new diff".repeat(2000)), fauxAssistantMessage("finished"), user("continue")];
  expect(project(messages, 1000000)).toBe(messages);
  expect(project(messages, 0)).toBe(messages);
  const folded = project(messages);
  expect(size(folded)).toBeLessThan(size(messages) / 5);
  expect(JSON.stringify(folded.slice(0, 5))).toEqual(JSON.stringify(messages.slice(0, 5)));
  expect(project([...messages, ...pair("read", "c", "new".repeat(2000))]).slice(0, messages.length)).toEqual(folded);
  expect(project(structuredClone(messages))).toEqual(folded);
});

it("keeps signatures, decisions, edits, current calls and the last completed turn intact", () => {
  const text = "a".repeat(383) + "🚀" + "z".repeat(40000) + "🚀" + "y".repeat(255);
  const messages: AgentMessage[] = [
    user("original"), ...pair("Read", "1", text), ...pair("read", "2", text),
    ...pair("PowerShell", "3", "failure" + "x".repeat(24000) + "exit 1", true),
    ...pair("write", "4", text), ...pair("edit", "5", text),
    fauxAssistantMessage([fauxThinking("stale"), { ...fauxThinking("secure"), thinkingSignature: "sig" },
      { ...fauxThinking("hidden"), redacted: true }, fauxText("keep decision")]),
    user("last"), ...pair("read", "6", text), fauxAssistantMessage("done"),
    user("active"), ...pair("powershell", "7", text), user("steer"), ...pair("read", "8", text),
  ];
  const original = structuredClone(messages);
  const result = project(messages, 32000);
  expect(messages).toEqual(original);
  expect(result).toHaveLength(messages.length);
  expect(JSON.stringify(result[2])).toContain("Identical read");
  expect(JSON.stringify(result[4])).not.toMatch(/\\u[dD][89a-fA-F]/);
  expect(result[6]).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/^failure.*folded.*exit 1$/s) }] });
  expect(result.slice(7, 11)).toEqual(messages.slice(7, 11));
  expect(result[11]).toMatchObject({ content: [{ thinkingSignature: "sig" }, { redacted: true }, { text: "keep decision" }] });
  expect(result.slice(12)).toEqual(messages.slice(12));
  expect(project(messages.slice(0, 11), 32000)).toEqual(messages.slice(0, 11));
});

it("retains unresolved calls and interrupted work across a user continuation", () => {
  const partial = [...pair("read", "open", "x".repeat(60000)), fauxAssistantMessage("", { stopReason: "aborted" }),
    user("retry"), ...pair("read", "pending", "unused").slice(0, 1)];
  expect(project(partial, 8192)).toBe(partial);
});

it("folds before 200k on a million-token model without imposing a fixed ceiling", () => {
  const history = [user("inspect"), ...pair("read", "large", "x".repeat(720000)), fauxAssistantMessage("done"),
    user("next"), fauxAssistantMessage("done"), user("continue")];
  expect(project(history, 1000000)).not.toBe(history);
  expect(project(history, 2000000)).toBe(history);
});

it.each(["汉".repeat(100000), "a".repeat(250000)])("releases a large read as soon as it ages out of the protected turn %#", text => {
  const messages = [user("inspect"), ...pair("read", "small", "b".repeat(3000)), fauxAssistantMessage("first"),
    user("inspect again"), ...pair("read", "large", text), fauxAssistantMessage("second"), user("continue")];
  expect(project(messages)[6]).toBe(messages[6]);
  const current = [...messages, fauxAssistantMessage("third"), user("now")];
  expect(size(project(current))).toBeLessThan(size(current) / 10);
});
