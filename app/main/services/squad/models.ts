import { createHash } from "node:crypto";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { SquadMember, SquadModel, SquadTeam, SquadUsage } from "../../../shared/squad-team";
import { requestScope } from "../request-scheduler";
import { AUTO_MODEL_ID } from "../../../shared/native-ai";

type Runtime = Pick<ModelRuntime, "getModels" | "getPhysicalModel" | "hasConfiguredAuth" | "isUsingSubscription" | "streamSimple">;
export interface SquadBackend {
  runtime: Runtime;
  current(): boolean;
}
export interface SquadInput { system: string; body: string; limit: number }
export interface SquadReply { message: AssistantMessage; usage: SquadUsage }

function priced(model: Model<Api>, subscription: boolean) {
  return !subscription && [model.cost, ...model.cost.tiers ?? []].every(rate =>
    [rate.input, rate.output].every(value => Number.isFinite(value) && value > 0) &&
    [rate.cacheRead, rate.cacheWrite].every(value => Number.isFinite(value) && value >= 0));
}
function publicModel(runtime: Runtime, model: Model<Api>): SquadModel | undefined {
  if (model.api === "pi-virtual" || model.id === AUTO_MODEL_ID || !runtime.hasConfiguredAuth(model.provider) ||
    !model.input.includes("text") || !URL.canParse(model.baseUrl)) return;
  const url = new URL(model.baseUrl);
  if (!["https:", "http:"].includes(url.protocol)) return;
  const route = createHash("sha256").update(JSON.stringify([model.provider, model.id, model.api,
    model.baseUrl, model.cost, runtime.isUsingSubscription(model.provider)])).digest("hex");
  // 自定义网关可能把凭据放在查询参数或路径中，渲染端只能看到主机名。
  return { provider: model.provider, model: model.id, modelName: model.name?.trim() || model.id,
    route, host: url.host, priced: priced(model, runtime.isUsingSubscription(model.provider)) };
}
export function squadCatalog(runtime: Runtime): SquadModel[] {
  return runtime.getModels().flatMap(model => publicModel(runtime, model) ?? []);
}
export function physical(runtime: Runtime, member: SquadMember) {
  const model = runtime.getPhysicalModel(member.provider, member.model);
  if (!model || model.provider !== member.provider || model.id !== member.model ||
    publicModel(runtime, model)?.route !== member.route) throw Error("SQUAD_MODEL");
  return model;
}
export function validateTeam(runtime: Runtime, team: SquadTeam) {
  const models = team.members.map(member => {
    const model = physical(runtime, member);
    if ((member.budget.usd !== null || team.budget.usd !== null) && !priced(model, runtime.isUsingSubscription(model.provider))) {
      throw Error("SQUAD_UNPRICED");
    }
    return model;
  });
  if (models.slice(1).some(model => model.provider === models[0].provider ||
    new URL(model.baseUrl).host === new URL(models[0].baseUrl).host)) throw Error("SQUAD_DISTINCT");
}

export function inputBytes(input: SquadInput) {
  return Buffer.byteLength(input.system) + Buffer.byteLength(input.body) + 192;
}

// 以 UTF-8 字节数及消息封装余量预留，结算使用 SDK 回报。目录价格是估算，不代替供应商账单。
export function reserveUsage(runtime: Runtime, model: Model<Api>, input: SquadInput): SquadUsage {
  const size = inputBytes(input);
  const output = Math.min(input.limit, model.maxTokens || input.limit, model.contextWindow - size);
  if (output < 1) throw Error("SQUAD_CONTEXT");
  const rates = [model.cost, ...model.cost.tiers ?? []];
  const usd = priced(model, runtime.isUsingSubscription(model.provider))
    ? Math.max(...rates.map(rate => (Math.max(rate.input, rate.cacheRead, rate.cacheWrite) * size + rate.output * output) / 1e6))
    : null;
  return { input: size, output, cached: 0, usd, estimated: true };
}

export async function invokeSquad(backend: SquadBackend, member: SquadMember, input: SquadInput, reservation: SquadUsage,
  signal: AbortSignal, guard: () => void): Promise<SquadReply> {
  const { runtime } = backend;
  const model = physical(runtime, member);
  let routeChanged = false;
  const beforeDispatch = () => {
    signal.throwIfAborted();
    if (!backend.current()) { routeChanged = true; throw Error("SQUAD_MODEL"); }
    guard();
  };
  beforeDispatch();
  // 该接口不接入 AgentSession，不携带工具、项目路径、工作区记忆或历史会话。
  const stream = requestScope.run({ priority: 2, signal, singleAttempt: true, beforeDispatch }, () =>
    runtime.streamSimple(model, {
      systemPrompt: input.system,
      messages: [{ role: "user", content: input.body, timestamp: Date.now() }],
    }, { signal, maxTokens: reservation.output, maxRetries: 0, disableContinuation: true }));
  for await (const _event of stream) signal.throwIfAborted();
  if (routeChanged) throw Error("SQUAD_MODEL");
  const message = await stream.result();
  return { message, usage: replyUsage(message, reservation) };
}

export function replyUsage(message: AssistantMessage, reservation: SquadUsage): SquadUsage {
  const usage = message.usage;
  const reported = usage && [usage.input, usage.output, usage.cacheWrite, usage.cacheRead].every(value =>
    Number.isSafeInteger(value) && value >= 0) && (usage.input + usage.cacheRead + usage.cacheWrite) > 0 && usage.output > 0;
  const usd = usage?.cost?.total;
  return reported ? {
    input: usage.input, output: usage.output, cached: usage.cacheRead + usage.cacheWrite, estimated: false,
    usd: reservation.usd !== null && Number.isFinite(usd) && usd > 0 ? usd : null,
  } : reservation;
}
