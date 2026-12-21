import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRuntime, type AgentSession } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createPiSession, resumePiSession, disposePiSession } from "./pi-session";
import { getModelRuntime } from "./pi-init";
import { Store } from "./store";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null } }));
vi.mock("./pi-init", async original => ({ ...await original<object>(), getModelRuntime: vi.fn() }));

const roots: string[] = [], sessions: AgentSession[] = [];
const priorHome = process.env.MOMENTUM_HOME, priorPi = process.env.PI_CODING_AGENT_DIR;
afterEach(async () => {
  await Promise.all(sessions.splice(0).map(disposePiSession));
  vi.restoreAllMocks();
  if (priorHome === undefined) delete process.env.MOMENTUM_HOME; else process.env.MOMENTUM_HOME = priorHome;
  if (priorPi === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = priorPi;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-auto-compact-")); roots.push(root);
  const cwd = path.join(root, "project"), agentDir = path.join(root, "agent");
  fs.mkdirSync(cwd); fs.mkdirSync(agentDir);
  process.env.MOMENTUM_HOME = root; process.env.PI_CODING_AGENT_DIR = agentDir;
  vi.spyOn(os, "homedir").mockReturnValue(root);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "compaction-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider); await runtime.refresh({ allowNetwork: false });
  vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const opts = { cwd, agentDir, store: new Store(root), model: runtime.getModel("compaction-fixture", "fixture")!, permissionMode: "readonly" };
  return { root, cwd, faux, opts };
}

describe("fully automatic compaction", () => {
  it("compacts at the fixed 80% threshold after resume, applies the handoff focus and appends live todos", async () => {
    const env = await setup();
    const { model } = env.opts;
    const requests: string[] = [];
    env.faux.setResponses([0, 1, 2, 3].map(() => ctx => {
      const request = JSON.stringify(ctx.messages);
      requests.push(request);
      return fauxAssistantMessage(request.includes("structured context checkpoint") ? "summary-marker" : "reply-marker");
    }));

    const initial = await createPiSession({ ...env.opts, systemPrompt: "fixture" }); sessions.push(initial);
    await initial.prompt("start");
    const manager = initial.sessionManager;
    const used = Math.floor(model.contextWindow * 0.8) + 1;
    for (let i = 0; i < 8; i++) {
      manager.appendMessage({ role: "user", content: "step-" + i + " " + "x".repeat(16000), timestamp: Date.now() });
      const message = fauxAssistantMessage("completed-" + i);
      manager.appendMessage({ ...message, provider: model.provider, model: model.id, api: model.api,
        usage: { ...message.usage, input: used, totalTokens: used } });
    }
    const todoDir = path.join(env.cwd, ".momentum", "session-todos");
    fs.mkdirSync(todoDir, { recursive: true });
    fs.writeFileSync(path.join(todoDir, `${manager.getSessionId()}.json`), JSON.stringify({
      sessionId: manager.getSessionId(), updatedAt: Date.now(),
      todos: [{ content: "验证自动压缩", status: "in_progress", waiting: true }, { content: "补充文档", status: "pending" }],
    }));
    const resumeSessionFile = initial.sessionFile!;
    await disposePiSession(initial);
    const before = fs.readFileSync(resumeSessionFile);

    const resumed = await resumePiSession({ ...env.opts, resumeSessionFile, systemPrompt: "fixture" });
    sessions.push(resumed);
    await resumed.prompt("after-checkpoint");

    const compactions = resumed.sessionManager.getBranch().filter(entry => entry.type === "compaction");
    expect(compactions).toHaveLength(1);
    expect(compactions[0].summary).toContain("summary-marker");
    expect(compactions[0].summary).toContain("## 当前任务清单（实时）");
    expect(compactions[0].summary).toContain("- [~] 验证自动压缩（等待用户输入）");
    expect(compactions[0].summary).toContain("- [ ] 补充文档");
    expect(requests.some(request => request.includes("same language the conversation"))).toBe(true);
    expect(requests.at(-1)).toContain("summary-marker");
    expect(requests.at(-1)).toContain("after-checkpoint");
    expect(requests.at(-1)).not.toContain("step-0 ");
    expect(resumed.messages.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "reply-marker" }] });
    expect(fs.readFileSync(resumeSessionFile).subarray(0, before.length).equals(before)).toBe(true);
  }, 30000);

  it("applies the same handoff focus and live todos when compacting manually", async () => {
    const env = await setup();
    const requests: string[] = [];
    env.faux.setResponses([0, 1].map(() => ctx => {
      const request = JSON.stringify(ctx.messages);
      requests.push(request);
      return fauxAssistantMessage(request.includes("structured context checkpoint") ? "manual-summary" : "reply-marker");
    }));
    const session = await createPiSession({ ...env.opts, systemPrompt: "fixture" }); sessions.push(session);
    await session.prompt("start");
    const manager = session.sessionManager;
    for (let i = 0; i < 10; i++) {
      manager.appendMessage({ role: "user", content: "work-" + i + " " + "y".repeat(16000), timestamp: Date.now() });
      manager.appendMessage(fauxAssistantMessage("done-" + i));
    }
    const todoDir = path.join(env.cwd, ".momentum", "session-todos");
    fs.mkdirSync(todoDir, { recursive: true });
    fs.writeFileSync(path.join(todoDir, `${manager.getSessionId()}.json`), JSON.stringify({
      sessionId: manager.getSessionId(), updatedAt: Date.now(),
      todos: [{ content: "手动整理验证", status: "completed" }],
    }));

    const result = await session.compact("保留数据库 schema 变更");
    expect(result.summary).toContain("manual-summary");
    expect(result.summary).toContain("## 当前任务清单（实时）");
    expect(result.summary).toContain("- [x] 手动整理验证");
    expect(requests.some(request => request.includes("保留数据库 schema 变更"))).toBe(true);
    expect(requests.some(request => request.includes("same language the conversation"))).toBe(true);
  }, 30000);
});
