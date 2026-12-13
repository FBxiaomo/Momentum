import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createAgentSession, createWriteToolDefinition, DefaultResourceLoader, defineTool,
  ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, expect, it, vi } from "vitest";
import { AgentService } from "./agent-service";
import { wrapToolWithPermission } from "./permission/wrap-tool";
import { getTurnFileChangeDetails, listTurnFileChanges } from "./turn-file-changes";
import type { Store } from "./store";

const desktop = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [{
    isDestroyed: () => false,
    webContents: { id: 1, isDestroyed: () => false, send: desktop.send },
  }] },
}));
vi.mock("./memory/service", () => ({ MemoryService: class {
  async initialize() {}
  async capture() {}
  frontActivity() {}
  frontIdle() {}
} }));

const dirs: string[] = [];
afterEach(() => {
  desktop.send.mockClear();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it.each([false, true])("records a real SDK tool write even when the model fails after editing (failure: %s)", async failed => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "momentum-file-turn-")));
  dirs.push(dir);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(dir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "turn-file-fixture", tokensPerSecond: 0, models: [{ id: "model" }] });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const settings = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: "off" });
  const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true });
  await loader.reload();
  const manager = SessionManager.create(dir, dir);
  const write = defineTool(wrapToolWithPermission(createWriteToolDefinition(dir), { canUseTool: async () => ({ behavior: "allow" }) }));
  const { session } = await createAgentSession({
    cwd: dir, agentDir: dir, modelRuntime: runtime, model: runtime.getModel("turn-file-fixture", "model"),
    resourceLoader: loader, settingsManager: settings, sessionManager: manager, noTools: "builtin", customTools: [write],
  });
  try {
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("write", { path: "result.txt", content: "first\nsecond\n" }, { id: "write-file" }), { stopReason: "toolUse" }),
      failed ? fauxAssistantMessage("", { stopReason: "error", errorMessage: "fixture failure" }) : fauxAssistantMessage("Done"),
    ]);
    const service = new AgentService({ getProjects: () => [{ id: "project", path: dir }] } as Store);
    const sessionId = manager.getSessionId();
    const chat = { projectPath: dir, sessionId, chatId: "chat", session, abortController: new AbortController(), firstUsageLogged: true };
    (service as unknown as { activeChats: Map<string, typeof chat> }).activeChats.set(chat.chatId, chat);
    const bridge = service as unknown as { promptAndBridge: (...args: [typeof session, string, string, string, typeof chat]) => Promise<boolean> };
    expect(await bridge.promptAndBridge(session, sessionId, "chat", "Write a file", chat)).toBe(!failed);
    const reopened = SessionManager.open(manager.getSessionFile()!, dir, dir);
    const [record, ...other] = listTurnFileChanges(reopened);
    expect(other).toEqual([]);
    expect(record?.files).toMatchObject([{ path: "result.txt", kind: "added", added: 2, removed: 0 }]);
    const anchor = manager.getEntry(record!.anchorEntryId);
    expect(anchor).toMatchObject({ type: "message", message: { role: "assistant", stopReason: failed ? "toolUse" : "stop" } });
    expect(desktop.send).toHaveBeenCalledWith("turn-file-changes:changed", { projectPath: dir, sessionId });
    expect(getTurnFileChangeDetails(reopened, record!.id)[0]?.diff).toContain("+first\n+second");
  } finally {
    session.dispose();
  }
});
