import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vitest";
import { predictionModelKey, type PredictionModel } from "../../shared/composer-prediction";
import { registerPredictionIpc } from "./composer-prediction-ipc";

const native = vi.hoisted(() => vi.fn());
vi.mock("./native-config", () => ({ getNativeConfig: native }));
const handlers = vi.hoisted(() => new Map<string, (event: unknown, input: unknown) => Promise<string>>());
vi.mock("electron", () => ({ ipcMain: { handle: (key: string, handler: never) => handlers.set(key, handler) } }));

it("requires an enabled, unexpired, single-use turn and the original provider", async () => {
  let focused = true;
  const sender = Object.assign(new EventEmitter(), { mainFrame: {}, id: 7, isFocused: () => focused, isDestroyed: () => false });
  const event = { sender, senderFrame: sender.mainFrame };
  const model = { provider: "chosen", id: "chat" };
  const id = randomUUID();
  const ticket = { id, leaf: "leaf", model: model.id, provider: model.provider, expires: Date.now() - 1 };
  const chat = {
    sessionId: "session", prediction: ticket, abortController: new AbortController(),
    session: { model, sessionManager: { getLeafId: () => "leaf", buildSessionProjection: () => ({
      messages: [{ role: "user", content: "检查" }, fauxAssistantMessage("已完成")],
    }) } },
  };
  let enabled = false;
  let queued = false;
  let provider = "other";
  const completeSimple = vi.fn(async () => fauxAssistantMessage("检查测试结果"));
  const agent = {
    findActiveChat: () => chat, isSessionRunning: () => false, getChatQueue: () => queued ? [{ id: "pending" }] : [],
    getSessionBackend: async () => ({ runtime: { completeSimple }, model: { ...model, provider }, isCurrent: () => true }),
  };
  registerPredictionIpc(agent as never, { getSettings: () => ({ composerPredictions: enabled }) } as never);
  const invoke = (predictionId = id) => handlers.get("agent:predict-next")!(event, {
    requestId: randomUUID(), sessionId: "session", predictionId, modelKey: "session",
  });
  expect(await invoke()).toBe("");
  enabled = true;
  expect(await invoke()).toBe("");
  chat.prediction.expires = Date.now() + 5000;
  focused = false;
  expect(await invoke()).toBe("");
  expect(chat.prediction).toBe(ticket);
  focused = true;
  expect(await invoke(randomUUID())).toBe("");
  expect(await invoke()).toBe("");
  expect(completeSimple).not.toHaveBeenCalled();
  provider = model.provider;
  chat.prediction = ticket;
  queued = true;
  expect(await invoke()).toBe("");
  queued = false;
  chat.prediction = { ...ticket, model: "previous" };
  expect(await invoke()).toBe("");
  expect(completeSimple).not.toHaveBeenCalled();
  chat.prediction = ticket;
  expect(await invoke()).toBe("检查测试结果");
  expect(await invoke()).toBe("");
  expect(completeSimple).toHaveBeenCalledOnce();
  expect(sender.listenerCount("destroyed")).toBe(0);
});

it("指定模型缺失、未授权、回退或切换时不向会话模型重发，丢弃旧请求", async () => {
  const sender = Object.assign(new EventEmitter(), { mainFrame: {}, id: 9, isFocused: () => true, isDestroyed: () => false });
  const target = { provider: "chosen", model: "small" };
  let choice: PredictionModel = { mode: "fixed", target };
  const modelKey = predictionModelKey(choice);
  const chat = {
    sessionId: "session", abortController: new AbortController(),
    session: { model: { provider: "chat", id: "big" }, sessionManager: {
      getLeafId: () => "reply",
      buildSessionProjection: () => ({ messages: [{ role: "user", content: "问题" }, fauxAssistantMessage("回复")] }),
    } },
    prediction: { id: "", expires: 0, leaf: "reply", model: "big", provider: "chat" },
  };
  const getSessionBackend = vi.fn();
  const getSettings = () => ({ composerPredictions: true, composerPredictionModel: choice });
  const agent = { findActiveChat: () => chat, getSessionBackend, getChatQueue: () => [], isSessionRunning: () => false };
  registerPredictionIpc(agent as never, { getSettings } as never);
  const getModel = vi.fn();
  const hasConfiguredAuth = vi.fn(() => true);
  const completeSimple = vi.fn(async () => {
    choice = { mode: "session" };
    return fauxAssistantMessage("已经过期");
  });
  native.mockResolvedValue({ modelConfigRevision: () => "version", getRuntime: async () => ({ getPhysicalModel: getModel, hasConfiguredAuth, completeSimple }) });
  const invoke = (key = modelKey) => {
    chat.prediction = { ...chat.prediction, id: randomUUID(), expires: Date.now() + 5000, leaf: "reply", model: "big", provider: "chat" };
    return handlers.get("agent:predict-next")!({ sender, senderFrame: sender.mainFrame },
      { sessionId: chat.sessionId, requestId: randomUUID(), predictionId: chat.prediction.id, modelKey: key });
  };
  expect(await invoke("session")).toBe("");
  expect(getModel).not.toHaveBeenCalled();
  expect(await invoke()).toBe("");
  expect(getModel).toHaveBeenCalledWith("chosen", "small");
  getModel.mockReturnValue({ provider: "different", id: "small" });
  expect(await invoke()).toBe("");
  getModel.mockReturnValue({ provider: "chosen", id: "small" });
  hasConfiguredAuth.mockReturnValueOnce(false);
  expect(await invoke()).toBe("");
  expect(completeSimple).not.toHaveBeenCalled();
  expect(await invoke()).toBe("");
  expect(completeSimple).toHaveBeenCalledOnce();
  choice = { mode: "fixed" };
  expect(await invoke("")).toBe("");
  expect(getSessionBackend).not.toHaveBeenCalled();
  expect(chat.session.model).toEqual({ provider: "chat", id: "big" });
});


it("手动测试仅发送内置示例，不读取会话正文，不消耗自动预测机会", async () => {
  const sender = Object.assign(new EventEmitter(), { mainFrame: {}, id: 22, isFocused: () => true, isDestroyed: () => false });
  const completeSimple = vi.fn(async (_model: unknown, _context: unknown) => fauxAssistantMessage("回归测试结果怎么样？"));
  const agent = {
    findActiveChat: vi.fn(),
    getSessionBackend: vi.fn(async () => ({ model: { provider: "demo", id: "tiny" }, runtime: { completeSimple }, isCurrent: () => true })),
  };
  registerPredictionIpc(agent as never, { getSettings: () => ({ composerPredictions: true }) } as never);
  const event = { sender, senderFrame: sender.mainFrame };
  const sample = { sessionId: "chat-one", requestId: randomUUID(), modelKey: "session" };
  const test = handlers.get("agent:test-prediction")!;
  expect(await test(event, sample)).toMatchObject({ outcome: "ready", model: "tiny", text: "回归测试结果怎么样？" });
  expect(agent.getSessionBackend).toHaveBeenCalledWith("chat-one");
  expect(agent.findActiveChat).not.toHaveBeenCalled();
  expect(JSON.stringify(completeSimple.mock.calls[0]![1])).toContain("点一次保存");
  expect(() => test(event, { ...sample, prompt: "not allowed" })).toThrow();
  expect(completeSimple).toHaveBeenCalledOnce();
});
