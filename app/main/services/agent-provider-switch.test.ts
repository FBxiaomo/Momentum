import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Store } from "./store";
import { AgentService } from "./agent-service";
import { MemoryService } from "./memory/service";

/** 模型与供应商共同绑定会话。全局设置仅用于初始化。 */

const mocks = vi.hoisted(() => ({
  models: new Map<string, { provider: string; id: string; contextWindow: number }>(),
  broadcast: vi.fn(),
  writeCache: vi.fn(),
}));

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./pi-init", () => ({
  getModelRuntime: async () => ({
    getModel: (provider: string, id: string) => mocks.models.get(`${provider}:${id}`),
  }),
  // 只用于 AUTO 模型与"全局默认模型"兜底，本套用例不依赖它
  getActiveModel: async () => undefined,
}));
vi.mock("./native-config", () => ({ getNativeConfig: async () => ({ resolveProviderId: (id: string) => id }) }));
vi.mock("./session-cache", () => ({ readCache: () => undefined, writeCache: mocks.writeCache }));
vi.mock("./ipc-broadcast", () => ({ broadcast: mocks.broadcast, broadcastEvent: vi.fn() }));

const DEEPSEEK = { provider: "deepseek", id: "deepseek-chat", contextWindow: 64000 };
const CODEX = { provider: "openai-codex", id: "gpt", contextWindow: 200000 };

const store = (current: string): Store => ({
  getProjects: () => [],
  getSettings: () => ({
    apiProviders: {
      current,
      configs: {
        deepseek: { id: "deepseek", model: "deepseek-chat" },
        "openai-codex": { id: "openai-codex", model: "gpt" },
      },
    },
  }),
}) as unknown as Store;

function chatOf(provider: string, currentModel: string) {
  let boundModel = { provider, id: currentModel };
  return {
    chatId: "chat-1",
    projectPath: process.cwd(),
    sessionId: "session-1",
    provider,
    currentModel,
    thinkingLevel: "off",
    abortController: new AbortController(),
    session: {
      // 会话实际绑定的模型对象——发送前按它校验供应商
      get model() { return boundModel; },
      setModel: vi.fn(async (model: typeof boundModel) => { boundModel = model; }),
      setThinkingLevel: vi.fn(),
      thinkingLevel: "off",
      getAvailableThinkingLevels: () => ["off"],
      getContextUsage: () => ({ contextWindow: 1000, percent: 0, tokens: 0 }),
    },
  };
}

function serviceWith(current: string, chat: ReturnType<typeof chatOf>) {
  const service = new AgentService(store(current));
  (service as unknown as { activeChats: Map<string, unknown> }).activeChats.set(chat.chatId, chat);
  return service;
}

beforeEach(() => {
  vi.spyOn(MemoryService.prototype, "initialize").mockResolvedValue(undefined);
  mocks.models.clear();
  mocks.broadcast.mockClear();
  mocks.writeCache.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe("provider switch and per-session model", () => {
  it("keeps the active chat on its own provider when global settings change", async () => {
    mocks.models.set("deepseek:deepseek-chat", DEEPSEEK);
    mocks.models.set("openai-codex:gpt", CODEX);
    // 会话原来绑 codex、用 gpt；全局已经切到 deepseek
    const chat = chatOf("openai-codex", "gpt");
    const service = serviceWith("deepseek", chat);

    await service.refreshActiveSessionsModel();

    expect(chat.provider).toBe("openai-codex");
    expect(chat.currentModel).toBe("gpt");
    expect(mocks.writeCache).toHaveBeenCalledWith("session-1", { provider: "openai-codex", model: "gpt" });
    expect(mocks.broadcast).toHaveBeenCalledWith("agent:model-changed", { sessionId: "session-1", provider: "openai-codex", model: "gpt" });
  });

  it("resolves setModel on the session provider and rejects a model it does not have", async () => {
    mocks.models.set("deepseek:deepseek-chat", DEEPSEEK);
    mocks.models.set("openai-codex:gpt", CODEX);
    const chat = chatOf("deepseek", "deepseek-chat");
    const service = serviceWith("deepseek", chat);

    // 没有显式指定其他厂商时，不跨厂商查找模型。
    await expect(service.setModel("session-1", "gpt")).rejects.toThrow(/模型不可用/);
    expect(chat.currentModel).toBe("deepseek-chat");

    await service.setModel("session-1", "deepseek-chat");
    expect(chat.currentModel).toBe("deepseek-chat");
    expect(chat.provider).toBe("deepseek");
  });

  it("records the choice for an inactive session instead of silently dropping it", async () => {
    mocks.models.set("deepseek:deepseek-chat", DEEPSEEK);
    const service = new AgentService(store("deepseek"));
    // 会话还没激活（重启后、尚未建 session）
    mocks.models.set("openai-codex:gpt", CODEX);
    await service.setModel("session-2", "gpt", "openai-codex");
    expect(mocks.writeCache).toHaveBeenCalledWith("session-2", { provider: "openai-codex", model: "gpt" });
  });

  it("keeps the previous binding when an explicit provider cannot resolve a model", async () => {
    mocks.models.set("deepseek:deepseek-chat", DEEPSEEK);
    const chat = chatOf("deepseek", "deepseek-chat");
    const service = serviceWith("deepseek", chat);
    await expect(service.setModel(chat.sessionId, "deepseek-chat", "openai-codex")).rejects.toThrow(/模型不可用/);
    expect(chat.session.setModel).not.toHaveBeenCalled();
    expect(mocks.writeCache).not.toHaveBeenCalled();
  });
});

describe("provider binding at the real sendMessage entry", () => {
  const interceptPrompt = (service: AgentService) => vi.spyOn(service as unknown as { launchPrompt(session: {model:{provider:string;id:string}}, ...args: unknown[]): void }, "launchPrompt").mockImplementation(() => {});
  const send = (service: AgentService, sessionId = "session-1") => service.sendMessage(process.cwd(), "next message", sessionId, undefined, {} as Parameters<AgentService["sendMessage"]>[4]);

  it("honors a provider and model sent together on an active chat",async()=>{
    mocks.models.set("deepseek:deepseek-chat",DEEPSEEK);
    const chat=chatOf("openai-codex","gpt"),service=serviceWith("deepseek",chat);
    const start=interceptPrompt(service);
    await service.sendMessage(process.cwd(), "next message", chat.sessionId, undefined, undefined, { provider: "deepseek", model: "deepseek-chat" });
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]![0].model).toBe(DEEPSEEK);
    expect(chat.session.setModel).toHaveBeenCalledWith(DEEPSEEK);
  });

  it("uses the session provider even when both providers have the same model id",async()=>{
    const next={...DEEPSEEK,id:"shared"};
    mocks.models.set("deepseek:shared",next);
    mocks.models.set("openai-codex:shared",{...CODEX,id:"shared"});
    const chat=chatOf("openai-codex","shared"),service=serviceWith("deepseek",chat);
    const start=interceptPrompt(service);
    await send(service);
    expect(start.mock.calls[0]![0].model).toEqual({provider:"openai-codex",id:"shared"});
  });

  it("keeps the session provider after a refresh during streaming",async()=>{
    mocks.models.set("deepseek:deepseek-chat",DEEPSEEK);
    const chat=chatOf("openai-codex","gpt"),service=serviceWith("deepseek",chat);
    mocks.models.set("openai-codex:gpt",CODEX);
    const active=(service as unknown as {activePromptSessions:Set<string>}).activePromptSessions;
    active.add(chat.sessionId);
    await service.refreshActiveSessionsModel();
    expect(chat.session.model.provider).toBe("openai-codex");
    active.delete(chat.sessionId);
    const start=interceptPrompt(service);
    await send(service);
    expect(start.mock.calls[0]![0].model.provider).toBe("openai-codex");
  });

  it("refreshes multiple old sessions without changing the global default on a per-session model choice",async()=>{
    mocks.models.set("deepseek:deepseek-chat",DEEPSEEK);
    const alternative={...DEEPSEEK,id:"deepseek-reasoner"};mocks.models.set("deepseek:deepseek-reasoner",alternative);
    const one=chatOf("openai-codex","gpt"),two={...chatOf("openai-codex","gpt"),chatId:"chat-2",sessionId:"session-2"};
    const service=serviceWith("deepseek",one);
    (service as unknown as {activeChats:Map<string,unknown>}).activeChats.set(two.chatId,two);
    await service.refreshActiveSessionsModel();
    mocks.models.set("openai-codex:gpt", CODEX);
    await service.setModel(one.sessionId,"deepseek-reasoner","deepseek");
    await service.refreshActiveSessionsModel();
    const start=interceptPrompt(service);
    await send(service,one.sessionId);await send(service,two.sessionId);
    expect(one.session.model).toBe(alternative);expect(two.session.model).toBe(CODEX);
    expect(start.mock.calls.map(([session])=>session.model.provider)).toEqual(["deepseek","openai-codex"]);
    expect((service as unknown as {store:Store}).store.getSettings().apiProviders?.configs.deepseek?.model).toBe("deepseek-chat");
  });

  it("blocks a missing session provider even when the default works",async()=>{
    const chat=chatOf("openai-codex","gpt"),service=serviceWith("deepseek",chat);
    const start=interceptPrompt(service);
    mocks.models.set("deepseek:deepseek-chat", DEEPSEEK);
    await expect(send(service)).rejects.toThrow(/模型不可用/);
    expect(start).not.toHaveBeenCalled();
  });

  it("steers when a non-queued send hits an active streaming session without crashing when abortController is absent", async () => {
    mocks.models.set("openai-codex:gpt", CODEX);
    const steer = vi.fn(async () => {});
    const chat = {
      ...chatOf("openai-codex", "gpt"),
      abortController: undefined,
      session: { ...chatOf("openai-codex", "gpt").session, isStreaming: true, steer },
    };
    const service = serviceWith("openai-codex", chat as unknown as ReturnType<typeof chatOf>);
    (service as unknown as { activePromptSessions: Set<string> }).activePromptSessions.add(chat.sessionId);
    const start = interceptPrompt(service);

    await send(service, chat.sessionId);

    expect(steer).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });
});
