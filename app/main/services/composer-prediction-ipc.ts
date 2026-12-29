import { ipcMain } from "electron";
import { z } from "zod";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { predictionModelKey } from "../../shared/composer-prediction";
import type { ModelReference } from "../../shared/native-ai";
import { getNativeConfig } from "./native-config";
import type { TitleBackend } from "./session-title";
import type { AgentService } from "./agent-service";
import type { Store } from "./store";
import { predictionContext, predictNext } from "./composer-prediction";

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
  ipcMain.handle("agent:predict-next", async (event, input: unknown) => {
    const sender = event.sender;
    if (event.senderFrame !== sender.mainFrame || job || !sender.isFocused()) return "";
    const settings = store.getSettings();
    if (!settings.composerPredictions) return "";
    const { sessionId, predictionId, requestId, modelKey } = z.object({
      sessionId: z.string().min(1).max(256), predictionId: z.uuid(), requestId: z.uuid(), modelKey: z.string(),
    }).strict().parse(input);
    const choice = settings.composerPredictionModel;
    if (!modelKey || modelKey !== predictionModelKey(choice)) return "";
    const fixed = choice?.mode === "fixed" ? choice.target : undefined;
    const chat = agent.findActiveChat(sessionId);
    const ticket = chat?.prediction;
    if (!chat?.session || chat.sessionId !== sessionId || ticket?.id !== predictionId || ticket.expires < Date.now()) return "";
    chat.prediction = undefined;
    const session = chat.session;
    const turn = chat.abortController;
    const manager = session.sessionManager;
    const current = () => !sender.isDestroyed() && sender.isFocused() && agent.findActiveChat(sessionId) === chat
      && chat.session === session && chat.abortController === turn && !turn.signal.aborted
      && !chat.waitingForUser && !session.isCompacting && !agent.isSessionRunning(sessionId)
      && !agent.getChatQueue(sessionId).length && sameConversation(manager, ticket.leaf)
      && session.model?.id === ticket.model && session.model.provider === ticket.provider;
    if (!current()) return "";
    const controller = new AbortController();
    const abort = () => controller.abort();
    job = { owner: sender.id, id: requestId, controller };
    sender.once("destroyed", abort);
    try {
      const content = predictionContext(manager.buildSessionProjection().messages);
      const target = fixed ?? ticket;
      const backend = () => fixed ? fixedBackend(store, fixed) : agent.getSessionBackend(sessionId);
      return await predictNext(content, backend, model => {
        if (!current() || model.id !== target.model || model.provider !== target.provider) return false;
        const latest = store.getSettings();
        return latest.composerPredictions === true && predictionModelKey(latest.composerPredictionModel) === modelKey;
      }, controller, target.provider === ticket.provider);
    } finally {
      sender.removeListener("destroyed", abort);
      job = undefined;
    }
  });
}
