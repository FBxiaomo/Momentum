import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, expect, it, vi } from "vitest";
import { predictionModelKey, type PredictionModel } from "../../shared/composer-prediction";
import { cancelBackgroundPrediction } from "./composer-prediction";
import { registerPredictionIpc } from "./composer-prediction-ipc";
import { pause, requestScope } from "./request-scheduler";

const native = vi.hoisted(() => vi.fn());
vi.mock("./native-config", () => ({ getNativeConfig: native }));
const handlers = vi.hoisted(() => new Map<string, (event: unknown, input: unknown) => Promise<string>>());
vi.mock("electron", () => ({ ipcMain: { handle: (key: string, handler: never) => handlers.set(key, handler) } }));

afterEach(() => {
  cancelBackgroundPrediction();
  vi.useRealTimers();
});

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
  expect(await handlers.get("agent:test-prediction")!(event, {
    requestId: randomUUID(), sessionId: "session", modelKey: "session",
  })).toMatchObject({ outcome: "skipped" });
  expect(chat.prediction).toBe(ticket);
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

function desktopEvent(id: number, focused: boolean) {
  const sender = Object.assign(new EventEmitter(), { mainFrame: {}, id, isFocused: () => focused, isDestroyed: (): boolean => false });
  return { sender, senderFrame: sender.mainFrame };
}

function backgroundFixture() {
  vi.useFakeTimers();
  const event = desktopEvent(7, false);
  const settings = { composerPredictions: true };
  const model = { provider: "demo", id: "chat" };
  const createChat = (sessionId: string) => ({
    sessionId, abortController: new AbortController(), promptDone: undefined as Promise<void> | undefined,
    prediction: { id: randomUUID(), expires: Date.now() + 30_000, leaf: "reply", provider: model.provider, model: model.id },
    session: { model, sessionManager: {
      getLeafId: () => "reply",
      buildSessionProjection: vi.fn(() => ({ messages: [{ role: "user", content: "测试进展呢" }, fauxAssistantMessage("正在检查")] })),
    } },
  });
  const a = createChat("a");
  const b = createChat("b");
  const completeSimple = vi.fn(async () => {
    await pause(50, requestScope.getStore()!.signal!);
    return fauxAssistantMessage("那检查完告诉我结果。");
  });
  const agent = {
    findActiveChat: (id: string) => id === "a" ? a : b,
    isSessionRunning: (id: string) => id === "a" && !!a.promptDone,
    getChatQueue: () => [],
    getSessionBackend: async () => ({ model, runtime: { completeSimple }, isCurrent: () => true }),
  };
  registerPredictionIpc(agent as never, { getSettings: () => settings } as never);
  const invoke = (chat: typeof a, requestId = randomUUID(), predictionId = chat.prediction.id, origin = event) =>
    handlers.get("agent:predict-next")!(origin, { requestId, sessionId: chat.sessionId, predictionId, modelKey: "session" });
  return { a, b, event, invoke, completeSimple, settings };
}

it("窗口失焦时先消费本轮票据，等待防抖和主请求收尾，重复通知不会再次预测", async () => {
  const { a, invoke, completeSimple } = backgroundFixture();
  const ticket = a.prediction;
  let settle!: () => void;
  a.promptDone = new Promise(resolve => { settle = resolve; });
  const result = invoke(a);
  expect(a.prediction).toBeUndefined();
  expect(await invoke(a, randomUUID(), ticket.id)).toBe("");
  await vi.advanceTimersByTimeAsync(600);
  expect(a.session.sessionManager.buildSessionProjection).not.toHaveBeenCalled();
  a.promptDone = undefined;
  settle();
  await vi.advanceTimersByTimeAsync(50);
  expect(await result).toBe("那检查完告诉我结果。");
  expect(completeSimple).toHaveBeenCalledOnce();
});

it("两个后台会话独立调度，取消只影响同窗口指定请求", async () => {
  const { a, b, event, invoke, completeSimple } = backgroundFixture();
  const first = randomUUID();
  const second = randomUUID();
  const one = invoke(a, first);
  const two = invoke(b, second);
  await vi.advanceTimersByTimeAsync(299);
  expect(completeSimple).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(completeSimple).toHaveBeenCalledTimes(2);
  const cancel = handlers.get("agent:cancel-prediction")!;
  await cancel({ ...event, sender: { ...event.sender, id: 8 } }, first);
  await cancel(event, second);
  await vi.advanceTimersByTimeAsync(50);
  expect(await one).toBe("那检查完告诉我结果。");
  expect(await two).toBe("");
  expect(event.sender.listenerCount("destroyed")).toBe(0);
});

it.each(["保留", "取消", "销毁"])("同一会话先到的后台窗口%s时，前台窗口共享在途结果，只发一次请求", async action => {
  const { a, b, event, invoke, completeSimple } = backgroundFixture();
  const front = desktopEvent(8, true);
  const id = a.prediction.id;
  const first = randomUUID();
  await vi.advanceTimersByTimeAsync(15_000);
  const background = invoke(a, first);
  await vi.advanceTimersByTimeAsync(310);
  expect(completeSimple).toHaveBeenCalledOnce();
  expect(await invoke(b, randomUUID(), id, front)).toBe("");
  expect(await invoke(a, randomUUID(), id, { ...front, senderFrame: {} })).toBe("");
  const foreground = invoke(a, randomUUID(), id, front);
  expect(await invoke(a, randomUUID(), id, front)).toBe("");
  if (action === "取消") await handlers.get("agent:cancel-prediction")!(event, first);
  if (action === "销毁") {
    event.sender.isDestroyed = () => true;
    event.sender.emit("destroyed");
  }
  expect(await invoke(a, randomUUID(), id)).toBe("");
  await vi.advanceTimersByTimeAsync(40);
  expect(await foreground).toBe("那检查完告诉我结果。");
  expect(await background).toBe(action === "保留" ? "那检查完告诉我结果。" : "");
  expect(await invoke(a, randomUUID(), id, desktopEvent(9, true))).toBe("");
  expect(completeSimple).toHaveBeenCalledOnce();
  expect(event.sender.listenerCount("destroyed") + front.sender.listenerCount("destroyed")).toBe(0);
});

it("最后一个订阅窗口离开即取消，其他窗口无法重启已消费的预测", async () => {
  const { a, event, invoke, completeSimple } = backgroundFixture();
  const front = desktopEvent(8, true);
  const id = a.prediction.id;
  const second = randomUUID();
  const background = invoke(a);
  const foreground = invoke(a, second, id, front);
  event.sender.emit("destroyed");
  await handlers.get("agent:cancel-prediction")!(front, second);
  expect(await invoke(a, randomUUID(), id, desktopEvent(9, true))).toBe("");
  await vi.advanceTimersByTimeAsync(350);
  expect(await Promise.all([background, foreground])).toEqual(["", ""]);
  expect(a.session.sessionManager.buildSessionProjection).not.toHaveBeenCalled();
  expect(completeSimple).not.toHaveBeenCalled();
});

it("领取超时只拒绝新窗口，原请求继续。共享结果也会校验本轮状态", async () => {
  const { a, b, invoke, completeSimple } = backgroundFixture();
  const front = desktopEvent(8, true);
  const id = a.prediction.id;
  const secondId = b.prediction.id;
  await vi.advanceTimersByTimeAsync(29_700);
  const first = invoke(a);
  const second = invoke(b);
  const shared = invoke(b, randomUUID(), secondId, front);
  await vi.advanceTimersByTimeAsync(310);
  expect(await invoke(a, randomUUID(), id, front)).toBe("");
  b.abortController = new AbortController();
  await vi.advanceTimersByTimeAsync(40);
  expect(await first).toBe("那检查完告诉我结果。");
  expect(await Promise.all([second, shared])).toEqual(["", ""]);
  expect(completeSimple).toHaveBeenCalledTimes(2);
});

it.each(["关闭窗口", "停止本轮", "更换轮次", "关闭设置", "切换设置", "新请求"])("防抖期间%s时丢弃旧预测", async action => {
  const { a, b, event, invoke, completeSimple, settings } = backgroundFixture();
  const one = invoke(a);
  const two = invoke(b);
  if (action === "关闭窗口") event.sender.emit("destroyed");
  if (action === "停止本轮") a.abortController.abort();
  if (action === "更换轮次") a.abortController = new AbortController();
  if (action === "关闭设置") settings.composerPredictions = false;
  if (action === "切换设置") cancelBackgroundPrediction();
  if (action === "新请求") cancelBackgroundPrediction("a");
  await vi.advanceTimersByTimeAsync(350);
  expect(await one).toBe("");
  expect(a.session.sessionManager.buildSessionProjection).not.toHaveBeenCalled();
  const survives = ["停止本轮", "更换轮次", "新请求"].includes(action);
  expect(await two).toBe(survives ? "那检查完告诉我结果。" : "");
  expect(completeSimple).toHaveBeenCalledTimes(survives ? 1 : 0);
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
