import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vitest";
import type { AgentService } from "./agent-service";
import type { ProjectService } from "./project-service";
import type { Store } from "./store";
import type { RemoteCommandEnvelope, RemoteSessionFile, RemoteSessionFileChunk } from "../../shared/remote-protocol";

vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./window-manager", () => ({ listOpenProjectIds: () => [] }));
vi.mock("./agent-service", () => ({ getPendingAskSnapshots: () => [], respondAsk: vi.fn() }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
it("从实际 SessionManager 读取项目文件、旧图与原生生成图，逐片验证归属及最新归档状态", async () => {
  const root = path.join(process.cwd(), "temp/tests", "remote-files-" + randomUUID());
  const cwd = path.join(root, "project");
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "home", "agent"));
  fs.mkdirSync(cwd, { recursive: true });

  vi.stubEnv("MOMENTUM_HOME", path.join(root, "home"));
  try {
    vi.resetModules();
    const [{ SessionCoordinator }, { RemoteCommandRouter }, { archiveSession }] = await Promise.all([
      import("./session-coordinator"), import("./remote-command-router"), import("./session-service"),
    ]);
    const manager = SessionManager.create(cwd);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const image = path.join(cwd, "generated.png");
    const original = Buffer.from("中文图文".repeat(40_000));
    fs.writeFileSync(image, Buffer.from(png, "base64"));
    fs.writeFileSync(path.join(cwd, "测试 文档.md"), original);
    manager.appendMessage({ role: "user", timestamp: Date.now(), content: [
      { type: "text", text: "查看图片" }, { type: "image", mimeType: "image/png", data: png },
    ] });
    manager.appendMessage(fauxAssistantMessage(fauxToolCall("generate_image", { prompt: "never-phone" },
      { id: "test-image-generation" }), { stopReason: "toolUse" }));
    manager.appendMessage({ role: "toolResult", toolName: "generate_image", toolCallId: "test-image-generation",
      content: [{ type: "text", text: `Saved image: ${image}` }], details: { generatedImagePath: image },
      timestamp: Date.now(), isError: false });
    manager.appendMessage(fauxAssistantMessage("[查看](测试%20文档.md#L2)"));
    const sid = manager.getSessionId();
    const agent = { findActiveChat: () => undefined, getChatStatus: () => "idle", getThinkingInfo: () => null, peekBufferedStream: () => [] } as unknown as AgentService;
    const project = { id: "project-1", name: "Fixture", status: "setup", path: cwd, exists: true };
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, "projects.json"), JSON.stringify({ projects: [project] }));
    const projects = { getListed: (id: string) => id === project.id ? project : undefined } as unknown as ProjectService;
    const router = new RemoteCommandRouter(new SessionCoordinator(projects, agent), agent, { getSettings: () => ({ chatPermissionMode: "standard" }) } as unknown as Store);
    const request = (command: "session.snapshot" | "session.file.read", data: Record<string, unknown>): RemoteCommandEnvelope => ({
      version: 1, connectionId: "connection-1", sequence: 1, sentAt: Date.now(), kind: "command",
      requestId: randomUUID(), projectId: project.id, sessionId: sid, payload: { command, data },
    });
    const list = vi.spyOn(SessionManager, "list");
    const result = await router.handle("device", request("session.snapshot", { view: "android", sessionFiles: true }), () => true) as
      { messages: Array<{ mobileFiles?: RemoteSessionFile[] }> };
    const refs = result.messages.flatMap(r => r.mobileFiles ?? []);
    expect(refs.map(r => r.name)).toEqual(["图片-1.png", "generated.png", "测试 文档.md"]);
    expect(JSON.stringify(result)).not.toContain("never-phone");
    expect(JSON.stringify(result)).not.toContain("Saved image:");
    expect(JSON.stringify(result)).not.toContain("generatedImagePath");
    expect(refs[0].preview).toBe(png);
    const download = (id: string, offset = 0, revision?: string) =>
      router.handle("device", request("session.file.read", { id, offset, revision }), () => true) as Promise<RemoteSessionFileChunk>;
    expect((await download(refs[0].id)).data).toBe(png);
    expect((await download(refs[1].id)).data).toBe(png);
    const start = await download(refs[2].id);
    const bytes = Buffer.from(start.data, "base64");
    expect(bytes.length).toBeLessThan(original.length);
    const end = await download(refs[2].id, bytes.length, start.revision);
    expect(Buffer.concat([bytes, Buffer.from(end.data, "base64")]).equals(original)).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
    const pending = await download(refs[2].id);
    archiveSession(sid);
    await expect(download(refs[2].id, bytes.length, pending.revision)).rejects.toMatchObject({ code: "SESSION_ARCHIVED" });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
