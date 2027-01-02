
import { sameSelection, type Selection } from "../mlin-coordination/settings";
import { resolveThinkingLevel } from "../../../shared/thinking-levels";
import type { Model } from "@earendil-works/pi-ai";
import { broadcast } from "../ipc-broadcast";
import { getNativeConfig } from "../native-config";
import { getActiveModel } from "../pi-init";
import { readCache, writeCache } from "../session-cache";
import type { Store } from "../store";
import type { ActiveChat } from "./session-types";
import type { AgentSession } from "../pi-sdk";

export interface AgentModelHost {
  findActiveChat(sessionId: string): ActiveChat | undefined;
  getActiveChats(): Iterable<ActiveChat>;
  isPromptActive(sessionId: string): boolean;
  deferRefresh(): void;
  frontActivity(): void;
}

export class ModelController {
  constructor(private store: Store, private host: AgentModelHost) {}

  /** 已绑定会话严格匹配供应商和模型，只有新会话和无供应商的旧缓存使用全局默认。 */
  async getModel(preferredModel?: string, provider?: string): Promise<Model<any> | null> {
    const providers = this.store.getSettings().apiProviders;
    if (provider !== undefined) {
      const id = preferredModel ?? providers?.configs[provider]?.model;
      if (!id || !provider) return null;
      return this.resolveModelByName(id, provider);
    }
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
  private async applySessionModel(chat: ActiveChat, model: Model<any>, modelName: string, guard?: () => void): Promise<void> {
    const session = chat.session!;
    const original = session.model;
    const thinking = session.thinkingLevel;
    // 手机直接打开历史后切模型时，最小会话没有上轮 chat.thinkingLevel。
    // 在 SDK 用默认档位重置之前保留会话选择；桌面手动切换维持原来的行为。
    const retained = guard ? chat.thinkingLevel ?? readCache(chat.sessionId)?.thinkingLevel ?? thinking : undefined;
    try {
      await session.setModel(model);
      // SDK 切换异步完成时，设备可能已撤销。缓存写入前最后核对，失败沿用原有回滚。
      guard?.();
      if (guard) this.restoreMobileThinking(session, retained);
      writeCache(chat.sessionId, { model: modelName, provider: model.provider,
        ...(guard ? { thinkingLevel: session.thinkingLevel } : {}) });
    } catch (error) {
      if (original && session.model !== original) {
        try {
          await session.setModel(original);
          session.setThinkingLevel(thinking);
        } catch (rollbackError) {
          console.warn("[agent] 恢复会话原模型失败:", rollbackError);
        }
      }
      throw error;
    }
    chat.currentModel = modelName;
    chat.provider = model.provider;
    this.host.frontActivity();
    broadcast("agent:model-changed", { sessionId: chat.sessionId, model: modelName, provider: model.provider });
    // SDK 切模型时已按全局默认推导过等级；用本会话用户选过的等级恢复，并回传实际生效值
    if (guard) {
      chat.thinkingLevel = session.thinkingLevel;
      this.broadcastThinkingLevel(chat);
    } else if (chat.thinkingLevel) this.applyThinkingLevel(chat, chat.thinkingLevel);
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
    for (const chat of this.host.getActiveChats()) {
      const providerId = chat.provider ?? chat.session?.model?.provider ?? providers?.current ?? undefined;
      const modelName = chat.currentModel ?? chat.session?.model?.id;
      if (!modelName || !providerId || chat.minimal) continue;
      const model = await this.getModel(modelName, providerId);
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

  private resolveEffectiveLevel(session: AgentSession | null, requested: string): string {
    let available: string[] = [];
    try { available = (session as any)?.getAvailableThinkingLevels?.() ?? []; } catch { available = []; }
    return resolveThinkingLevel(requested, available);
  }

  /** 在模型与权限落盘之前应用手机选择，保存时读取 SDK 的实际档位。 */
  restoreMobileThinking(session: AgentSession, requested?: string): void {
    if (!requested) return;
    const effective = this.resolveEffectiveLevel(session, requested);
    if (session.thinkingLevel !== effective) session.setThinkingLevel(effective as AgentSession["thinkingLevel"]);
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

  async getModelThinkingSupport(modelId: string, provider?: string, intrinsic = false): Promise<string[] | null> {
    if (!modelId) return null;
    try {
      const { getModelRuntime } = await import("../pi-init");
      const { supportedThinkingLevelsOfSpec, getStaticModelSpec, getStaticModelSpecWithAlias } = await import("../pi-init-static");
      // intrinsic = 编辑表单要问「模型本身」支持的档位：运行时模型的 thinkingLevelMap 含用户自己的声明，
      // 读回来只是复述已保存的勾选——不支持的档位永远灰不掉，勾错了也再改不回来。
      // 官方静态表查不到该模型 = 能力未知（null），界面按全档位可选手动声明。
      if (intrinsic) return supportedThinkingLevelsOfSpec(getStaticModelSpecWithAlias(modelId));
      const runtime = await getModelRuntime(this.store);
      const providers = this.store.getSettings().apiProviders;
      if (provider) {
        const model = runtime.getModel(provider, modelId);
        return model ? supportedThinkingLevelsOfSpec(model as unknown as Record<string, any>) : null;
      }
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

  /** 发送前校验原绑定，防止缺失配置时同名模型被路由到其他厂商。 */
  async ensureSessionModel(chat: ActiveChat, name?: string, provider?: string): Promise<void> {
    const bound = chat.session?.model;
    const target = provider ?? chat.provider ?? bound?.provider;
    const id = name ?? chat.currentModel ?? bound?.id;
    if (!target && !id) return;
    const model = await this.getModel(id, target);
    if (!model) throw new Error("本会话的供应商或模型不可用，请重新选择模型");
    if (bound?.provider !== model.provider || bound.id !== model.id) {
      await this.applySessionModel(chat, model, model.id);
    }
  }

  async setModel(sessionId: string, modelName: string, provider?: string, guard?: () => void): Promise<void> {
    const chat = this.host.findActiveChat(sessionId);
    const target = provider ?? chat?.provider ?? chat?.session?.model?.provider ?? readCache(sessionId)?.provider;
    const model = await this.resolveModelByName(modelName, target);
    if (!model) throw new Error(`模型不可用：${modelName}，请检查供应商配置`);
    guard?.();
    if (guard && (model.provider !== target || model.id !== modelName)) throw new Error("模型绑定已变化，请刷新后重选");
    if (!chat?.session) {
      const choice = { model: modelName, provider: model.provider };
      writeCache(sessionId, choice);
      broadcast("agent:model-changed", { sessionId, ...choice });
      this.host.frontActivity();
      return;
    }
    await this.applySessionModel(chat, model, modelName, guard);
  }

  /** 同一会话的模型和强度只提交一次，所有异步边界复核，成功读回后再广播。 */
  async applyCoordinatedSettings(chat: ActiveChat, next: Selection, guard: () => void): Promise<Selection> {
    const session = chat.session;
    const id = chat.sessionId;
    const previous = readCache(id);
    const original = session?.model;
    if (!session || !original || !previous?.provider || !previous.model || !previous.thinkingLevel ||
        original.provider !== previous.provider || original.id !== previous.model) throw Error("请重新确认当前会话设置");
    const oldLevel = session.thinkingLevel;
    const model = await this.resolveModelByName(next.model, next.provider);
    guard();
    if (!model || model.provider !== next.provider || model.id !== next.model) throw Error("所选模型不可用");
    const actual = () => ({ provider: session.model?.provider ?? "", model: session.model?.id ?? "", thinkingLevel: session.thinkingLevel });
    const originalSelection = { provider: original.provider, model: original.id, thinkingLevel: oldLevel };
    if (chat.session !== session || !sameSelection(actual(), originalSelection)) throw Error("当前设置已变化");
    let written = false;
    let revision: number | undefined;
    try {
      if (model.provider !== original.provider || model.id !== original.id) await session.setModel(model);
      guard();
      if (chat.session !== session || !session.getAvailableThinkingLevels().some(value => value === next.thinkingLevel))
        throw Error("思考档位不可用");
      session.setThinkingLevel(next.thinkingLevel as AgentSession["thinkingLevel"]);
      guard();
      if (!sameSelection(actual(), next)) throw Error("模型设置未生效");
      writeCache(id, next);
      written = true;
      const saved = readCache(id);
      if (!saved || !sameSelection(saved, next)) throw Error("设置保存未确认");
      revision = saved.updatedAt;
    } catch (error) {
      if (written) writeCache(id, { provider: previous.provider, model: previous.model, thinkingLevel: previous.thinkingLevel });
      if (session.model !== original) await session.setModel(original);
      session.setThinkingLevel(oldLevel);
      if (!sameSelection(actual(), originalSelection)) throw Error("恢复设置未确认");
      throw error;
    }
    chat.currentModel = next.model;
    chat.provider = next.provider;
    chat.thinkingLevel = next.thinkingLevel;
    broadcast("agent:model-changed", { sessionId: id, model: next.model, provider: next.provider });
    this.broadcastThinkingLevel(chat);
    this.broadcastContextUsage(chat, model.contextWindow);
    broadcast("agent:remote-settings-changed", { sessionId: id, ...next, revision });
    return actual();
  }

  /** skill frontmatter `model` 字段触发的会话级切换；模型不存在降级忽略。 */
  async switchModelForSkill(sessionId: string, modelName: string): Promise<boolean> {
    const chat = this.host.findActiveChat(sessionId);
    if (!chat?.session) return false;
    const model = await this.resolveModelByName(modelName, chat.provider ?? chat.session.model?.provider);
    if (!model) return false;
    await this.applySessionModel(chat, model, modelName);
    return true;
  }

  setThinkingLevel(sessionId: string, level: string): void {
    const chat = this.host.findActiveChat(sessionId);
    if (!chat?.session) return;
    chat.session.setThinkingLevel(level as any);
    // 切模型会按 chat.thinkingLevel 恢复档位，必须同步刚由 SDK 实际确认的会话值。
    chat.thinkingLevel = chat.session.thinkingLevel ?? level;
  }

  async cycleModel(sessionId: string, direction: "forward" | "backward" = "forward"): Promise<void> {
    const chat = this.host.findActiveChat(sessionId);
    if (!chat?.session) return;
    const result = await chat.session.cycleModel(direction);
    if (result) {
      chat.currentModel = result.model.id;
      chat.provider = result.model.provider;
      const choice = { model: result.model.id, provider: result.model.provider };
      writeCache(sessionId, choice);
      broadcast("agent:model-changed", { sessionId, ...choice });
      this.broadcastThinkingLevel(chat);
      this.broadcastContextUsage(chat, result.model.contextWindow);
    }
  }
}
