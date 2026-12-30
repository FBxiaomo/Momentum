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
import { predictionContext, runPrediction } from "./composer-prediction";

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
  let job: { owner: number; id: string; controller: AbortController } | undefined;
  ipcMain.handle("agent:cancel-prediction", (event, id: unknown) => {
    if (event.senderFrame === event.sender.mainFrame && job && job.owner === event.sender.id && job.id === id) {
      job.controller.abort();
    }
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
    if (!event.senderFrame || event.senderFrame !== sender.mainFrame) return skip("skipped");
    if (!sender.isFocused()) {
      record("prediction.background", trace);
      return { outcome: "skipped", text: "", elapsedMs: 0 };
    }
    if (job) return skip("busy");
    const settings = store.getSettings();
    if (!settings.composerPredictions) {
      record("prediction.disabled", trace);
      return skip("skipped");
    }
    const choice = settings.composerPredictionModel;
    if (!modelKey || modelKey !== predictionModelKey(choice)) return skip("unavailable");
    const fixed = choice?.mode === "fixed" ? choice.target : undefined;
    const controller = new AbortController();
    const abort = () => controller.abort();
    job = { owner: sender.id, id: requestId, controller };
    sender.once("destroyed", abort);
    try {
      let content: string;
      let target: ModelReference | undefined = fixed;
      let sameTurn = () => true;
      let reserve = true;
      if ("predictionId" in request) {
        const id = request.sessionId;
        const chat = agent.findActiveChat(id);
        const ticket = chat?.prediction;
        if (!chat?.session || chat.sessionId !== id || ticket?.id !== request.predictionId || ticket.expires < Date.now()) return skip("stale");
        chat.prediction = undefined;
        const live = chat.session;
        const turn = chat.abortController;
        const manager = live.sessionManager;
        sameTurn = () => agent.findActiveChat(id) === chat && chat.session === live && chat.abortController === turn && !turn.signal.aborted
          && !chat.waitingForUser && !live.isCompacting && !agent.isSessionRunning(id)
          && !agent.getChatQueue(id).length && sameConversation(manager, ticket.leaf)
          && live.model?.id === ticket.model && live.model.provider === ticket.provider;
        if (!sameTurn()) return skip("stale");
        target = fixed ?? ticket;
        reserve = target.provider === ticket.provider;
        content = predictionContext(manager.buildSessionProjection().messages);
      } else {
        record("prediction.test", trace);
        if (!fixed && !sessionId) return skip("unavailable");
        // 手动测试不读取会话正文，也不占用该轮预测标识。
        content = "user: 帮我看看为什么点一次保存会生成两份文件。\nassistant: 已经修复了重复写入，还没跑回归测试。";
      }
      const backend = () => fixed ? fixedBackend(store, fixed) : agent.getSessionBackend(sessionId!);
      return await runPrediction(content, backend, model => {
        if (sender.isDestroyed() || !sender.isFocused() || !sameTurn()) return false;
        if (target && (model.id !== target.model || model.provider !== target.provider)) return false;
        const latest = store.getSettings();
        return latest.composerPredictions === true && predictionModelKey(latest.composerPredictionModel) === modelKey;
      }, controller, reserve, trace);
    } catch {
      return skip("failed");
    } finally {
      sender.removeListener("destroyed", abort);
      job = undefined;
    }
  }
  ipcMain.handle("agent:predict-next", async (event, input: unknown) => (await predict(event, auto.parse(input))).text);
  ipcMain.handle("agent:test-prediction", (event, input: unknown) => predict(event, test.parse(input)));
}
