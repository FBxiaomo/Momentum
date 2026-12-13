import type { ContextComposition } from "../../../shared/context-composition";
import { estimateTokens } from "../memory/context-plan";

type ContextMessage = {
  role: string;
  customType?: string;
  summary?: string;
  content?: unknown;
};

export function estimateContextComposition(systemPrompt: string, messages: readonly ContextMessage[]): ContextComposition {
  const totals: ContextComposition = { rules: estimateTokens(systemPrompt), conversation: 0, toolResults: 0, memory: 0, summary: 0, images: 0 };
  for (const message of messages) {
    const bucket = message.customType === "momentum_memory" ? "memory"
      : message.role === "toolResult" ? "toolResults"
      : message.role === "compactionSummary" || message.role === "branchSummary" || message.role === "fileCheckpoint"
        ? "summary" : "conversation";
    if (message.summary) totals[bucket] += estimateTokens(message.summary);
    if (typeof message.content === "string") totals[bucket] += estimateTokens(message.content);
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block?.type === "image") { totals.images++; continue; }
      if (typeof block?.text === "string") totals[bucket] += estimateTokens(block.text);
      if (block?.type === "toolCall" && block.arguments) {
        totals.toolResults += estimateTokens(JSON.stringify(block.arguments));
      }
    }
  }
  return totals;
}
