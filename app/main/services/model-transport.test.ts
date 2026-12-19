import { createServer } from "node:http";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { WebSocketServer } from "ws";
import * as ai from "@earendil-works/pi-ai";
import * as codex from "@earendil-works/pi-ai/api/openai-codex-responses";
import type { Api, Model } from "@earendil-works/pi-ai";
import { requestPolicy } from "../../shared/request-policy";
import { createTurnMetrics, flushMetrics } from "./performance-metrics";
import { ModelTransport, type BodyTrace } from "./model-transport";
import { installRequestRecovery, RequestRecovery } from "./request-recovery";
import { requestScope } from "./request-scheduler";

vi.mock("electron", () => ({ net: { isOnline: () => true } }));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const model = { id: "test", provider: "fixture", api: "openai-completions", baseUrl: "https://gateway.invalid/v1" } as Model<Api>;
const url = model.baseUrl + "/chat/completions";
const init = { method: "POST", body: JSON.stringify({ content: "hello".repeat(12000) }), headers: { "content-type": "application/json" } };

it("sends a real Codex WebSocket delta on a matching history and falls back to full input after changes", async () => {
  const ws = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>(resolve => ws.once("listening", resolve));
  const sessionId = "codex-local-only";
  const frames: Array<{ previous_response_id?: string; input: unknown[]; store?: boolean }> = [];
  let connections = 0;
  ws.on("connection", socket => {
    connections++;
    socket.on("message", data => {
      frames.push(JSON.parse(data.toString()));
      const id = "response_" + frames.length;
      const item = { type: "message", id: "msg_" + frames.length, role: "assistant", status: "completed",
        content: [{ type: "output_text", text: "ok", annotations: [] }] };
      socket.send(JSON.stringify({ type: "response.created", response: { id } }));
      socket.send(JSON.stringify({ type: "response.output_item.done", output_index: 0, item }));
      socket.send(JSON.stringify({ type: "response.completed", response: { id, status: "completed", output: [item] } }));
    });
  });
  try {
    const address = ws.address();
    if (!address || typeof address === "string") throw new Error("Missing WebSocket port");
    const local = { ...model, baseUrl: "http://127.0.0.1:" + address.port, api: "openai-codex-responses" as const,
      provider: "openai-codex", input: ["text" as const], contextWindow: 128000, maxTokens: 2048,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
    const token = "test." + Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64") + ".test";
    const recovery = new RequestRecovery(ai, () => requestPolicy({ retries: 0 }));
    const send = (messages: ai.Message[]) => recovery.stream(local, { sessionId }, next =>
      codex.stream(local, ai.normalizeContext({ messages }), { ...next, sessionId, apiKey: token })).result();
    const user = (content: string): ai.Message => ({ role: "user", content, timestamp: 1 });
    const first = user("fixture".repeat(3000));
    const response = await send([first]);
    expect(response.stopReason, response.errorMessage).toBe("stop");
    const followUp = user("next");
    expect((await send([first, response, followUp])).stopReason).toBe("stop");
    expect((await send([user("edited"), response, followUp])).stopReason).toBe("stop");
    expect(connections).toBe(1);
    expect(frames).toHaveLength(3);
    expect(frames[1]).toMatchObject({ previous_response_id: "response_1", store: false });
    expect(frames[1].input).toHaveLength(1);
    expect(JSON.stringify(frames[1])).not.toContain("fixture");
    expect(frames[2].previous_response_id).toBeUndefined();
    expect(JSON.stringify(frames[2])).toContain("edited");
  } finally {
    codex.closeOpenAICodexWebSocketSessions(sessionId);
    codex.resetOpenAICodexWebSocketDebugStats(sessionId);
    for (const client of ws.clients) client.terminate();
    await new Promise<void>(resolve => ws.close(() => resolve()));
  }
}, 15000);

it("uses cached Codex transport only for that SDK API and respects explicit choices", () => {
  const transport = new ModelTransport();
  const codex = { ...model, api: "openai-codex-responses" };
  expect(transport.options(codex, { sessionId: "session" }, {})).toEqual({ transport: "auto" });
  expect(transport.options(codex, { sessionId: "session", transport: "sse" }, {})).toEqual({});
  expect(transport.options(codex, {}, {})).toEqual({});
  expect(transport.options(model, { fetch }, {})).toEqual({});
  expect(transport.options({ ...model, api: "anthropic-messages" }, {}, {})).toEqual({});
  expect(transport.options(model, { sessionId: "session" }, {})).not.toHaveProperty("transport");
});

it.each(["*", "gzip;q=0, br", "zstd;q=0", "gzip;q=oops", "br"])("does not guess capabilities for %s", async header => {
  const target = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response("ok",
    { headers: { "Accept-Encoding": header, "Content-Encoding": "gzip" } }));
  vi.stubGlobal("fetch", target);
  const transport = new ModelTransport();
  for (let i = 0; i < 2; i++) await transport.options(model, {}, {}).fetch!(url, init);
  expect(target.mock.calls.map(c => c[1])).toEqual([init, init]);
});

it("limits compression to negotiated endpoints, avoiding signed requests, tiny bodies and stale capabilities", async () => {
  const target = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response("ok", { headers: { "Accept-Encoding": "gzip;q=1, zstd;q=0.5" } }));
  vi.stubGlobal("fetch", target);
  const transport = new ModelTransport();
  const send = (m = model, endpoint = url, request: RequestInit = init, trace: BodyTrace = {}) =>
    transport.options(m, {}, trace).fetch!(endpoint, request);
  await send();
  await send({ ...model, provider: "different-account" });
  await send(model, url.replace("/v1/", "/v2/"));
  await send(model, url, { ...init, headers: { ...init.headers, "x-signature": "signed" } });
  await send(model, url, { ...init, body: "{}" });
  const trace: BodyTrace = {};
  await send(model, url, init, trace);
  expect(trace.encoding).toBe("gzip");
  expect(trace.requestBytes).toBeLessThan(trace.uncompressedBytes!);
  transport.clear();
  await send();
  expect(target.mock.calls.map(c => new Headers(c[1]?.headers).get("content-encoding"))).toEqual(
    [null, null, null, null, null, "gzip", null]);
});

it.each(["gzip", "zstd"])("negotiates %s through Pi and falls back once on a 415 without modifying history", async encoding => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-body-"));
  vi.stubEnv("MOMENTUM_HOME", root);
  const calls: Array<{ encoding?: string; bytes: number; matches: boolean }> = [];
  const text = "本机模拟请求🚀".repeat(4200);
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(part);
    const body = Buffer.concat(chunks);
    const coded = req.headers["content-encoding"];
    const plain = coded === "gzip" ? gunzipSync(body) : coded === "zstd" ? zstdDecompressSync(body) : body;
    calls.push({ encoding: coded, bytes: body.length, matches: JSON.parse(plain.toString()).messages.at(-1).content === text });
    if (calls.length === 3) {
      res.writeHead(415, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Unsupported content encoding" } }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Accept-Encoding": encoding });
    res.end('data: {"id":"test","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing HTTP port");
    const modelsPath = path.join(root, "models.json");
    await writeFile(modelsPath, JSON.stringify({ providers: { fixture: {
      api: "openai-completions", baseUrl: "http://127.0.0.1:" + address.port + "/v1", apiKey: "fixture-only",
      models: [{ id: "demo", name: "Demo", contextWindow: 128000, maxTokens: 2000, input: ["text"] }],
    } } }));
    const runtime = await ModelRuntime.create({ modelsPath, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
    await installRequestRecovery(runtime, { fixture: { requestPolicy: requestPolicy({ retries: 1 }) } });
    const current = runtime.getModel("fixture", "demo")!;
    const beforeDispatch = vi.fn();
    const send = () => requestScope.run({ priority: 1, metrics: createTurnMetrics("private"), beforeDispatch }, () =>
      runtime.completeSimple(current, { messages: [{ role: "user", content: text, timestamp: 1 }] }, { sessionId: "local-test" }));
    for (let i = 0; i < 4; i++) expect((await send()).stopReason).toBe("stop");
    expect(calls.map(c => c.encoding)).toEqual([undefined, encoding, encoding, undefined, undefined]);
    expect(calls.every(c => c.matches)).toBe(true);
    expect(calls[1].bytes).toBeLessThan(calls[0].bytes / 4);
    expect(beforeDispatch).toHaveBeenCalledTimes(5);
    await flushMetrics();
    const dir = path.join(root, "metrics");
    const raw = await readFile(path.join(dir, (await readdir(dir))[0]!), "utf8");
    expect(raw).not.toMatch(/本机模拟请求|fixture-only|127\.0\.0\.1/);
    const attempts = raw.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.event === "model_attempt_metrics");
    expect(attempts.map(row => row.requestBytes)).toEqual(calls.map(c => c.bytes));
    expect(attempts[1]).toMatchObject({ requestEncoding: encoding, uncompressedBytes: calls[0].bytes });
    expect(attempts[3]).toMatchObject({ requestId: attempts[2].requestId, attempt: 2 });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await flushMetrics();
    await rm(root, { force: true, recursive: true });
  }
}, 30000);
