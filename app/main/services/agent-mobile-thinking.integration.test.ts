import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { AgentService } from "./agent-service";
import { ModelController } from "./agent/model-control";
import { readCache, writeCache } from "./session-cache";
import * as sessions from "./pi-session";
import type { Store } from "./store";
import { MemoryService } from "./memory/service";

const home = vi.hoisted(() => {
  const fs = process.getBuiltinModule("node:fs"), path = process.getBuiltinModule("node:path");
  const root = fs.mkdtempSync(path.join(process.getBuiltinModule("node:os").tmpdir(), "momentum-mobile-level-"));
  vi.stubEnv("MOMENTUM_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", root);
  return root;
});
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => home }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./native-config", () => ({ getNativeConfig: async () => ({ resolveProviderId: (id: string) => id }) }));
vi.mock("./pi-init", () => ({ getModelRuntime: async () => runtime, getActiveModel: async () => runtime.getModel("first", "shared") }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn(), broadcastEvent: vi.fn() }));

let runtime: ModelRuntime;
const services: AgentService[] = [];
const sources = { current: "first", configs: { first: { model: "shared" }, second: { model: "shared" } } };
const store = {
  getSettings: () => ({ apiProviders: sources, memory: { enabled: false, background: false } }),
  getProjects: () => [], getDataDir: () => home,
} as unknown as Store;
beforeAll(async () => {
  runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(home, "auth.json"), allowModelNetwork: false });
  for (const provider of Object.keys(sources.configs)) {
    const faux = fauxProvider({ provider, models: [{ id: "shared", reasoning: true }, { id: "limited", reasoning: false }], tokensPerSecond: 0 });
    runtime.registerNativeProvider(faux.provider);
  }
  await runtime.refresh({ allowNetwork: false });
});
afterEach(async () => {
  for (const service of services.splice(0)) await service.shutdown();
  vi.restoreAllMocks();
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

async function setup() {
  const settings = SettingsManager.inMemory({ defaultProvider: "first", defaultModel: "shared", defaultThinkingLevel: "low" });
  const loader = new DefaultResourceLoader({ cwd: home, agentDir: home, settingsManager: settings, noExtensions: true });
  await loader.reload();
  const { session } = await createAgentSession({ cwd: home, agentDir: home, modelRuntime: runtime,
    model: runtime.getModel("first", "shared"), resourceLoader: loader, settingsManager: settings,
    sessionManager: SessionManager.inMemory(home), noTools: "builtin" });
  expect(session.getAvailableThinkingLevels()).toContain("high");
  vi.spyOn(MemoryService.prototype, "initialize").mockResolvedValue(undefined);
  vi.spyOn(sessions, "createPiSession").mockResolvedValue(session);
  vi.spyOn(sessions, "findPiSessionFile").mockResolvedValue(path.join(home, "cold.jsonl"));
  vi.spyOn(sessions, "resumePiSession").mockResolvedValue(session);
  const service = new AgentService(store);
  services.push(service);
  const host = service as unknown as { buildExtraTools(): Promise<unknown>; launchPrompt(): void; buildSystemPrompt(): string };
  vi.spyOn(host, "buildExtraTools").mockResolvedValue({ tools: [], canUseTool: async () => ({ behavior: "allow" }) });
  vi.spyOn(host, "buildSystemPrompt").mockReturnValue("fixture");
  vi.spyOn(host, "launchPrompt").mockImplementation(() => {});
  return { service, session, settings };
}

it("电脑重启后直接从手机切到同名模型，保留当前会话的高档位和全局默认", async () => {
  const { session, service, settings } = await setup();
  const sid = session.sessionId;
  session.setThinkingLevel("high");
  writeCache(sid, { provider: "first", model: "shared", thinkingLevel: "high" });
  await service.activateSession(sid, home);
  await service.setModel(sid, "shared", "second", () => {});
  expect(session.model?.provider).toBe("second");
  expect(service.getThinkingInfo(sid)?.level).toBe("high");
  expect(readCache(sid)).toMatchObject({ provider: "second", model: "shared", thinkingLevel: "high" });
  expect(settings.getDefaultProvider()).toBe("first");
  expect(settings.getDefaultThinkingLevel()).toBe("low");
});

it("手机新草稿首条消息按真实会话 ID 保存思考档位", async () => {
  const { service, session, settings } = await setup();
  const reply = await service.sendMessage(home, "fixture", null, "readonly", "mobile",
    { provider: "first", model: "shared" }, undefined, "high", undefined, undefined, undefined, () => {});
  expect(session.thinkingLevel).toBe("high");
  expect(readCache(reply.sessionId)?.thinkingLevel).toBe("high");
  expect(settings.getDefaultThinkingLevel()).toBe("low");
});

it("切换至无思考能力的模型时缓存与 SDK 的实际有效档位一致", async () => {
  const { session, service } = await setup();
  const sid = session.sessionId;
  session.setThinkingLevel("high");
  writeCache(sid, { provider: "first", model: "shared", thinkingLevel: "high" });
  await service.activateSession(sid, home);
  await service.setModel(sid, "limited", "second", () => {});
  expect(session.thinkingLevel).toBe("off");
  expect(readCache(sid)?.thinkingLevel).toBe("off");
});

it("没有档位缓存的旧会话从已恢复的 SDK 档位接续", async () => {
  const { session, service } = await setup();
  const sid = session.sessionId;
  session.setThinkingLevel("high");
  writeCache(sid, { provider: "first", model: "shared" });
  await service.activateSession(sid, home);
  await service.setModel(sid, "shared", "second", () => {});
  expect(service.getThinkingInfo(sid)?.level).toBe("high");
  expect(readCache(sid)?.thinkingLevel).toBe("high");
});

it("手机授权中途失效，SDK 与会话缓存都保留原模型与档位", async () => {
  const { session, service } = await setup();
  const sid = session.sessionId;
  session.setThinkingLevel("high");
  writeCache(sid, { provider: "first", model: "shared", thinkingLevel: "high" });
  await service.activateSession(sid, home);
  const guard = vi.fn().mockImplementationOnce(() => {}).mockImplementation(() => { throw Error("失效"); });
  await expect(service.setModel(sid, "shared", "second", guard)).rejects.toThrow("失效");
  expect(session.model?.provider).toBe("first");
  expect(session.thinkingLevel).toBe("high");
  expect(readCache(sid)).toMatchObject({ provider: "first", model: "shared", thinkingLevel: "high" });
});

it("桌面手动切换仍采用目标模型的独立默认档位", async () => {
  const { session, service, settings } = await setup();
  const sid = session.sessionId;
  settings.setModelThinkingLevel("second", "shared", "medium");
  writeCache(sid, { provider: "first", model: "shared" });
  await service.activateSession(sid, home);
  await service.setModel(sid, "shared", "second");
  expect(session.thinkingLevel).toBe("medium");
  expect(settings.getDefaultProvider()).toBe("first");
  expect(settings.getDefaultThinkingLevel()).toBe("low");
});

it.each(["confirmed", "revoked", "unsupported"] as const)("Mlin 用真实 SDK 核对设置、撤销与回滚 %s", async mode => {
  const { session, service, settings } = await setup();
  const sid = session.sessionId;
  session.setThinkingLevel("high");
  const previous = { provider: "first", model: "shared", thinkingLevel: "high" };
  writeCache(sid, { ...previous, permissionMode: "readonly", memoryMode: "off" });
  await service.activateSession(sid, home);
  const chat = service.findActiveChat(sid)!;
  const controller = new ModelController(store, {
    findActiveChat: id => service.findActiveChat(id), getActiveChats: () => [chat],
    isPromptActive: () => false, deferRefresh: vi.fn(), frontActivity: vi.fn(),
  });
  const next = { provider: "second", model: mode === "unsupported" ? "limited" : "shared", thinkingLevel: "medium" };
  const revision = readCache(sid)?.settingsRevision;
  writeCache(sid, { contextUsage: 42 });
  expect(readCache(sid)?.settingsRevision).toBe(revision);
  const action = controller.applyCoordinatedSettings(chat, next, () => {
    if (mode === "revoked" && session.model?.provider === "second") throw Error("revoked");
  });
  if (mode === "confirmed") await expect(action).resolves.toEqual(next);
  else await expect(action).rejects.toThrow();
  const expected = mode === "confirmed" ? next : previous;
  expect(session.model?.provider).toBe(expected.provider);
  expect(session.model?.id).toBe(expected.model);
  expect(session.thinkingLevel).toBe(expected.thinkingLevel);
  expect(readCache(sid)).toMatchObject({ ...expected, permissionMode: "readonly", memoryMode: "off", contextUsage: 42 });
  expect(settings.getDefaultProvider()).toBe("first");
  expect(settings.getDefaultThinkingLevel()).toBe("low");
});
