import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createStreamMetrics } from "../../preload/stream-metrics";
import { measureChatMarkdown, monitorChatRendering, recordChatCommit, sampleChatPaint } from "../../renderer/src/lib/render-metrics";
import { requestPolicy } from "../../shared/request-policy";
import { PromptBridgeController, type AgentPromptBridgeHost } from "./agent/prompt-bridge";
import { installRequestRecovery } from "./request-recovery";
import { createPiSession, disposePiSession } from "./pi-session";
import { getModelRuntime } from "./pi-init";
import { AgentPermissionService } from "./permission/agent-permission-service";
import { autoReviewService, clearReviewState } from "./permission/auto-review";
import { flushMetrics, metricRecord, modelError, opaqueId, toolError, writeMetric } from "./performance-metrics";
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
  const row = JSON.stringify(metricRecord("tool_execution_metrics", {
    sessionId: "PRIVATE-DIRECTORY", command: "SECRET", stdout: "SECRET", exitCode: 7,
    environment: { API_KEY: "SECRET" }, permissionCheckMs: Infinity, toolCallId: opaqueId("SECRET"),
    errorCode: "PROCESS_EXIT_NONZERO",
  }));
  expect(row).not.toMatch(/SECRET|PRIVATE-DIRECTORY|"environment"|"command"/);
  expect(JSON.parse(row)).toMatchObject({ exitCode: 7, permissionCheckMs: null, errorCode: "PROCESS_EXIT_NONZERO" });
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
