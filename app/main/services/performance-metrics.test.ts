import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createStreamMetrics } from "../../preload/stream-metrics";
import { measureChatMarkdown, monitorChatRendering, recordChatCommit, sampleChatPaint } from "../../renderer/src/lib/render-metrics";
import { requestPolicy } from "../../shared/request-policy";
import { PromptBridgeController, type AgentPromptBridgeHost } from "./agent/prompt-bridge";
import type { ActiveChat } from "./agent/session-types";
import { installRequestRecovery, RequestRecovery } from "./request-recovery";
import { requestScope } from "./request-scheduler";
import { installSystemProxyFetch } from "./system-proxy";
import { createPiSession, disposePiSession } from "./pi-session";
import { getModelRuntime } from "./pi-init";
import { AgentPermissionService } from "./permission/agent-permission-service";
import { autoReviewService, clearReviewState } from "./permission/auto-review";
import { createTurnMetrics, flushMetrics, metricRecord, modelError, opaqueId, toolError, writeMetric } from "./performance-metrics";
import type { Store } from "./store";

const desktop = vi.hoisted(() => ({ send: vi.fn(), on: vi.fn(), once: vi.fn() }));
vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  net: { isOnline: () => true },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false,
    webContents: { ...desktop, id: 1, isDestroyed: () => false } }] },
}));
vi.mock("./pi-init", async importOriginal => ({
  ...await importOriginal<typeof import("./pi-init")>(), getModelRuntime: vi.fn(),
}));

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "momentum-metrics-"));
  vi.stubEnv("MOMENTUM_HOME", home);
});
afterEach(async () => {
  vi.useRealTimers();
  autoReviewService.configure({ executor: null });
  await flushMetrics();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  desktop.send.mockReset();
  await rm(home, { recursive: true, force: true });
});

it.each([
  ["Validation failed for tool write", "TOOL_ARGUMENT_INVALID"],
  ["Tool extra-tool not found", "TOOL_UNAVAILABLE_IN_MODE"],
  ["Tool execution was blocked", "PERMISSION_DENIED"],
  ["UnexpectedToken ParserError", "SHELL_SYNTAX_ERROR"],
  ["Could not find edits[0] in README", "EDIT_MATCH_FAILED"],
  ["Operation aborted", "PROCESS_ABORTED"],
])("classifies %s as %s", (error, code) => expect(toolError(error)).toBe(code));

it("only persists allowlisted values and classifies model retry failures", () => {
  expect(modelError("429 with credential")).toBe("MODEL_RATE_LIMIT");
  expect(modelError("provider timeout")).toBe("MODEL_REQUEST_TIMEOUT");
  expect(metricRecord("model_attempt_metrics", { timeoutStage: "firstOutput", totalMs: 301000 }))
    .toMatchObject({ timeoutStage: "firstOutput", totalMs: 301000 });
  expect(metricRecord("model_attempt_metrics", { timeoutStage: "SECRET" })).not.toHaveProperty("timeoutStage");
  expect(metricRecord("model_attempt_metrics", { route: "proxy", transportFailure: "tlsReset" }))
    .toMatchObject({ route: "proxy", transportFailure: "tlsReset" });
  expect(JSON.stringify(metricRecord("model_attempt_metrics", { route: "https://SECRET", transportFailure: "SECRET" }))).not.toContain("SECRET");
  const row = JSON.stringify(metricRecord("tool_execution_metrics", {
    sessionId: "PRIVATE-DIRECTORY", command: "SECRET", stdout: "SECRET", exitCode: 7,
    environment: { API_KEY: "SECRET" }, permissionCheckMs: Infinity, toolCallId: opaqueId("SECRET"),
    errorCode: "PROCESS_EXIT_NONZERO",
  }));
  expect(row).not.toMatch(/SECRET|PRIVATE-DIRECTORY|"environment"|"command"/);
  expect(JSON.parse(row)).toMatchObject({ exitCode: 7, permissionCheckMs: null, errorCode: "PROCESS_EXIT_NONZERO" });
});

it("correlates a reset with its own fetch route without persisting the endpoint or error message", async () => {
  const ai = await import("@earendil-works/pi-ai");
  const model = { id: "test", provider: "provider", api: "openai-completions", contextWindow: 10000,
    baseUrl: "https://secret.example.invalid" } as Parameters<RequestRecovery["stream"]>[0];
  const target = { fetch: vi.fn(async () => { throw new Error("ECONNRESET before secure TLS connection SECRET"); }) as typeof fetch };
  installSystemProxyFetch({ env: { HTTPS_PROXY: "http://user:SECRET@proxy.invalid:8080" }, target, createAgent: async () => ({}) });
  const recovery = new RequestRecovery(ai, () => requestPolicy({ retries: 0 }));
  await requestScope.run({ priority: 0, metrics: createTurnMetrics("private") }, () => recovery.stream(model, {}, () => {
    const stream = ai.createAssistantMessageEventStream();
    void target.fetch(model.baseUrl).catch((error: Error) => {
      stream.push({ type: "error", reason: "error", error: fauxAssistantMessage([], { stopReason: "error", errorMessage: error.message }) });
    });
    return stream;
  }).result());
  await flushMetrics();
  const dir = path.join(home, "metrics");
  const raw = await readFile(path.join(dir, (await readdir(dir))[0]!), "utf8");
  expect(raw).not.toMatch(/secret|\.invalid/i);
  expect(JSON.parse(raw.split("\n")[0]!)).toMatchObject({ event: "model_attempt_metrics", route: "proxy", transportFailure: "tlsReset" });
});

it("separates gateway errors from an interrupted local stream and never retries after reasoning starts", async () => {
  const ai = await import("@earendil-works/pi-ai");
  const model = { id: "test", provider: "provider", api: "openai-completions", contextWindow: 10000,
    baseUrl: "http://127.0.0.1:8123" } as Parameters<RequestRecovery["stream"]>[0];
  const recovery = new RequestRecovery(ai, () => requestPolicy({ retries: 2 }));
  const reportRequest = vi.fn();
  const projection = { foldedImages: 4, foldedToolResults: 8, toolBytesSaved: 82000 };
  let calls = 0;
  const result = await requestScope.run({ priority: 0, metrics: { ...createTurnMetrics("test"), projection, reportRequest } }, () =>
    recovery.stream(model, {}, options => {
      const stream = ai.createAssistantMessageEventStream();
      const status = ++calls === 1 ? 502 : 200;
      void options.onResponse?.({ status, headers: {} }, model);
      if (status === 200) {
        const partial = fauxAssistantMessage([{ type: "thinking", thinking: "working" }]);
        stream.push({ type: "thinking_delta", contentIndex: 0, delta: "working", partial });
      }
      stream.push({ type: "error", reason: "error", error: fauxAssistantMessage([], { stopReason: "error",
        errorMessage: status === 502 ? "getaddrinfo ENOTFOUND SECRET" : "sse transport error: terminated" }) });
      return stream;
    }).result());
  expect(calls).toBe(2);
  expect(result).toMatchObject({ stopReason: "error", content: [{ type: "thinking" }] });
  expect(reportRequest.mock.calls[0]![0]).toMatchObject({ localEndpoint: true, httpStatus: 502, interrupted: false });
  expect(reportRequest.mock.calls[1]![0]).toMatchObject({ localEndpoint: true, httpStatus: 200, interrupted: true,
    lastGatewayStatus: 502, firstOutputMs: expect.any(Number) });
  await flushMetrics();
  const dir = path.join(home, "metrics");
  const raw = await readFile(path.join(dir, (await readdir(dir))[0]!), "utf8");
  expect(raw).not.toMatch(/SECRET|127\.0\.0\.1|transportFailure|working/);
  expect(raw.split("\n").slice(0, 2).map(line => JSON.parse(line))).toMatchObject([
    { httpStatus: 502, localEndpoint: true, interrupted: false }, { httpStatus: 200, localEndpoint: true, interrupted: true },
  ]);
});

it("carries an actual 502 and a broken SSE stream through Pi to the chat and its statistics", async () => {
  let requests = 0;
  const server = createServer((req, res) => {
    req.resume();
    if (++requests === 1) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "getaddrinfo ENOTFOUND fixture.invalid" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write('data: {"id":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"partial"}}]}\n\n');
    setTimeout(() => res.destroy(), 90);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing HTTP port");
    const modelsPath = path.join(home, "models.json");
    await writeFile(modelsPath, JSON.stringify({ providers: { fixture: {
      api: "openai-completions", baseUrl: "http://127.0.0.1:" + address.port + "/v1", apiKey: "fixture-only",
      models: [{ id: "demo", name: "Demo", contextWindow: 128000, maxTokens: 2000, input: ["text"] }],
    } } }));
    const runtime = await ModelRuntime.create({ modelsPath, authPath: path.join(home, "auth.json"), allowModelNetwork: false });
    await installRequestRecovery(runtime, { fixture: { requestPolicy: requestPolicy({ retries: 2 }) } });
    vi.mocked(getModelRuntime).mockResolvedValue(runtime);
    const session = await createPiSession({ cwd: home, agentDir: home, sessionDir: home, model: runtime.getModel("fixture", "demo")!,
      store: {} as Store, deliveryMode: "conversation", permissionMode: "readonly" });
    try {
      const host = { activePromptSessions: new Set(), memory: { frontActivity() {}, frontIdle() {}, async capture() {} },
        memoryContext() {}, onPersistedMessage() {}, bufferEvent() {}, isShuttingDown: () => false,
        consumeDeferredModelRefresh: () => false } as unknown as AgentPromptBridgeHost;
      const chat = { session, abortController: new AbortController(), firstUsageLogged: true, projectPath: home } as ActiveChat;
      expect(await new PromptBridgeController(host).promptAndBridge(session, "local-test", "chat", "fixture", chat)).toBe(false);
      expect(requests).toBe(2);
      expect(chat.lastModelRequest).toMatchObject({ localEndpoint: true, httpStatus: 200, lastGatewayStatus: 502,
        interrupted: true, firstOutputMs: expect.any(Number), requestBytes: expect.any(Number) });
      const errors = desktop.send.mock.calls.filter(([channel, packet]) => channel === "agent:stream" && packet.type === "error");
      expect(errors.map(([, packet]) => packet.message)).toEqual(["已收到本机服务的部分输出，随后回复中断"]);
    } finally { await disposePiSession(session); }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 30000);

it("separates the local POST write from an actual HTTP server delaying response headers", async () => {
  const ai = await import("@earendil-works/pi-ai");
  const server = createServer((req, res) => {
    req.on("end", () => setTimeout(() => res.end("ok"), 60));
    req.resume();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Missing test server");
    const model = { id: "test", provider: "provider", api: "openai-completions", contextWindow: 10000,
      baseUrl: "http://127.0.0.1:" + addr.port } as Parameters<RequestRecovery["stream"]>[0];
    const recovery = new RequestRecovery(ai, () => requestPolicy({ retries: 0 }));
    const reportRequest = vi.fn();
    const projection = { foldedImages: 4, foldedToolResults: 8, toolBytesSaved: 82000 };
    const result = await requestScope.run({ priority: 0, metrics: { ...createTurnMetrics("test"), projection, reportRequest } }, () =>
      recovery.stream(model, {}, options => {
        const stream = ai.createAssistantMessageEventStream();
        void fetch(model.baseUrl, { method: "POST", body: "PRIVATE".repeat(50000), signal: options.signal }).then(async response => {
          await options.onResponse?.({ status: response.status, headers: {} }, model);
          stream.push({ type: "done", reason: "stop", message: fauxAssistantMessage(await response.text()) });
        }).catch((error: Error) => stream.push({ type: "error", reason: "error",
          error: fauxAssistantMessage([], { stopReason: "error", errorMessage: error.message }) }));
        return stream;
      }).result());
    expect(result.stopReason).toBe("stop");
    await flushMetrics();
    const dir = path.join(home, "metrics");
    const raw = await readFile(path.join(dir, (await readdir(dir))[0]!), "utf8");
    expect(raw).not.toMatch(/PRIVATE|127\.0\.0\.1/);
    const row = JSON.parse(raw.split("\n")[0]!);
    expect(row.requestBytes).toBe(350000);
    expect(reportRequest).toHaveBeenCalledWith(expect.objectContaining({ ...projection, requestBytes: 350000 }));
    expect(reportRequest.mock.calls[0]![0].waitForHeadersMs).toBeGreaterThanOrEqual(45);
    expect(JSON.parse(raw.split("\n")[1]!)).toMatchObject(projection);
    expect(row.sendStartMs).toBeGreaterThanOrEqual(0);
    expect(row.bodySentMs).toBeGreaterThanOrEqual(row.sendStartMs);
    expect(row.wireHeadersMs - row.bodySentMs).toBeGreaterThanOrEqual(45);
    expect(row.headersMs).toBeGreaterThanOrEqual(row.wireHeadersMs);
  } finally { server.close(); server.closeAllConnections(); }
});

it("discards failed writes and resumes when the output directory is available", async () => {
  const dir = path.join(home, "metrics");
  await writeFile(dir, "occupied");
  writeMetric("tool_execution_metrics", { totalMs: 99, errorCode: "PROCESS_TIMEOUT" });
  await flushMetrics();
  expect(await readFile(dir, "utf8")).toBe("occupied");
  await rm(dir);
  writeMetric("tool_execution_metrics", { totalMs: 3, errorCode: "PROCESS_ABORTED" });
  await flushMetrics();
  const [file] = await readdir(dir);
  const row = JSON.parse(await readFile(path.join(dir, file!), "utf8"));
  expect(row).toMatchObject({ totalMs: 3, errorCode: "PROCESS_ABORTED" });
});

it("aggregates 3000 events in three windows, sharing one timer and cleaning it up", () => {
  vi.useFakeTimers();
  const sampler = createStreamMetrics();
  let snapshot: ReturnType<typeof sampler.take>;
  const report = vi.fn();
  const port = { takeStream: () => { snapshot = sampler.take(); return snapshot; },
    reportRenderer: (value: object) => report({ ...value, ...snapshot }) };
  const stop1 = monitorChatRendering(port)!;
  const stop2 = monitorChatRendering(port)!;
  for (let second = 0; second < 3; second++) {
    for (let i = 0; i < 1000; i++) sampler.record({ partial: true, blocks: [{ text: "汉".repeat(16_000) }] });
    measureChatMarkdown(() => "parse");
    vi.advanceTimersByTime(999);
    expect(report).toHaveBeenCalledTimes(second);
    vi.advanceTimersByTime(1);
    expect(report).toHaveBeenCalledTimes(second + 1);
    expect(report.mock.lastCall?.[0]).toMatchObject({ streamEventsPerSecond: expect.any(Number),
      ipcBytesPerSecond: expect.any(Number) });
  }
  stop1();
  stop2();
  expect(vi.getTimerCount()).toBe(0);
});

it("samples arrival-to-commit and paint timing once per rendering window", () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  const report = vi.fn();
  const stop = monitorChatRendering({ takeStream: () => ({ streamEventsPerSecond: 1 }), reportRenderer: report })!;
  sampleChatPaint("chat");
  vi.advanceTimersByTime(2);
  recordChatCommit("different chat");
  recordChatCommit("chat");
  for (let i = 0; i < 100; i++) sampleChatPaint("chat");
  vi.advanceTimersByTime(998);
  expect(report).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ reactCommitMs: 2, paintLagMs: 34 }));
  stop();
  expect(vi.getTimerCount()).toBe(0);
  vi.unstubAllGlobals();
});

it.skipIf(process.platform !== "win32")("correlates a real SDK tool round with model, review, Shell and renderer rows", async () => {
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(home, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "perf-fixture", models: [{ id: "demo" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  await installRequestRecovery(runtime, { "perf-fixture": { requestPolicy: requestPolicy({ retries: 0 }) } });
  vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const secret = "sk-fake-DO-NOT-LOG-099876";
  const rawToolId = "private-tool-id-" + secret;
  const model = runtime.getModel("perf-fixture", "demo")!;
  const sessionId = "private-session-" + secret;
  const canUseTool = new AgentPermissionService().createCanUseTool(sessionId, home, undefined, {
    mode: "auto-review", userGoal: "private goal " + secret, guard() {},
  });
  const review = vi.fn(async () => JSON.stringify({ allow: true, reason: "private review reason " + secret }));
  autoReviewService.configure({ executor: review });
  const reference = vi.fn(async () => {
    await new Promise(resolve => setTimeout(resolve, 10));
    return undefined;
  });
  const session = await createPiSession({ cwd: home, agentDir: home, sessionDir: home, model,
    store: {} as Store, deliveryMode: "task", permissionMode: "auto-review", canUseTool, getMemoryReference: reference });
  const sampler = createStreamMetrics();
  desktop.send.mockImplementation((channel, packet) => {
    if (channel === "agent:stream" && packet && typeof packet === "object") sampler.record(packet);
  });
  const host = { activePromptSessions: new Set(), memory: { frontActivity() {}, frontIdle() {} },
    bufferEvent() {}, isShuttingDown: () => false, consumeDeferredModelRefresh: () => false } as unknown as AgentPromptBridgeHost;
  const bridge = new PromptBridgeController(host);
  try {
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("powershell", {
        command: "Write-Output '" + secret + "'; [Console]::Error.WriteLine('stderr'); exit 7",
      }, { id: rawToolId }), { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    expect(await bridge.promptAndBridge(session, sessionId, "chat", "private prompt " + secret)).toBe(true);
    expect(reference).toHaveBeenCalledOnce();
    expect(review).toHaveBeenCalledOnce();
    // Replay a window containing only the first model request to verify the
    // exact IDs, as a real summary intentionally drops requestId in mixed windows.
    const packet = desktop.send.mock.calls.find(([channel, data]) =>
      channel === "agent:stream" && data.metricIds?.requestId && data.blocks?.some((block: { type: string }) => block.type === "tool_use"))?.[1];
    expect(packet).toBeDefined();
    sampler.take();
    vi.useFakeTimers();
    let sample: ReturnType<typeof sampler.take>;
    const stop = monitorChatRendering({
      takeStream: () => { sample = sampler.take(); return sample; },
      reportRenderer: data => writeMetric("renderer_metrics", { ...data, ...sample }),
    })!;
    sampler.record(packet);
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    vi.useRealTimers();
    await flushMetrics();
    const file = (await readdir(path.join(home, "metrics")))[0]!;
    const mainLog = await readFile(path.join(home, "metrics", file), "utf8");
    const auditLog = await readFile(path.join(home, "auto-review", "history.jsonl"), "utf8");
    const rows = mainLog.trim().split("\n").map(line => JSON.parse(line));
    const [audit] = auditLog.trim().split("\n").map(line => JSON.parse(line));
    const tool = rows.find(row => row.event === "tool_execution_metrics");
    const ids = { sessionId: opaqueId(sessionId), turnId: tool.turnId, requestId: tool.requestId };
    expect(typeof ids.requestId).toBe("string");
    expect(tool).toMatchObject({ ...ids, toolCallId: opaqueId(rawToolId), exitCode: 7,
      timedOut: false, truncated: false, errorCode: "PROCESS_EXIT_NONZERO" });
    for (const field of ["permissionCheckMs", "reviewMs", "environmentBuildMs", "sandboxPrepareMs", "spawnMs", "firstOutputMs",
      "executionMs", "totalMs", "stdoutBytes", "stderrBytes"]) expect(typeof tool[field], field).toBe("number");
    expect(audit).toMatchObject({ ...ids, toolCallId: tool.toolCallId, outcome: "allow", ms: tool.reviewMs });
    const request = rows.find(row => row.event === "model_request_metrics" && row.requestId === ids.requestId);
    expect(request).toMatchObject({ ...ids, retryCount: 0 });
    for (const field of ["queueMs", "contextBuildMs", "memoryLoadMs", "firstTokenMs", "generationMs",
      "inputTokens", "cacheReadTokens", "outputTokens"]) expect(typeof request[field], field).toBe("number");
    expect(rows.find(row => row.event === "renderer_metrics")).toMatchObject({ ...ids, ipcBytesPerSecond: expect.any(Number) });
    expect(mainLog + auditLog).not.toContain(secret);
    expect(mainLog + auditLog).not.toContain(home);
  } finally {
    clearReviewState(sessionId);
    await disposePiSession(session);
  }
}, 30_000);
