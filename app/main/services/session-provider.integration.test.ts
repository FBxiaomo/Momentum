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
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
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

    // 走真实 SDK 的空闲释放与恢复路径，发送和释放重叠时也必须沿用原会话与供应商。
    const visibility = await import("./session-visibility");
    store.saveSettings({ ...store.getSettings(), performanceMode: "lite" });
    visibility.setDesktopSessions(43, [one.sessionId, two.sessionId], undefined, undefined, one.sessionId);
    try {
      const previous = service.findActiveChat(two.sessionId)!;
      vi.advanceTimersByTime(60_000);
      expect(previous.abortController.signal.aborted).toBe(true);
      const next = await service.sendMessage(cwd, "after idle", two.sessionId, "readonly", undefined);
      expect(next.chatId).not.toBe(previous.chatId);
      expect(next.sessionId).toBe(two.sessionId);
      expect(service.findActiveChat(one.sessionId)?.chatId).toBe(one.chatId);
      expect(launch.mock.calls[3]![0].sessionId).toBe(two.sessionId);
      expect(launch.mock.calls[3]![0].model?.baseUrl).toBe(b.baseUrl);
      expect(launch.mock.calls[3]![0].sessionManager.getEntries()).toContainEqual(
        expect.objectContaining({ type: "message", message: expect.objectContaining({ content: "two" }) }));
    } finally { visibility.removeDesktopSessions(43); }
  } finally {
    await service?.shutdown();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60000);

it("recovers from 429, disconnects and empty replies without replaying tools, and stops on 401 or a second empty reply", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-request-chat-"));
  vi.stubEnv("MOMENTUM_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "agent"));
  vi.resetModules();
  let service: import("./agent-service").AgentService | undefined;
  let calls = 0;
  const requests: { reasoning_effort?: string; messages: { role: string; tool_call_id?: string; content: unknown }[] }[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    calls++;
    if (calls === 1) {
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "3" });
      res.end(JSON.stringify({ error: { message: "Rate limited" } }));
    } else if (calls === 4 || calls === 7) {
      const delta = { role: "assistant", tool_calls: [{ index: 0, id: "read_once", type: "function",
        function: { name: "read", arguments: JSON.stringify({ path: "evidence.txt" }) } }] };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("data: " + JSON.stringify({ id: "chat", choices: [{ index: 0, delta, finish_reason: "tool_calls" }] }) + "\n\ndata: [DONE]\n\n");
    } else if (calls === 5) {
      res.destroy();
    } else if (calls === 8 || calls === 10 || calls === 11) {
      const delta = { role: "assistant", reasoning_content: "thinking-only" };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("data: " + JSON.stringify({ id: "chat", choices: [{ index: 0, delta, finish_reason: "stop" }],
        usage: { prompt_tokens: 200, completion_tokens: 32000, completion_tokens_details: { reasoning_tokens: 32000 } },
      }) + "\n\ndata: [DONE]\n\n");
    } else if (calls === 2 || calls === 6 || calls === 9) {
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
      extraModels: [{ id: "chat", name: "Chat", contextWindow: 128000, maxTokens: 32768, reasoning: true }],
      requestPolicy: requestPolicy({ retries: 1 }),
    };
    await config.saveProviders({ ...config.view().apiProviders, current: local.id, configs: { [local.id]: local } });
    service = new AgentService(store);
    vi.spyOn(service as unknown as { buildExtraTools(): Promise<unknown> }, "buildExtraTools")
      .mockResolvedValue({
        tools: [], memoryInstalled: false,
        canUseTool: async (tool: string, input: Record<string, unknown>) =>
          tool === "read" && input.path === "evidence.txt"
            ? { behavior: "allow", updatedInput: input }
            : { behavior: "deny", message: "Unexpected fixture tool" },
      });
    const cwd = path.join(root, "project");
    const turn = async (text: string) => {
      const { sessionId } = await service!.sendMessage(cwd, text, null, "readonly", undefined, undefined, undefined, "high");
      const events = () => service!.peekBufferedStream(sessionId) as PiChatEvent[];
      await vi.waitFor(() => expect(events().some(e => e.type === "turn_end")).toBe(true), { timeout: 15000 });
      return events();
    };
    const recovered = await turn("first");
    expect(recovered.filter(e => e.type === "turn_start")).toHaveLength(1);
    expect(recovered.filter(e => e.type === "error")).toHaveLength(0);
    expect(recovered).toContainEqual(expect.objectContaining({ type: "retry_state", retryAttempt: 1, retryMaxAttempts: 1, retryPhase: "start", retryReason: "rateLimit" }));
    expect(recovered).toContainEqual(expect.objectContaining({ type: "retry_state", retrySuccess: true, retryPhase: "end" }));
    expect(recovered).toContainEqual(expect.objectContaining({ type: "turn_end", outcome: "completed" }));
    expect(calls).toBe(2);
    const rejected = await turn("second");
    expect(rejected.filter(e => e.type === "error")).toHaveLength(1);
    expect(rejected.filter(e => e.type === "retry_state")).toHaveLength(0);
    expect(calls).toBe(3);

    fs.mkdirSync(cwd, { recursive: true });
    fs.writeFileSync(path.join(cwd, "evidence.txt"), "retained-result");
    const afterTool = await turn("Read evidence.txt");
    expect(afterTool).toContainEqual(expect.objectContaining({ type: "turn_end", outcome: "completed" }));
    expect(afterTool.filter(event => event.type === "tool_done" && event.toolName === "read")).toHaveLength(1);
    expect(calls).toBe(6);
    for (const request of requests.slice(4)) {
      expect(request.messages.filter(m => m.role === "tool")).toEqual([
        expect.objectContaining({ tool_call_id: "read_once", content: expect.stringContaining("retained-result") }),
      ]);
    }
    const resumed = await turn("Read evidence.txt and report");
    expect(resumed.filter(e => e.type === "tool_done" && e.toolName === "read")).toHaveLength(1);
    expect(resumed.filter(e => e.type === "error")).toHaveLength(0);
    expect(resumed.filter(e => e.type === "message_start")).toHaveLength(2);
    expect(resumed).toContainEqual(expect.objectContaining({ type: "turn_end", outcome: "completed" }));
    expect(resumed).toContainEqual(expect.objectContaining({ type: "retry_state", retryPhase: "start", retryReason: "emptyReply" }));
    expect(requests[7]?.reasoning_effort).toBe("high");
    expect(requests[8]?.reasoning_effort).toBe("medium");
    expect(requests[8]?.messages.filter(m => m.role === "tool")).toEqual([
      expect.objectContaining({ tool_call_id: "read_once", content: expect.stringContaining("retained-result") }),
    ]);
    expect(JSON.stringify(requests[8])).not.toContain("thinking-only");
    expect(JSON.stringify(requests[8])).toContain("已有工具结果");
    const session = service.findActiveChat(resumed[0]!.sessionId)!.session!;
    expect(session.thinkingLevel).toBe("high");
    expect(session.messages.filter(m => m.role === "assistant")).toHaveLength(2);
    expect(JSON.stringify(session.messages)).not.toContain("thinking-only");
    const exhausted = await turn("Answer directly");
    expect(exhausted.filter(e => e.type === "error")).toHaveLength(1);
    expect(exhausted.filter(e => e.type === "turn_end").map(e => e.outcome)).toEqual(["failed"]);
    expect(exhausted).toContainEqual(expect.objectContaining({ type: "message", details: { emptyReply: true } }));
    expect(calls).toBe(11);
    const { flushMetrics } = await import("./performance-metrics");
    await flushMetrics();
    const log = path.join(root, "metrics");
    const attempts = fs.readdirSync(log).flatMap(file => fs.readFileSync(path.join(log, file), "utf8")
      .trim().split("\n").map(line => JSON.parse(line))).filter(row => row.event === "model_attempt_metrics");
    expect(attempts.map(a => a.httpStatus)).toEqual([429, 200, 401, 200, null, 200, 200, 200, 200, 200, 200]);
    const emptyAttempts = attempts.filter(a => a.errorCode === "MODEL_EMPTY_REPLY");
    expect(emptyAttempts).toHaveLength(3);
    expect(emptyAttempts[0]).toMatchObject({ outputTokens: 32000, reasoningTokens: 32000 });
    expect(attempts[4].requestId).toBe(attempts[5].requestId);
    expect(attempts[5]).toMatchObject({ attempt: 2, headersMs: expect.any(Number), firstTokenMs: expect.any(Number),
      totalMs: expect.any(Number), maxIdleMs: expect.any(Number) });
    expect(JSON.stringify(attempts)).not.toMatch(/retained-result|evidence.txt|fixture/);
  } finally {
    await service?.shutdown();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60000);
