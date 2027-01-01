import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vitest";
import { PromptBridgeController } from "./agent/prompt-bridge";
import type { ActiveChat } from "./agent/session-types";
import type { PiChatEvent } from "./event-bridge";
import { predictionModelKey, type PredictionModel } from "../../shared/composer-prediction";
import { requestScope } from "./request-scheduler";
import { registerPredictionIpc } from "./composer-prediction-ipc";
import { runPrediction } from "./composer-prediction";

const wire = vi.hoisted(() => ({
  native: vi.fn(),
  frames: [] as PiChatEvent[],
  handlers: new Map<string, (event: unknown, input: unknown) => Promise<string>>(),
}));
vi.mock("./native-config", () => ({ getNativeConfig: wire.native }));
vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  ipcMain: { handle: (key: string, handler: never) => wire.handlers.set(key, handler) },
}));
vi.mock("./ipc-broadcast", () => ({
  broadcast: vi.fn(), broadcastDesktop: vi.fn(),
  broadcastEvent: (channel: string, event: PiChatEvent, desktop = event) => {
    if (channel === "agent:stream") wire.frames.push(desktop);
    return { sequence: wire.frames.length };
  },
}));

it.each(["session", "fixed"])("%s 模式独立预测，不切换聊天模型、不写历史，标题更新不影响结果，上下文变更废弃结果", async mode => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-prediction-"));
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(dir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "prediction-fixture", tokensPerSecond: 0, models: [{ id: "chat" }] });
  const other = fauxProvider({ provider: "other-fixture", tokensPerSecond: 0, models: [{ id: "fast" }] });
  const fixed = mode === "fixed";
  const choice: PredictionModel = fixed ? { mode: "fixed", target: { provider: "other-fixture", model: "fast" } } : { mode: "session" };
  runtime.registerNativeProvider(faux.provider);
  runtime.registerNativeProvider(other.provider);
  await runtime.refresh({ allowNetwork: false });
  vi.spyOn(runtime, "hasConfiguredAuth").mockImplementation(provider => ["other-fixture", "prediction-fixture"].includes(provider));
  wire.native.mockResolvedValue({ getRuntime: async () => runtime, modelConfigRevision: () => "revision" });
  const model = runtime.getModel("prediction-fixture", "chat")!;
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: "off" });
  const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, noExtensions: true });
  await resourceLoader.reload();
  const manager = SessionManager.inMemory(dir);
  const { session } = await createAgentSession({
    cwd: dir, agentDir: dir, modelRuntime: runtime, model, resourceLoader, settingsManager, sessionManager: manager, noTools: "builtin",
  });
  try {
    const sessionId = manager.getSessionId();
    const chat: ActiveChat = { projectPath: dir, sessionId, chatId: "chat", session, abortController: new AbortController(),
      firstUsageLogged: true, firstUserMessage: "", assistantUuid: "fixture", eventBuffer: [], compactCount: 0 };
    const activePromptSessions = new Set<string>();
    const getSessionBackend = vi.fn(async () => ({ runtime, model, isCurrent: () => true }));
    const bridge = new PromptBridgeController({
      activePromptSessions, getNamingBackend: getSessionBackend, isShuttingDown: () => false, consumeDeferredModelRefresh: () => false,
      memory: { frontActivity: vi.fn(), frontIdle: vi.fn() } as never, memoryContext: vi.fn(),
      isTrackedProject: () => false, onPersistedMessage: () => false, bufferEvent: vi.fn(), onPromptSettled: vi.fn(),
      refreshActiveSessionsModel: vi.fn(), assertAcceptingWork: vi.fn(), broadcastPostCompactionUsage: vi.fn(),
    });
    registerPredictionIpc({
      getSessionBackend, findActiveChat: () => chat, isSessionRunning: () => activePromptSessions.has(sessionId),
      getChatQueue: () => [],
    } as never, { getSettings: () => ({ composerPredictions: true, composerPredictionModel: choice }) } as never);
    const sender = Object.assign(new EventEmitter(), { id: 1, mainFrame: {}, isFocused: () => false, isDestroyed: () => false });
    const invoke = (predictionId: unknown) => wire.handlers.get("agent:predict-next")!({ sender, senderFrame: sender.mainFrame },
      { sessionId, predictionId, requestId: randomUUID(), modelKey: predictionModelKey(choice) });
    const requestBodies: string[] = [];
    const followUpBodies: string[] = [];
    const complete = vi.spyOn(runtime, "completeSimple");
    const route: string[] = [];
    let reserved: boolean | undefined;
    const predictionProvider = fixed ? other : faux;
    faux.setResponses([fauxAssistantMessage("已定位原因")]);
    predictionProvider.appendResponses([ (context, options, _state, requested) => {
      reserved = requestScope.getStore()?.reserveForegroundRpm;
      requestBodies.push(JSON.stringify(context.messages));
      route.push(requested.provider, requested.id, options?.sessionId ?? "");
      session.setSessionName("自动标题");
      return fauxAssistantMessage("跑一下相关测试");
    } ]);
    faux.appendResponses([context => {
      followUpBodies.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("测试通过");
    }]);
    predictionProvider.appendResponses([() => {
      manager.appendContextEdit(manager.getLeafId()!, null);
      return fauxAssistantMessage("这是过期的预测");
    }]);
    faux.appendResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "fixture failure" })]);
    const turn = async (prompt: string) => {
      wire.frames.length = 0;
      await bridge.promptAndBridge(session, sessionId, chat.chatId, prompt, chat);
      const end = wire.frames.find(event => event.type === "turn_end");
      expect(end).toBeDefined();
      return end?.details?.predictionId;
    };
    const before = Date.now();
    const first = await turn("检查问题");
    expect(first).toBeTruthy();
    expect(chat.prediction?.expires).toBeGreaterThanOrEqual(before + 30_000);
    expect(chat.prediction?.expires).toBeLessThanOrEqual(Date.now() + 30_000);
    const result = await invoke(first);
    expect(requestBodies).toHaveLength(1);
    expect(requestBodies[0]).toContain("已定位原因");
    expect(result).toBe("跑一下相关测试");
    expect(route).toEqual(fixed ? ["other-fixture", "fast", ""] : ["prediction-fixture", "chat", ""]);
    expect(complete).toHaveBeenCalledOnce();
    const [, payload, options] = complete.mock.calls[0]!;
    expect(payload.tools).toBeUndefined();
    expect(payload.messages).toHaveLength(1);
    expect(payload.messages[0]?.role).toBe("user");
    expect(options?.sessionId).toBeUndefined();
    expect(options?.reasoning).toBe("off");
    expect(options).toMatchObject({ disableContinuation: true, maxRetries: 0, cacheRetention: "none" });
    expect(reserved).toBe(!fixed);
    expect(session.model?.provider).toBe("prediction-fixture");
    expect(session.model?.id).toBe("chat");
    expect(getSessionBackend).toHaveBeenCalledTimes(fixed ? 0 : 1);
    expect(await invoke(first)).toBe("");
    expect(JSON.stringify(manager.buildSessionProjection().messages)).not.toContain(result);

    // 两个预测均已发出。当前会话开始新一轮，只应取消本会话的旧请求。
    let finish!: () => void;
    const hold = new Promise<void>(resolve => { finish = resolve; });
    const completeSimple = vi.fn(async () => { await hold; return fauxAssistantMessage("那最后结果怎么样？"); });
    const pending = (id: string) => runPrediction({ sessionId: id, readContext: () => "检查进展" },
      async () => ({ model, runtime: { completeSimple }, isCurrent: () => true }), () => true, new AbortController());
    const current = pending(sessionId);
    const background = pending("other");
    await vi.waitFor(() => expect(completeSimple).toHaveBeenCalledTimes(2));
    const second = await turn("运行测试");
    finish();
    expect((await current).outcome).toBe("cancelled");
    expect((await background).outcome).toBe("ready");
    expect(followUpBodies).toHaveLength(1);
    expect(followUpBodies[0]).not.toContain("跑一下相关测试");
    expect(followUpBodies[0]).toContain("运行测试");
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect(await invoke(second)).toBe("");
    expect(await turn("失败示例")).toBeUndefined();
  } finally {
    session.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
