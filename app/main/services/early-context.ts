import type { AgentMessage } from "@earendil-works/pi-agent-core";

export const foldableTools = new Set(["read", "powershell", "bash", "grep", "find", "ls"]);

// A soft working set, independent of the model's actual input and output limits.
export const workingWindow = (window: number) => Math.min(window, Math.sqrt(window * 128000));

// Pi estimates four UTF-16 code units per token. Account for multi-byte text
// (especially CJK) without serializing the entire conversation.
function extraTokens(text: string): number {
  return Math.ceil((Buffer.byteLength(text) - text.length) / 3);
}

function textAdjustment(message: AgentMessage): number {
  if (!("content" in message)) return 0;
  if (typeof message.content === "string") return extraTokens(message.content);
  if (!Array.isArray(message.content)) return 0;
  let extra = 0;
  for (const block of message.content) {
    if (block.type === "text") extra += extraTokens(block.text);
    if (block.type === "thinking") extra += extraTokens(block.thinking);
  }
  return extra;
}

function excerpt(text: string, error: boolean): string {
  const head = error ? 768 : 384;
  const tail = 256;
  if (text.length <= head + tail + 128) return text;
  // Keep surrogate pairs intact at both cuts.
  const left = /[\uD800-\uDBFF]/.test(text[head - 1]) ? head - 1 : head;
  const right = text.length - tail + (/[\uDC00-\uDFFF]/.test(text[text.length - tail]) ? 1 : 0);
  return text.slice(0, left) + "\n[… earlier tool output folded …]\n" + text.slice(right);
}

// Reconstruct the same batches from the transcript on resume. Only the model-facing
// projection changes. Never remove a message, call, signature, or tool result.
export function foldEarlyContext(
  messages: AgentMessage[], window: number | undefined, estimate: (message: AgentMessage) => number,
): AgentMessage[] {
  if (!window || !Number.isFinite(window) || window <= 0) return messages;
  let projected: AgentMessage[] | undefined;
  let tokens = 0;
  // Scale sublinearly above 128k so a 1M model needn't wait for 450k tokens.
  const threshold = 0.45 * workingWindow(window);
  const tokensOf = (message: AgentMessage) => estimate(message) + textAdjustment(message);
  let lastStop = 0;
  let eligibleEnd = 0;
  let cursor = 0;
  let batchTokens = 0;
  let batchResults = 0;
  let batchEnd = 0;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    const cost = tokensOf(message);
    tokens += cost;
    if (message.role === "toolResult" && foldableTools.has(message.toolName.toLowerCase())) {
      batchTokens += cost;
      batchResults++;
    }
    // A single user turn can run for hours without a stop. Only advance at a
    // subsequent tool invocation, retaining the most recent complete batch.
    // Derive cut points from the prefix, never from a sliding last-N window.
    if (message.role === "assistant" && message.stopReason === "toolUse" &&
        batchResults >= 2 && batchTokens >= threshold / 3) {
      eligibleEnd = Math.max(eligibleEnd, batchEnd);
      batchEnd = i;
      batchTokens = batchResults = 0;
    }
    if (message.role === "assistant" && message.stopReason === "stop" &&
        !message.content.some(block => block.type === "toolCall")) {
      eligibleEnd = Math.max(eligibleEnd, lastStop);
      lastStop = i + 1;
      batchTokens = batchResults = 0;
      batchEnd = lastStop;
    }
    if (tokens < threshold || eligibleEnd <= cursor) continue;

    // Work backwards so an identical later read supplies the retained excerpt.
    const reads = new Set<string>();
    for (let j = eligibleEnd - 1; j >= cursor; j--) {
      const original = messages[j];
      let next: AgentMessage;
      if (original.role === "toolResult" && foldableTools.has(original.toolName.toLowerCase())) {
        const content = original.content.map(block => {
          if (block.type !== "text" || block.textSignature) return block;
          let text = excerpt(block.text, original.isError);
          if (original.toolName.toLowerCase() === "read" && !original.isError && block.text.length > 128) {
            if (reads.has(block.text)) text = "[Identical read output repeated later in this history batch.]";
            reads.add(block.text);
          }
          return text === block.text ? block : { ...block, text };
        });
        if (content.every((block, index) => block === original.content[index])) continue;
        next = { ...original, content };
      } else if (original.role === "assistant") {
        const content = original.content.filter(block =>
          block.type !== "thinking" || block.redacted || block.thinkingSignature !== undefined);
        if (!content.length || content.length === original.content.length) continue;
        next = { ...original, content };
      } else continue;
      projected ??= messages.slice();
      projected[j] = next;
      tokens -= tokensOf(original) - tokensOf(next);
    }
    cursor = eligibleEnd;
  }
  return projected ?? messages;
}
