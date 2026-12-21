import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { continuation } from "../../shared/continuation";
import { isEmptyReply } from "../../shared/empty-reply";

// Pi discards aborted assistant messages during provider conversion. Project only
// interrupted turns that the user explicitly resumed, including earlier resumes
// on later requests. Never rewrite the session tree or replay an unfinished call.
export function continuationContext(messages: AgentMessage[]): AgentMessage[] {
  const resumed = new Set<number>();
  let inside = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "custom" && message.customType === continuation.customType) inside = true;
    else if (message.role === "user") inside = false;
    else if (inside && (message.role === "assistant" || message.role === "toolResult")) resumed.add(i);
  }
  if (!resumed.size) return messages;

  const output: AgentMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (!resumed.has(i)) {
      output.push(message);
      continue;
    }
    if (message.role !== "assistant") continue; // orphan result
    // Legacy providers can mark a large reasoning-only draft as a normal stop.
    // Keep it in history, but resume from the preceding real results.
    if (message.stopReason === "error" || isEmptyReply(message)) continue;
    const results = new Map<string, Extract<AgentMessage, { role: "toolResult" }>>();
    while (messages[i + 1]?.role === "toolResult") {
      const result = messages[++i]!;
      if (result.role === "toolResult") results.set(result.toolCallId, result);
    }
    const paired: AgentMessage[] = [];
    const seen = new Set<string>();
    const aborted = message.stopReason === "aborted";
    const content = message.content.filter(block => {
      if (block.type !== "toolCall") return !aborted || block.type === "text";
      if (!block.id || !block.name || seen.has(block.id)) return false;
      seen.add(block.id);
      // Only project a missing result into the provider request. Never execute
      // the tool again or write a fabricated success into the session journal.
      paired.push(results.get(block.id) ?? {
        role: "toolResult", toolName: block.name, toolCallId: block.id,
        content: [{ type: "text", text: "[已由用户中断执行]" }], isError: true, timestamp: message.timestamp,
      });
      return true;
    });
    if (!content.length) continue;
    if (aborted || content.length !== message.content.length) {
      output.push({ ...message, content, errorMessage: undefined, stopReason: paired.length ? "toolUse" : "stop" });
    } else output.push(message);
    output.push(...paired);
  }
  return output;
}
