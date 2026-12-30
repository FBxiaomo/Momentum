import { describe, expect, it, vi } from "vitest";
import type { Store } from "./store";
import { AgentService } from "./agent-service";

const mocks = vi.hoisted(() => ({
  model: { provider: "new-provider", id: "new-model", contextWindow: 10000 },
  broadcast: vi.fn(), writeCache: vi.fn(),
}));
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./pi-init", () => ({ getModelRuntime: async () => ({ getModel: () => mocks.model }), getActiveModel: async () => mocks.model }));
vi.mock("./native-config", () => ({ getNativeConfig: async () => ({ resolveProviderId: (id: string) => id }) }));
vi.mock("./session-cache", () => ({ readCache: () => undefined, writeCache: mocks.writeCache }));
vi.mock("./ipc-broadcast", () => ({ broadcast: mocks.broadcast, broadcastEvent: vi.fn() }));

describe("selected model identity binding", () => {
  it("changes provider and model together in the host, cache and UI notification", async () => {
    const store = { getSettings: () => ({ apiProviders: { current: "new-provider", configs: { "new-provider": { id: "new-provider" } } } }) } as unknown as Store;
    const service = new AgentService(store);
    const chat = { chatId: "chat", sessionId: "session", provider: "old-provider", currentModel: "old-model", session: {
      setModel: vi.fn(async () => {}), thinkingLevel: "off", getAvailableThinkingLevels: () => ["off"], getContextUsage: () => ({ contextWindow: 10000, percent: 0, tokens: 0 }),
    } };
    (service as unknown as { activeChats: Map<string, typeof chat> }).activeChats.set("chat", chat);
    await service.setModel("session", "new-model", "new-provider");
    expect(chat.provider).toBe("new-provider"); expect(chat.currentModel).toBe("new-model");
    expect(mocks.writeCache).toHaveBeenCalledWith("session", { model: "new-model", provider: "new-provider" });
    expect(mocks.broadcast).toHaveBeenCalledWith("agent:model-changed", { sessionId: "session", provider: "new-provider", model: "new-model" });
  });

  it("keeps the latest acknowledged thinking level when another model supports it", async () => {
    const store = { getSettings: () => ({ apiProviders: { current: "old-provider", configs: { "new-provider": {} } } }) } as unknown as Store;
    const service = new AgentService(store);
    const session = {
      model: { provider: "old-provider", id: "old-model", contextWindow: 4000 }, thinkingLevel: "low",
      setThinkingLevel: (level: string) => { session.thinkingLevel = level; },
      getAvailableThinkingLevels: () => ["low", "high"],
      setModel: async (model: typeof mocks.model) => { session.model = model; session.thinkingLevel = "low"; },
    };
    const chat = { chatId: "test", sessionId: "session", provider: "old-provider", currentModel: "old-model", thinkingLevel: "low", session };
    (service as unknown as { activeChats: Map<string, typeof chat> }).activeChats.set(chat.chatId, chat);
    service.setThinkingLevel(chat.sessionId, "high");
    expect(service.getThinkingInfo(chat.sessionId)?.level).toBe("high");
    await service.setModel(chat.sessionId, "new-model", "new-provider", () => {});
    expect(service.getThinkingInfo(chat.sessionId)?.level).toBe("high");
  });

  it.each(["cache failure", "authorization lost"])("restores the prior runtime model and leaves the advertised binding alone on %s", async reason => {
    mocks.broadcast.mockClear();
    const store = { getSettings: () => ({ apiProviders: { current: "new-provider", configs: { "new-provider": { id: "new-provider" } } } }) } as unknown as Store;
    const service = new AgentService(store);
    const original = { provider: "old-provider", id: "old-model", contextWindow: 4000 };
    const session = {
      model: original, thinkingLevel: "medium", setThinkingLevel: vi.fn(),
      setModel: vi.fn(async (model: typeof original) => { session.model = model; }),
    };
    const chat = { chatId: "chat", sessionId: "session", provider: original.provider, currentModel: original.id, session };
    (service as unknown as { activeChats: Map<string, typeof chat> }).activeChats.set("chat", chat);
    mocks.writeCache.mockClear();
    const guard = vi.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw Error(reason); });
    if (reason === "cache failure") mocks.writeCache.mockImplementationOnce(() => { throw Error(reason); });
    await expect(service.setModel("session", "new-model", "new-provider", reason === "cache failure" ? undefined : guard)).rejects.toThrow(reason);
    if (reason === "authorization lost") expect(mocks.writeCache).not.toHaveBeenCalled();
    expect(session.setModel.mock.calls).toEqual([[mocks.model], [original]]);
    expect(session.setThinkingLevel).toHaveBeenCalledWith("medium");
    expect(chat).toMatchObject({ provider: original.provider, currentModel: original.id, session: { model: original } });
    expect(mocks.broadcast).not.toHaveBeenCalledWith("agent:model-changed", expect.anything());
  });
});
