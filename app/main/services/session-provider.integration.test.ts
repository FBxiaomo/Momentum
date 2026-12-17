import fs from "node:fs";
import { createServer } from "node:http";
import { requestPolicy } from "../../shared/request-policy";
import type { PiChatEvent } from "./event-bridge";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
}));

it("keeps two SDK sessions on distinct endpoints for the same model id across switching and recovery", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-session-provider-"));
  vi.stubEnv("MOMENTUM_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "agent"));
  vi.resetModules();
  let service: import("./agent-service").AgentService | undefined;
  try {
    const { Store } = await import("./store");
    const { getNativeConfig } = await import("./native-config");
    const { readCache } = await import("./session-cache");
    const { AgentService } = await import("./agent-service");
    const store = new Store(root);
    const config = await getNativeConfig(store);
    const provider = (id: string, port: number) => ({
      id, name: id, presetId: "custom", model: "shared", models: ["shared"], createdAt: 1,
      baseUrl: `http://127.0.0.1:${port}/v1`, apiType: "openai-completions", apiKey: "fixture",
      extraModels: [{ id: "shared", name: "Shared", contextWindow: 64000, maxTokens: 4096 }],
    });
    const a = provider("local-a", 11111), b = provider("local-b", 22222);
    await config.saveProviders({ ...config.view().apiProviders, current: a.id, configs: { [a.id]: a, [b.id]: b } });
    service = new AgentService(store);
    type Session = import("./pi-sdk").AgentSession;
    const host = service as unknown as {
      launchPrompt(session: Session): void;
      buildExtraTools(): Promise<unknown>;
    };
    // Exercise real SDK configuration and session creation. Stop before network I/O.
    const launch = vi.spyOn(host, "launchPrompt").mockImplementation(() => {});
    vi.spyOn(host, "buildExtraTools").mockResolvedValue({ tools: [], memoryInstalled: false });
    const cwd = path.join(root, "project");
    const one = await service.sendMessage(cwd, "one", null, "readonly", undefined, { provider: b.id, model: "shared" });
    const two = await service.sendMessage(cwd, "two", null, "readonly", undefined);
    expect(launch.mock.calls[0]![0].autoRetryEnabled).toBe(false);
    expect(launch.mock.calls[0]![0].model?.baseUrl).toBe(b.baseUrl);
    expect(launch.mock.calls[1]![0].model?.baseUrl).toBe(a.baseUrl);
    expect(readCache(one.sessionId)).toMatchObject({ provider: b.id, model: "shared" });
    await service.setModel(one.sessionId, "shared", a.id);
    await service.setModel(two.sessionId, "shared", b.id);
    await service.refreshActiveSessionsModel();
    expect(launch.mock.calls[0]![0].model?.baseUrl).toBe(a.baseUrl);
    expect(launch.mock.calls[1]![0].model?.baseUrl).toBe(b.baseUrl);
    expect(config.view().apiProviders.current).toBe(a.id);
    expect(readCache(two.sessionId)).toMatchObject({ provider: b.id, model: "shared" });
    launch.mock.calls[1]![0].sessionManager.appendMessage({ role: "user", content: "two", timestamp: Date.now() });
    await service.killChat(two.chatId);
    await service.sendMessage(cwd, "resume", two.sessionId, "readonly", undefined);
    expect(launch.mock.calls[2]![0].sessionId).toBe(two.sessionId);
    expect(launch.mock.calls[2]![0].model?.baseUrl).toBe(b.baseUrl);
  } finally {
    await service?.shutdown();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60000);

it("keeps one chat turn through a real 429 and reports a permanent error just once", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-request-chat-"));
  vi.stubEnv("MOMENTUM_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "agent"));
  vi.resetModules();
  let service: import("./agent-service").AgentService | undefined;
  let calls = 0;
  const server = createServer((req, res) => {
    req.resume();
    calls++;
    if (calls === 1) {
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "3" });
      res.end(JSON.stringify({ error: { message: "Rate limited" } }));
    } else if (calls === 2) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end('data: {"id":"chat","choices":[{"index":0,"delta":{"role":"assistant","content":"recovered"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } else {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid API key" } }));
    }
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No HTTP port");
    const { Store } = await import("./store");
    const { getNativeConfig } = await import("./native-config");
    vi.spyOn(await import("./session-service"), "autoNameSession")
      .mockResolvedValue({ ok: false, reason: "no-model" });
    const { AgentService } = await import("./agent-service");
    const store = new Store(root);
    const config = await getNativeConfig(store);
    const local = {
      id: "test-recovery", name: "Local", presetId: "custom", model: "chat", models: ["chat"], createdAt: 1,
      baseUrl: `http://127.0.0.1:${address.port}/v1`, apiType: "openai-completions", apiKey: "fixture",
      extraModels: [{ id: "chat", name: "Chat", contextWindow: 64000, maxTokens: 4096 }],
      requestPolicy: requestPolicy({ retries: 1 }),
    };
    await config.saveProviders({ ...config.view().apiProviders, current: local.id, configs: { [local.id]: local } });
    service = new AgentService(store);
    vi.spyOn(service as unknown as { buildExtraTools(): Promise<unknown> }, "buildExtraTools")
      .mockResolvedValue({ tools: [], memoryInstalled: false });
    const cwd = path.join(root, "project");
    const turn = async (text: string) => {
      const { sessionId } = await service!.sendMessage(cwd, text, null, "readonly", undefined);
      const events = () => service!.peekBufferedStream(sessionId) as PiChatEvent[];
      await vi.waitFor(() => expect(events().some(e => e.type === "turn_end")).toBe(true), { timeout: 15000 });
      return events();
    };
    const recovered = await turn("first");
    expect(recovered.filter(e => e.type === "turn_start")).toHaveLength(1);
    expect(recovered.filter(e => e.type === "error")).toHaveLength(0);
    expect(recovered).toContainEqual(expect.objectContaining({ type: "retry_state", retryAttempt: 1, retryMaxAttempts: 1, retryPhase: "start" }));
    expect(recovered).toContainEqual(expect.objectContaining({ type: "retry_state", retrySuccess: true, retryPhase: "end" }));
    expect(recovered).toContainEqual(expect.objectContaining({ type: "turn_end", outcome: "completed" }));
    expect(calls).toBe(2);
    const rejected = await turn("second");
    expect(rejected.filter(e => e.type === "error")).toHaveLength(1);
    expect(rejected.filter(e => e.type === "retry_state")).toHaveLength(0);
    expect(calls).toBe(3);
  } finally {
    await service?.shutdown();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60000);
