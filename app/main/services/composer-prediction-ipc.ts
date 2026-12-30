import { ipcMain } from "electron";
import { z } from "zod";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { record, traceFor } from "./diagnostic-log";
import { isSafeSessionId } from "../../shared/session-id";
import { predictionUiEvents, type PredictionResult, predictionModelKey } from "../../shared/composer-prediction";
import type { ModelReference } from "../../shared/native-ai";
import { getNativeConfig } from "./native-config";
import type { TitleBackend } from "./session-title";
import type { AgentService } from "./agent-service";
import type { Store } from "./store";
import { predictionContext, runPrediction, type PredictionInput } from "./composer-prediction";
import { cancellable } from "./form-assist-service";

interface InFlightPrediction {
  controller: AbortController;
  result: Promise<PredictionResult>;
  expires: number;
  owners: Set<number>;
  subscribers: number;
}

// 自动命名、标签和用量条目也会移动叶节点。只有沿原分支追加的元数据可以忽略。
function sameConversation(manager: SessionManager, leaf: string): boolean {
  let id = manager.getLeafId();
  while (id && id !== leaf) {
    const entry = manager.getEntry(id);
    if (entry?.type !== "session_info" && entry?.type !== "label" && entry?.type !== "usage") return false;
    id = entry.parentId;
  }
  return id === leaf;
}

// 指定模型只查询运行时目录，不调用 setModel，也不借用默认模型兜底。
async function fixedBackend(store: Store, target: ModelReference): Promise<TitleBackend> {
  const config = await getNativeConfig(store);
  const revision = config.modelConfigRevision();
  const routeRevision = config.modelConfigRevision(false);
  const runtime = await config.getRuntime();
  const selected = runtime.getPhysicalModel(target.provider, target.model);
  const model = selected && runtime.hasConfiguredAuth(target.provider) ? selected : null;
  return {
    runtime, model,
    isCurrent: before => config.modelConfigRevision(before) === (before ? revision : routeRevision),
  };
}

export function registerPredictionIpc(agent: AgentService, store: Store): void {
  const jobs = new Map<string, { owner: number; cancel: () => void }>();
  const shared = new Map<string, InFlightPrediction>();
  ipcMain.handle("agent:cancel-prediction", (event, id: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame || typeof id !== "string") return;
    const job = jobs.get(id);
    if (job?.owner === event.sender.id) job.cancel();
  });
  const session = z.string().refine(isSafeSessionId);
  ipcMain.handle("agent:prediction-ui", (event, id: unknown, state: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    const parsed = z.enum(predictionUiEvents).safeParse(state);
    if (parsed.success && session.safeParse(id).success) {
      record(`prediction.${parsed.data}`, traceFor(String(id))?.trace);
    }
  });

  const common = z.object({ requestId: z.uuid(), modelKey: z.string().max(2048) });
  const auto = common.extend({ sessionId: session, predictionId: z.uuid() }).strict();
  const test = common.extend({ sessionId: session.optional() }).strict();
  async function predict(event: Electron.IpcMainInvokeEvent, request: z.infer<typeof auto> | z.infer<typeof test>): Promise<PredictionResult> {
    const { sessionId, requestId, modelKey } = request;
    const trace = sessionId ? traceFor(sessionId)?.trace : undefined;
    const skip = (outcome: PredictionResult["outcome"]): PredictionResult => {
      record(`prediction.${outcome}`, trace, 0);
      return { outcome, elapsedMs: 0, text: "" };
    };
    const sender = event.sender;
    if (!event.senderFrame || event.senderFrame !== sender.mainFrame || sender.isDestroyed()) return skip("skipped");
    const automatic = "predictionId" in request;
    if (!automatic && !sender.isFocused()) {
      record("prediction.background", trace);
      return { outcome: "skipped", text: "", elapsedMs: 0 };
    }
    if (jobs.has(requestId)) return skip("busy");
    const settings = store.getSettings();
    if (!settings.composerPredictions) {
      record("prediction.disabled", trace);
      return skip("skipped");
    }
    const choice = settings.composerPredictionModel;
    if (!modelKey || modelKey !== predictionModelKey(choice)) return skip("unavailable");
    // 同一轮可能广播给多个窗口。每个窗口只能领取一次，最后一个窗口离开才取消模型请求。
    async function subscribe(flight: InFlightPrediction): Promise<PredictionResult> {
      flight.owners.add(sender.id);
      flight.subscribers++;
      const local = new AbortController();
      const cancel = () => {
        if (local.signal.aborted) return;
        local.abort();
        if (--flight.subscribers === 0) flight.controller.abort();
      };
      jobs.set(requestId, { owner: sender.id, cancel });
      sender.once("destroyed", cancel);
      try {
        return await cancellable(flight.result, local.signal);
      } catch {
        if (local.signal.aborted) return { outcome: "cancelled", elapsedMs: 0, text: "" };
        return skip("failed");
      } finally {
        sender.removeListener("destroyed", cancel);
        jobs.delete(requestId);
      }
    }
    const key = automatic ? JSON.stringify([sessionId, request.predictionId, modelKey]) : undefined;
    const existing = key ? shared.get(key) : undefined;
    if (existing) {
      if (existing.owners.has(sender.id) || existing.controller.signal.aborted || existing.expires < Date.now()) return skip("stale");
      return subscribe(existing);
    }
    const fixed = choice?.mode === "fixed" ? choice.target : undefined;
    const controller = new AbortController();
    const abort = () => controller.abort();
    let expires = Infinity;
    let turnSignal: AbortSignal | undefined;
    try {
      let input: PredictionInput;
      let target: ModelReference | undefined = fixed;
      let sameTurn = () => true;
      let reserve = true;
      const current = () => {
        if ((!automatic && (sender.isDestroyed() || !sender.isFocused())) || !sameTurn()) return false;
        const latest = store.getSettings();
        return latest.composerPredictions === true && predictionModelKey(latest.composerPredictionModel) === modelKey;
      };
      if (automatic) {
        const id = request.sessionId;
        const chat = agent.findActiveChat(id);
        const ticket = chat?.prediction;
        if (!chat?.session || chat.sessionId !== id || ticket?.id !== request.predictionId || ticket.expires < Date.now()) return skip("stale");
        chat.prediction = undefined;
        expires = ticket.expires;
        const live = chat.session;
        const turn = chat.abortController;
        if (turn.signal.aborted) return skip("stale");
        turnSignal = turn.signal;
        turnSignal.addEventListener("abort", abort, { once: true });
        const manager = live.sessionManager;
        sameTurn = () => agent.findActiveChat(id) === chat && chat.session === live && chat.abortController === turn && !turn.signal.aborted
          && !chat.waitingForUser && !live.isCompacting && !agent.isSessionRunning(id)
          && !agent.getChatQueue(id).length && sameConversation(manager, ticket.leaf)
          && live.model?.id === ticket.model && live.model.provider === ticket.provider;
        target = fixed ?? ticket;
        reserve = target.provider === ticket.provider;
        input = {
          sessionId: id, promptDone: chat.promptDone,
          readContext: () => current() ? predictionContext(manager.buildSessionProjection().messages) : undefined,
        };
      } else {
        record("prediction.test", trace);
        if (!fixed && !sessionId) return skip("unavailable");
        // 手动测试不读取会话正文，也不占用该轮预测标识。
        input = "user: 帮我看看为什么点一次保存会生成两份文件。\nassistant: 已经修复了重复写入，还没跑回归测试。";
      }
      const backend = () => fixed ? fixedBackend(store, fixed) : agent.getSessionBackend(sessionId!);
      const result = runPrediction(input, backend, model => current()
        && (!target || (model.id === target.model && model.provider === target.provider)), controller, reserve, trace)
        .finally(() => {
          turnSignal?.removeEventListener("abort", abort);
          if (key) shared.delete(key);
        });
      const flight = { controller, result, expires, owners: new Set<number>(), subscribers: 0 };
      if (key) shared.set(key, flight);
      return subscribe(flight);
    } catch {
      turnSignal?.removeEventListener("abort", abort);
      return skip("failed");
    }
  }
  ipcMain.handle("agent:predict-next", async (event, input: unknown) => (await predict(event, auto.parse(input))).text);
  ipcMain.handle("agent:test-prediction", (event, input: unknown) => predict(event, test.parse(input)));
}
