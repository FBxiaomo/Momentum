
import fs, { mkdirSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vitest";
import type { AgentService } from "./agent-service";
import type { ProjectService } from "./project-service";
import type { RemoteCommandEnvelope } from "../../shared/remote-protocol";

vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./window-manager", () => ({ listOpenProjectIds: () => [] }));
vi.mock("./agent-service", () => ({ getPendingAskSnapshots: () => [], respondAsk: vi.fn() }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
it("reads the actual persisted conversation via the remote router without requiring an open window", async () => {
  const root = path.join(process.cwd(), "temp/tests", "remote-android-history-" + randomUUID());
  const cwd = path.join(root, "project");
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "home", "agent"));
  mkdirSync(cwd, { recursive: true });

  vi.stubEnv("MOMENTUM_HOME", path.join(root, "home"));
  try {
    vi.resetModules();
    const [{ SessionCoordinator }, { RemoteCommandRouter }, { Store }] = await Promise.all([
      import("./session-coordinator"), import("./remote-command-router"), import("./store"),
    ]);
    const manager = SessionManager.create(cwd);
    const marker = "authorized session text";
    manager.appendMessage({ role: "user", content: marker, timestamp: Date.now() });
    for (let i = 0; i < 12; i++) {
      const id = "fixture-" + i;
      manager.appendMessage(fauxAssistantMessage(fauxToolCall("read", { path: "sample-" + i + ".txt" }, { id }), { stopReason: "toolUse" }));
      manager.appendMessage({ role: "toolResult", toolName: "read", toolCallId: id, isError: false,
        content: [{ type: "text", text: "x".repeat(220_000) }], timestamp: Date.now() });
    }
    manager.appendMessage(fauxAssistantMessage("final visible response"));
    const sid = manager.getSessionId();
    const agent = { findActiveChat: () => undefined, getChatStatus: () => "idle", getThinkingInfo: () => null, peekBufferedStream: () => [] } as unknown as AgentService;
    const project = { id: "project-1", name: "Fixture", status: "setup", path: cwd, exists: true };
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, "projects.json"), JSON.stringify({ projects: [project] }));
    const projects = { getListed: (id: string) => id === project.id ? project : undefined, list: () => [project] } as unknown as ProjectService;
    const coordinator = new SessionCoordinator(projects, agent);
    const store = new Store(path.join(root, "home"));
    store.saveSettings({ ...store.getSettings(), chatPermissionMode: "readonly" });
    const router = new RemoteCommandRouter(coordinator, agent, store);
    const request = (view?: string): RemoteCommandEnvelope => ({
      version: 1, connectionId: "connection-1", sequence: 1, sentAt: Date.now(), kind: "command",
      requestId: "req-1", projectId: "project-1", sessionId: sid,
      payload: { command: "session.snapshot", data: view ? { view } : {} },
    });
    const begin = performance.now();
    const full = await router.handle("device", request(), () => true) as {messages: {type:string;message:unknown}[]};
    const fullMs = performance.now() - begin;
    const compactBegin = performance.now();
    const compact = await router.handle("device", request("android"), () => true) as typeof full;
    const compactMs = performance.now() - compactBegin;
    const raw = JSON.stringify(full), lean = JSON.stringify(compact);
    expect(full).toMatchObject({ cache: { permissionMode: "readonly" } });
    expect(compact).toMatchObject({ cache: { permissionMode: "readonly" } });
    expect(full.messages.some(m => m.type === "toolResult")).toBe(true);
    expect(compact.messages.every(m => ["user", "assistant"].includes(m.type))).toBe(true);
    expect(lean).toContain(marker);
    expect(lean).toContain("final visible response");
    const callSummary = compact.messages.at(-1) as unknown as { execution: { phase: string; steps: unknown[] } };
    expect(callSummary.execution.phase).toBe("done");
    expect(callSummary.execution.steps).toHaveLength(12);
    expect(callSummary.execution.steps.every(item => (item as { kind: string }).kind === "read")).toBe(true);
    expect(lean).not.toMatch(/sample-\d+\.txt|fixture-\d+|x{256}/);
    expect(lean.length).toBeLessThan(raw.length);
    const before = (compact.messages.at(-1) as unknown as { uuid: string }).uuid;
    const now = request("android");
    now.payload.data = { view: "android", sessionFiles: true, historyBeforeId: before };
    const older = await router.handle("device", now, () => true) as { messages: unknown[]; history: unknown };
    expect(Object.keys(older).sort()).toEqual(["history", "messages"]);
    expect(older.messages).toEqual(compact.messages.slice(0, -1));
    expect(older.history).toEqual({ hasEarlier: false, pageable: true, beforeId: before });
    now.payload.data = { view: "android", historyBeforeId: before, historyPageSize: 0 };
    await expect(router.handle("device", now, () => true)).rejects.toMatchObject({ code: "INVALID_HISTORY_PAGE" });
    now.payload.data = { view: "android", historyBeforeId: "unknown" };
    await expect(router.handle("device", now, () => true)).rejects.toMatchObject({ code: "HISTORY_ANCHOR_MISSING" });
    // 旧 Web 端继续取完整的原有快照，分页参数只对原生 App 生效。
    now.payload.data = { historyBeforeId: before, historyPageSize: 1 };
    const web = await router.handle("web-client", now, () => true) as typeof full;
    expect(web.messages).toEqual(full.messages);
    expect(coordinator.listOpenProjects()).toEqual([]);
    console.log(JSON.stringify({ fullBytes: Buffer.byteLength(raw), compactBytes: Buffer.byteLength(lean), fullMs, compactMs }));
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
