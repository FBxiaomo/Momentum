import { z } from "zod";

export const predictionModelSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("session") }).strict(),
  z.object({
    mode: z.literal("fixed"),
    target: z.object({
      provider: z.string().trim().min(1).max(256),
      model: z.string().trim().min(1).max(512),
    }).strict().optional(),
  }).strict(),
]);

export type PredictionModel = z.infer<typeof predictionModelSchema>;
export interface PredictionSettings {
  composerPredictions: boolean;
  composerPredictionModel: PredictionModel;
}
export const PREDICTION_TIMEOUT_MS = 10_000;
export const predictionUiEvents = ["draft", "queued", "waiting", "attachment", "disabled", "shown", "accepted", "dismissed", "background", "blocked", "hidden", "changed", "ipcFailed"] as const;
export type PredictionUiEvent = typeof predictionUiEvents[number];
export type PredictionOutcome = "ready" | "timeout" | "cancelled" | "filtered" | "empty" | "unavailable" | "busy" | "failed" | "stale" | "limit" | "skipped";
export interface PredictionResult {
  outcome: PredictionOutcome;
  text: string;
  elapsedMs: number;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
}
export interface PredictionTestRequest {
  requestId: string;
  modelKey: string;
  sessionId?: string;
}
export interface PredictionRequest {
  requestId: string;
  sessionId: string;
  predictionId: string;
  modelKey: string;
}

// 仅旧配置缺省时跟随会话。指定模型的记录损坏时暂停，不把摘录转发到其它模型。
export function readPredictionModel(value: unknown): PredictionModel {
  if (value === undefined) return { mode: "session" };
  const parsed = predictionModelSchema.safeParse(value);
  return parsed.success ? parsed.data : { mode: "fixed" };
}

// 渲染进程只声明它看到的选择。真正发给哪个模型由主进程从持久化设置决定。
export function predictionModelKey(choice: PredictionModel = { mode: "session" }): string {
  if (choice.mode === "session") return "session";
  return choice.target ? JSON.stringify([choice.target.provider, choice.target.model]) : "";
}
