import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ContextProjectionStats } from "../../shared/context-composition";
import { continuationContext } from "./continuation-context";
import { foldableTools, foldEarlyContext, workingWindow } from "./early-context";

type ToolResult = Extract<AgentMessage, { role: "toolResult" }>;
type ContextModel = Pick<Model<Api>, "contextWindow" | "inputLimits">;

// Encoded bytes, independent of vision token costs. A declared smaller request
// limit leaves room for tools, instructions, messages and user attachments.
const READ_IMAGE_BATCH = 1024 * 1024;
const IMAGE_NOTE = "[Earlier file image omitted. Use read with the original path if needed. The file may have changed.]";
const TEXT_NOTE = "\n[… tool output shortened for context. Use a narrower query or a range to inspect omitted text …]\n";

// Only a successful read with a corresponding file path can be reconstructed.
// Leave other images to the aggregate request budget.
function oldReadImages(messages: AgentMessage[], budget: number): Set<number> {
  const paths = new Set<string>();
  const candidates: { index: number; bytes: number }[] = [];
  const omitted = new Set<number>();
  let lastStop = 0, batchEnd = 0, batchBytes = 0, pendingBytes = 0, cursor = 0;
  const checkpoint = (end: number) => {
    // Reconstruct the same batch boundaries on resume. Already omitted images
    // must not cause every subsequent small read to invalidate the prefix.
    if (pendingBytes < budget) return;
    while (cursor < candidates.length && candidates[cursor].index < end) {
      const { index, bytes } = candidates[cursor++];
      omitted.add(index);
      pendingBytes -= bytes;
    }
  };
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "assistant") {
      const calls = message.content.filter(block => block.type === "toolCall");
      for (const call of calls) {
        if (message.stopReason === "toolUse" && call.name.toLowerCase() === "read" &&
            typeof call.arguments?.path === "string" && call.arguments.path.trim()) {
          paths.add(call.id);
        } else paths.delete(call.id);
      }
      if (message.stopReason === "stop" && !calls.length) {
        checkpoint(lastStop);
        lastStop = batchEnd = i + 1;
        batchBytes = 0;
      } else if (message.stopReason === "toolUse" && calls.length && batchBytes >= budget) {
        // A long uninterrupted tool loop needs checkpoints too. Keep the last
        // complete batch and every result the model has yet to see.
        checkpoint(batchEnd);
        batchEnd = i;
        batchBytes = 0;
      }
    } else if (message.role === "toolResult" && paths.delete(message.toolCallId) &&
        !message.isError && message.toolName.toLowerCase() === "read") {
      let bytes = 0;
      for (const block of message.content) if (block.type === "image") bytes += block.data.length;
      if (bytes > IMAGE_NOTE.length) {
        candidates.push({ index: i, bytes });
        pendingBytes += bytes;
        batchBytes += bytes;
      }
    }
  }
  return omitted;
}

// Count multi-byte scripts conservatively and avoid splitting a surrogate pair.
// Budget is shared by all unsigned text blocks of the same result.
function limitToolText(message: ToolResult, byteBudget: number): ToolResult {
  if (!foldableTools.has(message.toolName.toLowerCase())) return message;
  let bytes = 0;
  for (const block of message.content) {
    if (block.type === "text" && !block.textSignature) bytes += Buffer.byteLength(block.text);
  }
  if (bytes <= byteBudget) return message;
  const available = Math.max(0, byteBudget - Buffer.byteLength(TEXT_NOTE));
  const head = Math.floor(available * 0.6), tailStart = bytes - (available - head);
  let offset = 0, marked = false;
  const content: ToolResult["content"] = [];
  for (const block of message.content) {
    if (block.type !== "text" || block.textSignature) { content.push(block); continue; }
    const start = offset;
    offset += Buffer.byteLength(block.text);
    if (offset <= head || start >= tailStart) { content.push(block); continue; }
    let text = "";
    if (start < head || offset > tailStart) {
      const data = Buffer.from(block.text);
      let left = Math.max(0, head - start), right = Math.min(data.length, tailStart - start);
      while (left > 0 && (data[left] & 0xc0) === 0x80) left--;
      while (right < data.length && (data[right] & 0xc0) === 0x80) right++;
      text = data.toString("utf8", 0, left) + (marked ? "" : TEXT_NOTE) + data.toString("utf8", right);
    } else if (!marked) text = TEXT_NOTE;
    if (text) content.push({ ...block, text });
    marked = true;
  }
  return { ...message, content };
}

function toolBytes(message: ToolResult): number {
  return message.content.reduce((bytes, block) => bytes +
    (block.type === "image" ? block.data.length : Buffer.byteLength(block.text)), 0);
}

// Apply a second byte budget after recoverable reads have been folded. Keep
// the latest user input and tool results the assistant hasn't seen yet.
function budgetHistoryImages(messages: AgentMessage[], budget: number, stats: ContextProjectionStats) {
  let total = 0, lastUser = -1, lastAssistant = -1;
  const candidates: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "assistant") lastAssistant = i;
    if (message.role === "user") lastUser = i;
    if (message.role !== "user" && message.role !== "toolResult") continue;
    if (typeof message.content === "string") continue;
    let bytes = 0;
    for (const block of message.content) if (block.type === "image") bytes += block.data.length;
    total += bytes;
    if (bytes) candidates.push(i);
  }
  let result = messages;
  const note = "[Older image omitted for request size. Reopen the original path if available.]";
  for (const i of candidates) {
    if (total <= budget) break;
    const message = messages[i];
    if (i >= lastAssistant || i === lastUser || (message.role !== "user" && message.role !== "toolResult")
        || typeof message.content === "string") continue;
    const content = message.content.map(block => {
      if (block.type !== "image" || total <= budget || block.data.length <= note.length) return block;
      total -= block.data.length;
      stats.foldedImages++;
      if (message.role === "toolResult") stats.toolBytesSaved += block.data.length - note.length;
      return { type: "text" as const, text: note };
    });
    if (result === messages) result = messages.slice();
    result[i] = { ...message, content };
  }
  return result;
}

/** Build a request-only view. Session entries, UI, undo and tool execution keep the originals. */
export function projectModelContext(
  input: AgentMessage[], model: ContextModel | undefined, estimate: (message: AgentMessage) => number,
): { messages: AgentMessage[]; stats: ContextProjectionStats } {
  const history = continuationContext(input);
  const window = model?.contextWindow;
  const folded = foldEarlyContext(history, window, estimate);
  const limit = model?.inputLimits?.maxRequestBytes;
  const requestShare = limit && limit > 0 ? Math.floor(limit / 2) : Infinity;
  const images = oldReadImages(history, Math.min(READ_IMAGE_BATCH, requestShare));
  // Roughly one eighth of the working window for a single result at 4 bytes/token.
  const textBudget = Math.max(1024, Math.floor(Math.min(requestShare,
    window && window > 0 ? workingWindow(window) / 2 : Infinity)));
  const stats: ContextProjectionStats = { foldedImages: 0, foldedToolResults: 0, toolBytesSaved: 0 };
  let messages = folded;
  for (let i = 0; i < folded.length; i++) {
    const message = folded[i], original = history[i];
    if (message.role !== "toolResult" || original.role !== "toolResult") continue;
    let next = limitToolText(message, textBudget);
    if (images.has(i)) {
      next = { ...next, content: next.content.map(block => {
        if (block.type !== "image") return block;
        stats.foldedImages++;
        return { type: "text", text: IMAGE_NOTE };
      }) };
    }
    if (next === original) continue;
    stats.foldedToolResults++;
    stats.toolBytesSaved += Math.max(0, toolBytes(original) - toolBytes(next));
    if (next !== message) {
      if (messages === folded) messages = folded.slice();
      messages[i] = next;
    }
  }
  const imageBudget = Math.min(16 * 1024 * 1024, Math.floor(requestShare * 1.5));
  return { messages: budgetHistoryImages(messages, imageBudget, stats), stats };
}
