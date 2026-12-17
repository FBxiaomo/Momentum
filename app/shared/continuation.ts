/** Pi persists this instruction as a hidden custom entry, never as a user message. */
export const continuation = {
  customType: "momentum_continuation",
  display: false,
  details: { kind: "flow", synthetic: true, hidden: true },
  content: "请从刚才被打断的位置继续完成原任务，衔接已有内容，不要重复已完成的部分。沿用已有工具结果。若操作被打断且结果不明，先检查实际状态，再决定是否需要重试。",
} as const;

export interface ContinuationModel {
  model?: string;
  name?: string;
  provider?: string;
  thinkingLevel?: string;
}

export interface ContinuationModelChange {
  id: string;
  from: ContinuationModel;
  to: ContinuationModel;
}

export function readContinuationModelChange(value: unknown): ContinuationModelChange | undefined {
  if (!value || typeof value !== "object") return;
  const { id, from, to } = value as Partial<ContinuationModelChange>;
  const valid = (model: unknown): model is ContinuationModel => !!model && typeof model === "object"
    && ["model", "name", "provider", "thinkingLevel"].every(key => {
      const field = (model as Record<string, unknown>)[key];
      return field === undefined || typeof field === "string";
    });
  if (typeof id === "string" && valid(from) && valid(to) && to.model) return { id, from, to };
}

export type ContinuationPayload = Omit<typeof continuation, "content" | "details"> & {
  content: string;
  details: typeof continuation.details & { taskCheckpointId?: string; continuationOfTurnId?: string; modelChange?: ContinuationModelChange };
};

export function isHiddenMessage(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const message = value as { customType?: unknown; display?: unknown; hidden?: unknown; synthetic?: unknown; details?: { hidden?: unknown; synthetic?: unknown } };
  return message.customType === continuation.customType || message.hidden === true || message.synthetic === true
    || (typeof message.customType === "string" && message.display === false)
    || message.details?.hidden === true || message.details?.synthetic === true;
}

// Older versions sent these two localized templates as ordinary user turns.
// Match only the complete generated text and a real checkpoint-shaped ID.
const checkpointId = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const legacyTaskResume = new RegExp(
  "^(?:请调用 task，参数 resumeId 为 " + checkpointId + "，先核对已完成内容，继续未完成的阶段。"
  + "|Use task with resumeId " + checkpointId + "\\. Check the existing results before continuing the unfinished phase\\.)$",
);

export function isLegacyTaskResumePrompt(content: unknown): boolean {
  if (typeof content === "string") return legacyTaskResume.test(content);
  if (!Array.isArray(content) || content.some(block => block?.type !== "text" || typeof block.text !== "string")) return false;
  return legacyTaskResume.test(content.map(block => block.text).join(""));
}
