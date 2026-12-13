import { expect, it } from "vitest";
import { estimateContextComposition } from "./context-composition";

it("accounts for rules, memory injection, tool responses and compacted content without counting image bytes", () => {
  const result = estimateContextComposition("rule", [
    { role: "user", content: [{ type: "image", data: "x".repeat(10000) }, { type: "text", text: "ask" }] },
    { role: "assistant", content: [{ type: "toolCall", arguments: { path: "a" } }] },
    { role: "toolResult", content: [{ type: "text", text: "result" }] },
    { role: "custom", customType: "momentum_memory", content: "memory" },
    { role: "compactionSummary", summary: "summary" },
  ]);
  expect(result).toEqual({ rules: 2, conversation: 1, toolResults: 6, memory: 2, summary: 3, images: 1 });
});
