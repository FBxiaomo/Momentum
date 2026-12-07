
import { AUTO_MODEL_ID } from "../../../shared/native-ai";
import { resolveThinkingLevel } from "../../../shared/thinking-levels";
import type { Model } from "@earendil-works/pi-ai";
import { broadcast } from "../ipc-broadcast";
import { getNativeConfig } from "../native-config";
import { getActiveModel } from "../pi-init";
import { writeCache } from "../session-cache";
import type { Store } from "../store";
import type { ActiveChat } from "./session-types";

export interface AgentModelHost {
  findActiveChat(sessionId: string): ActiveChat | undefined;
  getActiveChats(): Iterable<ActiveChat>;
  isPromptActive(sessionId: string): boolean;
  deferRefresh(): void;
  frontActivity(): void;
}

export class ModelController {
  constructor(private store: Store, private host: AgentModelHost) {}

  /**
   * 解析会话要用的模型对象。
   *
   * **供应商恒由全局当前供应商决定**；`preferredModel` 只表达「这个会话用哪个模型」。
   * 模型在当前供应商下解析不到时退回它的默认模型——绝不跨供应商回落。
   */
  async getModel(preferredModel?: string): Promise<Model<any> | null> {
    const providers = this.store.getSettings().apiProviders;
    const current = providers?.current ?? undefined;
    const currentModel = current ? providers?.configs?.[current]?.model : undefined;
    if (preferredModel) {
      const m = await this.resolveModelByName(preferredModel, current);
      if (m) return m;
      if (current && currentModel) {
        const fallback = await this.resolveModelByName(currentModel, current);
        if (fallback) {
          console.warn(`[agent] 模型 ${preferredModel} 在当前供应商 ${current} 下不可用，回落到默认模型 ${currentModel}`);
          return fallback;
        }
      }
    }
    return getActiveModel(this.store) ?? null;
  }

  /** 按模型名（可选指定供应商）解析运行时 Model 对象；找不到返回 null（不触发运行时重建） */
  private async resolveModelByName(modelName: string, providerId?: string): Promise<Model<any> | null> {
    const { getModelRuntime } = await import("../pi-init");
    const runtime = await getModelRuntime(this.store);
    const providers = this.store.getSettings().apiProviders;
    const activeId = providerId ? (await getNativeConfig(this.store)).resolveProviderId(providerId) : providers?.current;
    const activeCfg = activeId ? providers?.configs?.[activeId] : undefined;
    if (!activeCfg || !activeId) return null;
    const provider = activeId;
    return (runtime.getModel(provider, modelName) as Model<any>) ?? null;
  }

  /** 会话热切模型并广播前端（手动切换与 skill model 字段共用收口） */
  private async applySessionModel(chat: ActiveChat, model: Model<any>, modelName: string): Promise<void> {
    await chat.session!.setModel(model as any);
    this.host.frontActivity();
    chat.currentModel = modelName;
    chat.provider = model.provider;
    writeCache(chat.sessionId, { model: modelName });
    broadcast("agent:model-changed", { sessionId: chat.sessionId, model: modelName, provider: model.provider });
    // SDK 切模型时已按全局默认推导过等级；用本会话用户选过的等级恢复，并回传实际生效值
    if (chat.thinkingLevel) this.applyThinkingLevel(chat, chat.thinkingLevel);
    else this.broadcastThinkingLevel(chat);
    this.broadcastContextUsage(chat, model.contextWindow);
  }

  /** 上报当前上下文使用率；窗口值优先取实时 usage，取不到则用模型定义兜底。 */
  private broadcastContextUsage(chat: ActiveChat, fallbackWindow?: number, windowOnly = false): void {
    try {
      const usage = chat.session?.getContextUsage?.();
      const window = usage?.contextWindow ?? fallbackWindow;
      if (!window) return;
      broadcast("agent:context-usage", {
        sessionId: chat.sessionId, chatId: chat.chatId,
        percentage: windowOnly ? undefined : (usage?.percent ?? null),
        totalTokens: usage?.tokens ?? 0,
        maxTokens: window,
      });
      console.log(`[agent] 上下文窗口上报 ${window}${usage?.contextWindow ? "" : "（来自模型定义兜底）"} · chat=${chat.chatId}`);
    } catch { /* 会话状态异常时不上报,下次消息会再报 */ }
  }

  async refreshActiveSessionsModel(): Promise<void> {
    const { getModelRuntime } = await import("../pi-init");
    await getModelRuntime(this.store);
    const providers = this.store.getSettings().apiProviders;
    const activeId = providers?.current;
    const activeCfg = activeId ? providers?.configs?.[activeId] : undefined;
    const fallbackModel = activeCfg?.model ?? "";

    for (const chat of this.host.getActiveChats()) {
      const modelName = chat.currentModel || fallbackModel;
      const providerId = activeId ?? undefined;
      if (!modelName) {
        console.log(`[agent] 刷新会话模型跳过 chat=${chat.chatId}（无模型可解析）`);
        continue;
      }
      let model = await this.resolveModelByName(modelName, providerId);
      if (!model && fallbackModel && modelName !== fallbackModel) model = await this.resolveModelByName(fallbackModel, providerId);
      if (!model && modelName === AUTO_MODEL_ID) model = await getActiveModel(this.store);
      if (!model) {
        console.log(`[agent] 刷新会话模型失败: 运行时查不到 ${modelName}`);
        continue;
      }
      if (!chat.session) {
        console.log(`[agent] 会话 ${chat.chatId} 未创建，仅上报窗口 ${model.contextWindow}`);
        this.broadcastContextUsage(chat, model.contextWindow, true);
        continue;
      }
      if (this.host.isPromptActive(chat.sessionId)) {
        console.log(`[agent] 刷新会话模型跳过 chat=${chat.chatId}（正在输出中），仅上报窗口`);
        this.broadcastContextUsage(chat, model.contextWindow, true);
        this.host.deferRefresh();
        continue;
      }
      console.log(`[agent] 会话 ${chat.chatId} 重新绑定模型 ${model.id} 窗口=${model.contextWindow}`);
      await this.applySessionModel(chat, model, model.id);
    }
  }

  /** 压缩后上报使用率。 */
  broadcastPostCompactionUsage(chat: ActiveChat, estimatedAfter?: number): void {
    const usage = chat.session?.getContextUsage();
    const contextWindow = usage?.contextWindow ?? 0;
    if (typeof estimatedAfter === "number" && estimatedAfter > 0 && contextWindow > 0) {
      broadcast("agent:context-usage", {
        sessionId: chat.sessionId, chatId: chat.chatId, percentage: (estimatedAfter / contextWindow) * 100,
        totalTokens: estimatedAfter, maxTokens: contextWindow,
      });
      return;
    }
    if (usage) {
      broadcast("agent:context-usage", {
        sessionId: chat.sessionId, chatId: chat.chatId, percentage: usage.percent ?? null,
        totalTokens: usage.tokens ?? 0, maxTokens: usage.contextWindow,
      });
    }
  }

  private resolveEffectiveLevel(session: import("../pi-sdk").AgentSession | null, requested: string): string {
    let available: string[] = [];
    try { available = (session as any)?.getAvailableThinkingLevels?.() ?? []; } catch { available = []; }
    return resolveThinkingLevel(requested, available);
  }

  /** 应用思考等级并回传实际生效值与该模型支持的档位。 */
  applyThinkingLevel(chat: ActiveChat, level: string): void {
    const effective = this.resolveEffectiveLevel(chat.session, level);
    chat.thinkingLevel = effective;
    try { chat.session?.setThinkingLevel(effective as any); }
    catch (e) { console.warn("[agent] setThinkingLevel 失败:", (e as Error).message); }
    this.broadcastThinkingLevel(chat);
  }

  /** 回传生效等级 + 该模型支持的等级列表。 */
  broadcastThinkingLevel(chat: ActiveChat): void {
    try {
      const effective = (chat.session as any)?.thinkingLevel;
      if (!effective) return;
      let available: string[] | undefined;
      try { available = (chat.session as any)?.getAvailableThinkingLevels?.(); } catch { available = undefined; }
      broadcast("agent:thinking-level-changed", {
        sessionId: chat.sessionId, level: effective, available,
      });
    } catch { /* 读取失败不阻塞 */ }
  }

  async getModelThinkingSupport(modelId: string): Promise<string[] | null> {
    if (!modelId) return null;
    try {
      const { getModelRuntime } = await import("../pi-init");
      const { supportedThinkingLevelsOfSpec, getStaticModelSpec } = await import("../pi-init-static");
      const runtime = await getModelRuntime(this.store);
      const providers = this.store.getSettings().apiProviders;
      const entries = Object.entries(providers?.configs ?? {});
      const ordered = providers?.current
        ? [...entries.filter(([id]) => id === providers.current), ...entries.filter(([id]) => id !== providers.current)]
        : entries;
      for (const [configId] of ordered) {
        const providerId = configId;
        const model = runtime.getModel(providerId, modelId);
        if (model) return supportedThinkingLevelsOfSpec(model as unknown as Record<string, any>);
      }
      return supportedThinkingLevelsOfSpec(getStaticModelSpec(modelId));
    } catch { return null; }
  }

  getThinkingInfo(sessionId: string): { level?: string; available?: string[] } | null {
    const chat = this.host.findActiveChat(sessionId);
    if (!chat?.session) return null;
    try {
      const level = (chat.session as any)?.thinkingLevel as string | undefined;
      let available: string[] | undefined;
      try { available = (chat.session as any)?.getAvailableThinkingLevels?.(); } catch { available = undefined; }
      return { level, available };
    } catch { return null; }
  }

  /** 会话仍绑着别的供应商时，按当前供应商重绑。 */
  async rebindToCurrentProvider(chat: ActiveChat): Promise<void> {
    const current = this.store.getSettings().apiProviders?.current ?? undefined;
    const bound = (chat.session as unknown as { model?: { provider?: string } } | null)?.model?.provider;
    if (!current || !bound || bound === current) return;
    const model = await this.getModel(chat.currentModel);
    if (!model) throw new Error(`当前供应商 ${current} 没有可用模型，请先在设置里配置`);
    await this.applySessionModel(chat, model, model.id);
    console.log(`[agent] 重绑会话 ${chat.chatId}：${bound} → ${current}/${model.id}`);
  }

  async setModel(sessionId: string, modelName: string): Promise<void> {
    const current = this.store.getSettings().apiProviders?.current ?? undefined;
    const model = await this.resolveModelByName(modelName, current);
    if (!model) throw new Error(`模型不可用：${modelName}，请检查供应商配置`);
    const chat = this.host.findActiveChat(sessionId);
    if (!chat?.session) {
      writeCache(sessionId, { model: modelName });
      this.host.frontActivity();
      return;
    }
    await this.applySessionModel(chat, model, modelName);
  }

  /** skill frontmatter `model` 字段触发的会话级切换；模型不存在降级忽略。 */
  async switchModelForSkill(sessionId: string, modelName: string): Promise<boolean> {
    const chat = this.host.findActiveChat(sessionId);
    if (!chat?.session) return false;
    const model = await this.resolveModelByName(modelName);
    if (!model) return false;
    await this.applySessionModel(chat, model, modelName);
    return true;
  }

  setThinkingLevel(sessionId: string, level: string): void {
    const chat = this.host.findActiveChat(sessionId);
    chat?.session?.setThinkingLevel(level as any);
  }

  async cycleModel(sessionId: string, direction: "forward" | "backward" = "forward"): Promise<void> {
    const chat = this.host.findActiveChat(sessionId);
    if (!chat?.session) return;
    const result = await chat.session.cycleModel(direction);
    if (result) {
      chat.currentModel = result.model.id;
      broadcast("agent:model-changed", { sessionId, model: this.toEmModelName(result.model.id) });
    }
  }

  /** SDK 模型 id → EM 注册名（activeCfg.models 反向匹配；无匹配原样返回） */
  private toEmModelName(sdkId: string): string {
    const providers = this.store.getSettings().apiProviders;
    const activeCfg = providers?.current ? providers.configs?.[providers.current] : undefined;
    const models = activeCfg?.models ?? [];
    if (models.includes(sdkId)) return sdkId;
    return models.find((m) => sdkId.endsWith(m) || sdkId.includes(m)) ?? sdkId;
  }
}