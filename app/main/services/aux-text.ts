import type { Api, AssistantMessage, Context, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { readPredictionModel, type PredictionModel } from "../../shared/composer-prediction";
import type { ModelReference } from "../../shared/native-ai";
import { cancellable } from "./form-assist-service";
import { getNativeConfig } from "./native-config";
import { requestScope } from "./request-scheduler";
import type { Store } from "./store";

/** 独立文本请求后端：真实模型（不注册虚拟模型）+ 判断配置期间是否变化。 */
export interface AuxBackend {
  runtime: Pick<ModelRuntime, "completeSimple">;
  model: Model<Api> | null;
  isCurrent: (beforeRequest: boolean) => boolean;
}

type AuxModel = NonNullable<AuxBackend["model"]>;

/** 「下一句预测」与自动命名共用的辅助模型选择。 */
export function auxModelChoice(store: Pick<Store, "getSettings">): PredictionModel {
  return readPredictionModel(store.getSettings().composerPredictionModel);
}

/** 显式关闭思考；模型不支持 off（thinkingLevelMap.off 为 null）时不传，避免 SDK 向上钳位成开启思考。 */
export function auxReasoning(model: AuxModel): SimpleStreamOptions["reasoning"] {
  if (model.reasoning && model.thinkingLevelMap?.off === null) return undefined;
  // SDK 适配层接受 "off"（clampedReasoning === "off" 时按未开启思考处理），但公开选项类型未包含它。
  return "off" as unknown as SimpleStreamOptions["reasoning"];
}

/** 指定模型只查询运行时目录，不调用 setModel，也不借用默认模型兜底。 */
export async function fixedAuxBackend(store: Store, target: ModelReference): Promise<AuxBackend> {
  const config = await getNativeConfig(store);
  const revision = config.modelConfigRevision();
  const routeRevision = config.modelConfigRevision(false);
  const runtime = await config.getRuntime();
  const selected = runtime.getPhysicalModel(target.provider, target.model);
  const model = selected && runtime.hasConfiguredAuth(target.provider) ? selected : null;
  return { runtime, model, isCurrent: before => config.modelConfigRevision(before) === (before ? revision : routeRevision) };
}

/** 自动命名使用的后端：固定辅助模型可用就用它，否则回退目标会话的模型。 */
export async function namingBackend(store: Store, sessionId: string,
  getSessionBackend: (id: string) => Promise<AuxBackend>): Promise<AuxBackend> {
  const choice = auxModelChoice(store);
  if (choice.mode === "fixed" && choice.target) {
    const fixed = await fixedAuxBackend(store, choice.target);
    if (fixed.model) return fixed;
  }
  return getSessionBackend(sessionId);
}

/** 辅助请求的输出预算：推理型模型即便关不掉思考，也要给正文留空间。 */
export function auxMaxTokens(model: AuxModel, base: number): number {
  if (!model.reasoning) return base;
  return Math.min(Math.max(base, 2048), model.maxTokens || 2048);
}

export interface AuxTextRequest {
  signal: AbortSignal;
  context: Context;
  maxTokens: number;
  priority: number;
  singleAttempt?: boolean;
  retryLimit?: number;
  reserveForegroundRpm?: boolean;
  maxRetries?: number;
  disableContinuation?: boolean;
  cacheRetention?: SimpleStreamOptions["cacheRetention"];
  onPayload?: (payload: unknown, model: AuxModel) => unknown;
  /** 请求前与真正外发前的过期判断；省略时只看后端 isCurrent(true)。返回 false 即视为过期。 */
  ensureCurrent?: (isCurrent: AuxBackend["isCurrent"]) => boolean;
  onDispatch?: () => void;
}

/** 一次性辅助文本请求的统一出口：关闭思考、按调用方给定预算与调度，发前复验模型/配置未变。 */
export async function dispatchAuxText(backend: AuxBackend, model: AuxModel, request: AuxTextRequest): Promise<AssistantMessage> {
  const { signal } = request;
  const beforeDispatch = () => {
    signal.throwIfAborted();
    if (request.ensureCurrent ? !request.ensureCurrent(backend.isCurrent) : !backend.isCurrent(true)) {
      throw new Error("Auxiliary model is no longer current");
    }
  };
  beforeDispatch();
  return await cancellable(requestScope.run({
    priority: request.priority, signal, singleAttempt: request.singleAttempt, retryLimit: request.retryLimit,
    reserveForegroundRpm: request.reserveForegroundRpm,
    beforeDispatch: () => { beforeDispatch(); request.onDispatch?.(); },
  }, () => backend.runtime.completeSimple(model, request.context, {
    signal, reasoning: auxReasoning(model), onPayload: request.onPayload, maxTokens: request.maxTokens,
    maxRetries: request.maxRetries, disableContinuation: request.disableContinuation, cacheRetention: request.cacheRetention,
  })), signal);
}
