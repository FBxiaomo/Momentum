import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { continuation } from "../../shared/continuation";
import type { PiChatEvent } from "./event-bridge";

vi.mock("./session-service", async importOriginal => ({
  ...await importOriginal<typeof import("./session-service")>(),
  autoNameSession: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
}));

it.each(["streaming", "same settings", "effort only", "recreated session", "before first token", "during tool execution", "recoverable subagent", "repeated interrupt", "app restart"])("preserves the Pi branch after %s", async phase => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-continue-"));
  vi.stubEnv("MOMENTUM_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "agent"));
  vi.resetModules();
  let service: import("./agent-service").AgentService | undefined;
  const requests: {
    url: string; model: string; messages: { role: string; content: unknown; tool_call_id?: string }[];
    tools: { function: { name: string } }[]; reasoning_effort?: string;
  }[] = [];
  const partial = "Part one before user interrupt";
  const sameSettings = phase === "same settings";
  const effortOnly = phase === "effort only";
  const streaming = phase === "streaming" || phase === "recreated session" || sameSettings || effortOnly;
  const recoverSubagent = phase === "recoverable subagent";
  const repeated = phase === "repeated interrupt";
  const restarting = phase === "app restart";
  const waitBeforeToken = phase === "before first token" || recoverSubagent || repeated || restarting;
  let instruction: string = continuation.content;
  let toolStarted = false;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ ...JSON.parse(body), url: req.url });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (delta: object, finish_reason: string | null) => {
      res.write("data: " + JSON.stringify({ id: "chat", choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
    };
    if (waitBeforeToken && (requests.length === 1 || (repeated && requests.length === 2))) {
      res.flushHeaders();
      return;
    }
    if (requests.length === 1) {
      emit({ role: "assistant", tool_calls: [{ index: 0, id: "call_read", type: "function",
        function: { name: "read", arguments: JSON.stringify({ path: "evidence.txt" }) } }] }, "tool_calls");
    } else if (streaming && requests.length === 2) {
      emit({ role: "assistant", content: partial }, null);
      return; // Keep the stream pending until session.abort() cancels it.
    } else {
      emit({ role: "assistant", content: "Part two completed" }, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No local HTTP port");
    const { Store } = await import("./store");
    const { getNativeConfig } = await import("./native-config");
    const { AgentService } = await import("./agent-service");
    const { checkpointDir, claimTask } = await import("./task/checkpoint");
    const { getPiSessionDir } = await import("./pi-session-dir");
    const { getSessionMessages } = await import("./session-service");
    const store = new Store(root);
    const config = await getNativeConfig(store);
    const provider = (id: string, model: string) => ({
      id, name: id, presetId: "custom", model, models: [model], createdAt: 1,
      baseUrl: `http://127.0.0.1:${address.port}/${id}/v1`, apiType: "openai-completions", apiKey: "fixture",
      extraModels: [{ id: model, name: model, contextWindow: 64000, maxTokens: 4096, reasoning: true }],
    });
    const a = provider("local-a", "model-a"), b = provider("local-b", "model-b");
    await config.saveProviders({ ...config.view().apiProviders, current: a.id, configs: { [a.id]: a, [b.id]: b } });
    service = new AgentService(store);
    const cwd = path.join(root, "project");
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd, "evidence.txt"), "completed-tool-evidence");
    const mode = recoverSubagent ? "standard" : "readonly";
    const { sessionId, chatId } = await service.sendMessage(cwd, "Read evidence.txt and describe it", null, mode, undefined);
    const host = service as unknown as { findActiveChat(id: string): { session: import("./pi-sdk").AgentSession } };
    const session = host.findActiveChat(sessionId).session;
    if (phase === "during tool execution") {
      const read = session.agent.state.tools.find(tool => tool.name === "read")!;
      vi.spyOn(read, "execute").mockImplementation((_id, _params, signal) => new Promise((_resolve, reject) => {
        toolStarted = true;
        signal?.addEventListener("abort", () => reject(new Error("Tool interrupted")), { once: true });
      }));
    }
    const events = () => service!.peekBufferedStream(sessionId) as PiChatEvent[];
    if (waitBeforeToken) await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 15000 });
    else if (phase === "during tool execution") await vi.waitFor(() => expect(toolStarted).toBe(true), { timeout: 15000 });
    else await vi.waitFor(() => expect(events().some(e => e.type === "message" && e.blocks?.some(block => block.text === partial))).toBe(true), { timeout: 15000 });
    expect(service.getChatStatus(sessionId)).toBe("running");
    if (restarting) {
      const text = "Read evidence.txt and describe it";
      expect(service.enqueueChatMessage(sessionId, { text, prompt: text, attaches: [] })).toBe(true);
      const exiting = service;
      await exiting.shutdown();
      expect(exiting.getChatQueue(sessionId)).toEqual([]);

      service = new AgentService(new Store(root));
      const readHistory = () => getSessionMessages(sessionId, cwd);
      expect((await readHistory()).filter(message => message.type === "user")).toEqual([
        expect.objectContaining({ message: expect.objectContaining({ content: [{ type: "text", text }] }) }),
      ]);
      expect(await service.activateSession(sessionId, cwd)).toBeTruthy();
      expect(service.getChatStatus(sessionId)).toBe("idle");
      expect(service.getChatQueue(sessionId)).toEqual([]);
      expect(service.peekBufferedStream(sessionId)).toEqual([]);
      expect((await readHistory()).filter(message => message.type === "user")).toHaveLength(1);
      expect(requests).toHaveLength(1);
      return;
    }
    expect(await service.abort(chatId, { clearQueue: true, rewind: true, allowContinue: true })).toMatchObject({ rewound: false, resumable: true });
    expect(service.getChatStatus(sessionId)).toBe("idle");
    expect(requests.map(r => r.model)).toEqual(streaming ? [a.model, a.model] : [a.model]);
    const continuationOfTurnId = session.sessionManager.getEntries().find(e => e.type === "message" && e.message.role === "assistant")?.id ?? "42";
    const target = sameSettings || effortOnly ? a : b;
    const effort = sameSettings ? session.thinkingLevel : "high";
    if (phase === "recreated session") await service.killChat(chatId);
    else if (target === b) {
      const beforeSwitch = structuredClone(session.agent.state.messages);
      await service.setModel(sessionId, b.model, b.id);
      expect(service.getChatStatus(sessionId)).toBe("idle");
      expect(session.model?.id).toBe(b.model);
      expect(session.model?.provider).toBe(b.id);
      expect(session.agent.state.messages).toEqual(beforeSwitch);
      expect(requests.map(r => r.model)).toEqual(streaming ? [a.model, a.model] : [a.model]);
    }
    const resume = (taskCheckpointId?: string) => service!.sendMessage(cwd, "", sessionId, mode, undefined,
      { model: target.model, provider: target.id }, undefined, undefined, effort,
      { ...continuation, details: { ...continuation.details, continuationOfTurnId, taskCheckpointId } });
    const saved = recoverSubagent ? claimTask(checkpointDir(getPiSessionDir(cwd), sessionId), { task: "Finish unfinished work" }) : undefined;
    if (saved) {
      await expect(resume(saved.state.id)).rejects.toThrow(); // still claimed by a running delegation
      saved.release(false);
      instruction = `请调用 task，参数 resumeId 为 ${saved.state.id}，先核对已完成内容，继续未完成的阶段。`;
    }
    const resumed = await resume(saved?.state.id);
    expect(service.getChatStatus(sessionId)).toBe("running");
    await expect(resume()).rejects.toThrow();
    expect(resumed.sessionId).toBe(sessionId);
    if (repeated) {
      await vi.waitFor(() => expect(requests).toHaveLength(2), { timeout: 15000 });
      expect(await service.abort(resumed.chatId, { clearQueue: true, rewind: true, allowContinue: true }))
        .toMatchObject({ rewound: false, resumable: true });
      expect(service.getChatStatus(sessionId)).toBe("idle");
      await resume();
    }
    await vi.waitFor(() => expect(events().some(e => e.type === "turn_end" && e.outcome === "completed")).toBe(true), { timeout: 15000 });
    expect(requests).toHaveLength(streaming || repeated ? 3 : 2);
    const turnStarts = events().filter(e => e.type === "turn_start" && e.details?.continuationOfTurnId);
    const change = turnStarts.find(e => e.details?.continuationModelChange)?.details?.continuationModelChange;
    if (sameSettings) expect(change).toBeUndefined();
    else expect(change).toMatchObject({
      from: { model: a.model }, to: { model: target.model, thinkingLevel: effort },
    });
    for (const type of ["turn_start", "message_start", "message", "turn_end"]) {
      expect(events()).toContainEqual(expect.objectContaining({ type, details: expect.objectContaining({ continuationOfTurnId }) }));
    }
    const last = requests.at(-1)!;
    expect(last.url).toBe(`/${target.id}/v1/chat/completions`);
    expect(last.model).toBe(target.model);
    if (!sameSettings) expect(last.reasoning_effort).toBe("high");
    expect(last.tools.map(t => t.function.name)).toContain("read");
    if (recoverSubagent) expect(last.tools.map(t => t.function.name)).toContain("task");
    else expect(last.tools.map(t => t.function.name)).not.toContain("write");
    expect(JSON.stringify(last.messages)).toContain("Read evidence.txt and describe it");
    if (phase === "during tool execution") {
      const calls = last.messages.flatMap(m => (m as { tool_calls?: { id: string }[] }).tool_calls?.map(call => call.id) ?? []);
      expect(last.messages.filter(m => m.role === "tool").map(m => m.tool_call_id)).toEqual(calls);
      expect(JSON.stringify(last.messages)).not.toContain("completed-tool-evidence");
    }
    if (streaming) {
      expect(last.messages.filter(m => m.role === "tool")).toEqual([
        expect.objectContaining({ tool_call_id: "call_read", content: expect.stringContaining("completed-tool-evidence") }),
      ]);
      expect(JSON.stringify(last.messages.filter(m => m.role === "assistant"))).toContain(partial);
    }
    expect(JSON.stringify(last.messages.at(-1))).toContain(instruction);
    if (!recoverSubagent) expect(JSON.stringify(last.messages.at(-1))).not.toContain("resumeId");
    expect(events().filter(e => e.type === "error" || e.text === instruction)).toEqual([]);
    const manager = host.findActiveChat(sessionId).session.sessionManager;
    const entries = manager.getEntries();
    expect(entries.filter(e => e.type === "message" && e.message.role === "user")).toHaveLength(1);
    expect(entries).toContainEqual(expect.objectContaining({
      type: "custom_message", customType: continuation.customType, content: instruction,
      display: false, details: expect.objectContaining({ synthetic: true, hidden: true, startsExecution: false, continuationOfTurnId }),
    }));
    if (saved) {
      // A session saved by the old recovery button contains an ordinary message
      // with this exact text. Verify that reading the actual journal hides it.
      manager.appendMessage({ role: "user", content: instruction, timestamp: Date.now() });
      manager.appendCustomMessageEntry("system_message", "hidden fixture", true, { hidden: true });
      manager.appendCustomMessageEntry("system_message", "internal fixture", false);
    }
    const history = await getSessionMessages(sessionId, cwd);
    expect(history.filter(m => m.type === "user")).toHaveLength(1);
    expect(JSON.stringify(history)).not.toContain(instruction);
    expect(history.filter(m => m.type === "assistant").at(-1)?.message).toMatchObject({ continuationOfTurnId, continuesInterruptedTurn: true });
    const historyChanges = history.filter(entry => entry.type === "modelChange");
    expect(historyChanges.map(entry => (entry.message as { change: unknown }).change)).toEqual(change ? [change] : []);
    if (change) {
      expect(history.indexOf(historyChanges[0]!)).toBeLessThan(history.findIndex(entry =>
        entry.type === "assistant" && (entry.message as { continuesInterruptedTurn?: boolean }).continuesInterruptedTurn));
      // History still contains a persisted switch if the process stops before saving any reply.
      manager.appendCustomMessageEntry(continuation.customType, instruction, false, {
        ...continuation.details, modelChange: { ...change as object, id: "switch-before-first-token" },
      });
      expect((await getSessionMessages(sessionId, cwd)).at(-1)).toMatchObject({
        type: "modelChange", message: { change: { id: "switch-before-first-token" } },
      });
    }
    if (streaming) expect(JSON.stringify(history)).toContain(partial);
    expect(JSON.stringify(history)).toContain("Part two completed");
  } finally {
    await service?.shutdown();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60000);
