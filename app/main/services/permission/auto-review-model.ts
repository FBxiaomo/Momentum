/**
 * 自动审查的默认模型执行器。
 *
 * 复用 Momentum 自己的模型运行时（`getModelRuntime` / `getActiveModel`），因此审查自动继承
 * 当前供应商、Base URL、代理与凭据解析——不需要额外的 API Key 配置。
 *
 * 刻意不做的事：
 * - 不建 AgentSession（审查只判定、不执行工具，建会话等于给它一套工具面和沙盒预热开销）；
 * - 不流式输出（审查只要一次结构化结论，收集完再解析）。
 */
import type { Model } from "@earendil-works/pi-ai";
import { getActiveModel, getModelRuntime } from "../pi-init";
import { Store } from "../store";
import { REVIEW_TIMEOUT_MS, type ReviewExecutor } from "./auto-review";

/** 从模型回复里取纯文本。回复由内容块组成，审查只要文本块。 */
function textOf(message: { content?: unknown }): string {
  const blocks = message.content;
  if (typeof blocks === "string") return blocks;
  if (!Array.isArray(blocks)) return "";
  return blocks
    .map(block => {
      const item = block as { type?: string; text?: string };
      return item.type === "text" && typeof item.text === "string" ? item.text : "";
    })
    .join("\n");
}

export function createReviewExecutor(store: Store = new Store()): ReviewExecutor {
  return async (prompt, signal) => {
    const model = await getActiveModel(store) as Model<string> | null;
    if (!model) throw new Error("没有可用的默认模型，无法执行自动审查");
    const runtime = await getModelRuntime(store);
    // 审查提示词是一轮独立对话：只喂用户消息，不带任何历史与会话工具。
    // 类型上 TranscriptContext 由 SDK 自行归一，这里按它的公开形状构造。
    const context = {
      messages: [{
        role: "user" as const,
        content: [{ type: "text" as const, text: prompt }],
        timestamp: Date.now(),
      }],
    } as unknown as Parameters<typeof runtime.streamSimple>[1];
    const stream = runtime.streamSimple(model, context, { signal });
    // 执行器自身也兜一道超时：主服务已有定时器，这里防的是 stream 在 abort 后不立即结算。
    const result = await Promise.race([
      stream.result(),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error(`审查请求超过 ${REVIEW_TIMEOUT_MS}ms 未返回`)), REVIEW_TIMEOUT_MS + 2_000);
        signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("审查请求已中止")); }, { once: true });
      }),
    ]);
    return textOf(result as { content?: unknown });
  };
}
