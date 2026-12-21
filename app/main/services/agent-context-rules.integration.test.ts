import {getCurrentSystemPrompt, getCurrentTools} from "@earendil-works/pi-ai";
import { syncPermissionTools, toolAvailable } from "./permission/tool-availability";
import {markProjectRuleChanged} from "./project-rule-files";
import { getPromptDefaults } from "./system-prompt-manager";
const MINT_SYSTEM_PROMPT = "";
const BUILDER_AGENT_PROMPT = getPromptDefaults().templates.find(item => item.id === "default-builder")!.prompt;
const EVALUATOR_AGENT_PROMPT = getPromptDefaults().templates.find(item => item.id === "default-evaluator")!.prompt;
const DESIGNER_AGENT_PROMPT = getPromptDefaults().legacyDesigner;
const THINKING_LANGUAGE_PROMPT = "<thinking_language>USER_CUSTOM_LANGUAGE_HINT</thinking_language>";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { estimateTokens, ModelRuntime, type AgentSession } from "@earendil-works/pi-coding-agent";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createPiSession, resumePiSession, disposePiSession } from "./pi-session";
import { getModelRuntime } from "./pi-init";
import { Store } from "./store";
import { getAgentDeliveryRules } from "./agent-context-rules";
import type { AgentDeliveryMode } from "./agent-context-rules";
import { permissionService } from "./permission/agent-permission-service";
import * as accessPolicy from "./permission/access-policy";
import * as sessionCache from "./session-cache";
import { applySessionPermissionTransition } from "./session-permission-transition";
import { PERMISSION_RULES_PROMPT } from "./prompt-sections";
import { toolPresentation } from "../../shared/tool-presentation";


vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null } }));
vi.mock("./pi-init", async original => ({ ...await original<object>(), getModelRuntime: vi.fn() }));
const AGENT_DELIVERY_RULES = getAgentDeliveryRules();
const roots: string[] = [], sessions: AgentSession[] = [];
const priorHome = process.env.MOMENTUM_HOME, priorPi = process.env.PI_CODING_AGENT_DIR;
afterEach(async () => {
  await Promise.all(sessions.splice(0).map(disposePiSession));
  vi.restoreAllMocks();
  if (priorHome === undefined) delete process.env.MOMENTUM_HOME; else process.env.MOMENTUM_HOME = priorHome;
  if (priorPi === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = priorPi;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

async function setup(files: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-delivery-session-")); roots.push(root);
  const cwd = path.join(root, "project"), agentDir = path.join(root, "agent");
  fs.mkdirSync(cwd); fs.mkdirSync(agentDir);
  process.env.MOMENTUM_HOME = root; process.env.PI_CODING_AGENT_DIR = agentDir;
  vi.spyOn(os, "homedir").mockReturnValue(root);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), content);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "delivery-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider); await runtime.refresh({ allowNetwork: false });
  vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const opts = { cwd, agentDir, store: new Store(root), model: runtime.getModel("delivery-fixture", "fixture")!, permissionMode: "readonly" };
  return { root, cwd, faux, opts, async create(systemPrompt?: string, deliveryMode: AgentDeliveryMode = "conversation") {
    const session = await createPiSession({ ...opts, systemPrompt, deliveryMode }); sessions.push(session); return session;
  } };
}

it("compacts automatically at the fixed threshold after resume and delivers the next prompt with the summary", async () => {
  const env = await setup();
  const { model } = env.opts;
  const requests: string[] = [];
  env.faux.setResponses([0, 1, 2, 3].map(() => ctx => {
    const request = JSON.stringify(ctx.messages);
    requests.push(request);
    return fauxAssistantMessage(request.includes("structured context checkpoint") ? "summary-marker" : "reply-marker");
  }));
  const initial = await env.create("fixture");
  await initial.prompt("start");
  const manager = initial.sessionManager;
  const used = Math.floor(model.contextWindow * 0.8) + 1;
  for (let i = 0; i < 8; i++) {
    manager.appendMessage({ role: "user", content: "step-" + i + " " + "x".repeat(16000), timestamp: Date.now() });
    const message = fauxAssistantMessage("completed-" + i);
    manager.appendMessage({ ...message, provider: model.provider, model: model.id, api: model.api,
      usage: { ...message.usage, input: used, totalTokens: used } });
  }
  const resumeSessionFile = initial.sessionFile!;
  const todoDir = path.join(env.cwd, ".momentum", "session-todos");
  fs.mkdirSync(todoDir, { recursive: true });
  fs.writeFileSync(path.join(todoDir, `${manager.getSessionId()}.json`), JSON.stringify({
    sessionId: manager.getSessionId(), updatedAt: Date.now(),
    todos: [{ content: "完成交接验证", status: "in_progress", waiting: true }, { content: "复查结论", status: "pending" }],
  }));
  await disposePiSession(initial);
  const before = fs.readFileSync(resumeSessionFile);
  const resumed = await resumePiSession({ ...env.opts, resumeSessionFile, systemPrompt: "fixture" });
  sessions.push(resumed);
  await resumed.prompt("after-checkpoint");
  const compactions = resumed.sessionManager.getBranch().filter(entry => entry.type === "compaction");
  expect(compactions).toHaveLength(1);
  expect(compactions[0].summary).toContain("summary-marker");
  expect(compactions[0].summary).toContain("## 当前任务清单（实时）");
  expect(compactions[0].summary).toContain("- [~] 完成交接验证（等待用户输入）");
  expect(requests.some(request => request.includes("same language the conversation"))).toBe(true);
  expect(requests.at(-1)).toContain("summary-marker");
  expect(requests.at(-1)).toContain("after-checkpoint");
  expect(requests.at(-1)).not.toContain("step-0 ");
  expect(requests.at(-1)).toContain("completed-7");
  expect(resumed.messages.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "reply-marker" }] });
  expect(fs.readFileSync(resumeSessionFile).subarray(0, before.length).equals(before)).toBe(true);
}, 30000);

it("reduces a resumed image-heavy conversation on the live SDK path without editing its journal", async () => {
  const env = await setup();
  const requests: Message[][] = [];
  env.faux.setResponses([0, 1].map(() => context => {
    requests.push(structuredClone(context.messages));
    return fauxAssistantMessage("ok");
  }));
  const initial = await env.create("fixture");
  await initial.prompt("start");
  const manager = initial.sessionManager;
  const image = (length: number) => ({ type: "image" as const, data: "a".repeat(length), mimeType: "image/png" });
  manager.appendMessage({ role: "user", content: [image(6000)], timestamp: Date.now() });
  for (let i = 0; i < 16; i++) {
    const id = "read-" + i;
    manager.appendMessage(fauxAssistantMessage(fauxToolCall("read", { path: "example-" + i + ".png" }, { id }), { stopReason: "toolUse" }));
    manager.appendMessage({ role: "toolResult", toolName: "read", toolCallId: id, isError: false, content: [image(310000)], timestamp: Date.now() });
  }
  manager.appendMessage(fauxAssistantMessage("decision"));
  manager.appendMessage({ role: "user", content: "more", timestamp: Date.now() });
  manager.appendMessage(fauxAssistantMessage("final"));
  const resumeSessionFile = initial.sessionFile!;
  await disposePiSession(initial);
  const before = fs.readFileSync(resumeSessionFile);
  const resumed = await resumePiSession({ ...env.opts, resumeSessionFile, systemPrompt: "fixture" });
  sessions.push(resumed);
  await resumed.prompt("continue");
  const projected = requests[1];
  expect(projected.filter(m => m.role === "toolResult")).toHaveLength(16);
  expect(projected.filter(m => m.role === "toolResult").every(m => m.content[0]?.type === "text")).toBe(true);
  expect(projected.some(m => m.role === "user" && Array.isArray(m.content) && m.content[0]?.type === "image")).toBe(true);
  expect(JSON.stringify(projected).length).toBeLessThan(300000);
  expect(resumed.messages.filter(m => m.role === "toolResult" && m.content[0]?.type === "image")).toHaveLength(16);
  expect(fs.readFileSync(resumeSessionFile).subarray(0, before.length).equals(before)).toBe(true);
}, 30000);

// Production create/resume + real SDK transport; scripted provider proves delivery, not model judgment.
it("folds old results on the wire and rebuilds the same prefix from untouched session history", async () => {
  const env = await setup({ "AGENTS.md": "STABLE_PROJECT_RULE" });
  const requests: Message[][] = [];
  env.faux.setResponses(Array.from({ length: 3 }, () => ctx => {
    requests.push(structuredClone(ctx.messages));
    return fauxAssistantMessage("accepted");
  }));
  const systemPrompt = "STABLE_SYSTEM";
  const session = await env.create(systemPrompt);
  await session.prompt("Original requirement: preserve all edits");
  const manager = session.sessionManager;
  for (let i = 0; i < 11; i++) {
    const name = i % 2 ? "powershell" : "read";
    const id = "call-" + i;
    manager.appendMessage({ role: "user", content: "task " + i, timestamp: Date.now() });
    manager.appendMessage(fauxAssistantMessage(fauxToolCall(name, name === "read" ? { path: "a.ts" } : { command: "Get-ChildItem" },
      { id }), { stopReason: "toolUse" }));
    manager.appendMessage({ role: "toolResult", toolName: name, toolCallId: id, isError: i === 1,
      content: [{ type: "text", text: name + "x".repeat(34000) + "end" }], timestamp: Date.now() });
    manager.appendMessage(fauxAssistantMessage("decision " + i));
  }
  const resumeSessionFile = session.sessionFile!;
  await disposePiSession(session);
  let rawTokens = 0;
  for (const prompt of ["continue", "confirm"]) {
    const resumed = await resumePiSession({ ...env.opts, resumeSessionFile, systemPrompt, deliveryMode: "conversation" });
    sessions.push(resumed);
    if (prompt === "continue") {
      const transform = resumed.agent.transformContext!;
      resumed.agent.transformContext = async (messages, signal) => {
        rawTokens = messages.reduce((sum, message) => sum + estimateTokens(message), 0);
        return transform(messages, signal);
      };
    }
    await resumed.prompt(prompt);
    expect(resumed.messages.filter(m => m.role === "toolResult" && m.content[0]?.type === "text" &&
      m.content[0].text.length > 34000)).toHaveLength(11);
    await disposePiSession(resumed);
  }
  expect(requests).toHaveLength(3);
  const [initial, projected, next] = requests;
  expect(getCurrentSystemPrompt(initial)).toContain("STABLE_PROJECT_RULE");
  expect(getCurrentSystemPrompt(projected)).toBe(getCurrentSystemPrompt(initial));
  expect(JSON.stringify(next.slice(0, projected.length - 1))).toBe(JSON.stringify(projected.slice(0, -1)));
  const results = projected.filter(m => m.role === "toolResult");
  expect(results.map(m => m.toolCallId)).toEqual(projected.flatMap(m => m.role === "assistant"
    ? m.content.flatMap(b => b.type === "toolCall" ? [b.id] : []) : []));
  expect(results).toHaveLength(11);
  expect(results[1]).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("folded") }] });
  expect(results.at(-1)?.content).toEqual([{ type: "text", text: "read" + "x".repeat(34000) + "end" }]);
  expect(JSON.stringify(projected)).toContain("Original requirement: preserve all edits");
  const projectedTokens = projected.reduce((sum, message) => sum + estimateTokens(message), 0);
  console.info("Long session SDK token estimates", { rawTokens, projectedTokens });
  // 固定自动压缩阈值（80%）早于旧的默认预留区，夹具落在阈值以下后仍须证明折叠明显缩小了请求体。
  expect(projectedTokens).toBeLessThan(rawTokens * 0.6);
});

describe("permission-aware Pi tool declarations", () => {
  it("lets the next model request retry a Desktop write after the user switches to full access", async () => {
    const env = await setup();
    const desktop = path.join(env.root, "Desktop");
    fs.mkdirSync(desktop);
    const target = path.join(desktop, "permission-retry.txt");
    const content = "written after the permission upgrade";
    const actualWritableTarget = accessPolicy.isStandardWritableTarget;
    // The fixture Desktop is under the system temp directory, which is normally writable.
    vi.spyOn(accessPolicy, "isStandardWritableTarget").mockImplementation((cwd, candidate, resolve) =>
      candidate !== target && actualWritableTarget(cwd, candidate, resolve));
    let cache: sessionCache.SessionCache = { permissionMode: "standard", contextUsage: 0, updatedAt: 0 };
    vi.spyOn(sessionCache, "readCache").mockImplementation(() => cache);
    vi.spyOn(sessionCache, "writeClientCache").mockImplementation((_id, data) => { cache = { ...cache, ...data }; });
    const session = { id: "permission-retry" };
    const opts = {
      ...env.opts,
      permissionMode: "standard",
      systemPrompt: PERMISSION_RULES_PROMPT,
      getPermissionMode: () => sessionCache.readCache(session.id)?.permissionMode,
      canUseTool: permissionService.createCanUseTool("permission-retry", env.cwd, () => session.id),
    };
    const initial = await createPiSession(opts);
    sessions.push(initial);
    const sessionId = initial.sessionManager.getSessionId();
    session.id = sessionId;
    const requests: Message[][] = [];
    const responses: Array<(ctx: { messages: Message[] }) => ReturnType<typeof fauxAssistantMessage>> = [
      () => fauxAssistantMessage(fauxToolCall("write", { path: target, content }), { stopReason: "toolUse" }),
      () => fauxAssistantMessage("请切换到完全访问。"),
      // 切档后用「继续」重试：不再靠尾部权限提示驱动，模型直接重试之前被拒的调用。
      () => fauxAssistantMessage(fauxToolCall("write", { path: target, content }), { stopReason: "toolUse" }),
      () => fauxAssistantMessage("文件已写入。"),
      () => fauxAssistantMessage("已核对权限。"),
    ];
    env.faux.setResponses(responses.map(respond => ctx => {
      requests.push(structuredClone(ctx.messages));
      return respond(ctx);
    }));

    await initial.prompt("请把内容写到桌面。");
    const block = initial.messages.find(message => message.role === "toolResult");
    expect(block?.role === "toolResult" && block.isError && block.content[0]?.type === "text" &&
      toolPresentation(block.content[0].text, block.details)).toMatchObject({
      kind: "permission_denied", rule: "standard.write_scope", mode: "standard",
    });
    expect(fs.existsSync(target)).toBe(false);
    const requestTail = (index: number) => JSON.stringify(requests[index].at(-1));
    expect(requestTail(0)).toContain("请把内容写到桌面");
    expect(requestTail(0)).not.toContain("当前会话权限模式");
    expect(requestTail(1)).not.toContain("当前会话权限模式");

    const transitionService = {
      sandboxSessionIdentity: () => initial,
      stopSandboxPrewarm: vi.fn(async () => {}),
      revokeElevatedExecution: vi.fn(async () => {}),
      refreshPermissionMcp: vi.fn(async () => {}),
      refreshPermissionTools: () => syncPermissionTools(initial),
      schedulePermissionToolRebuild: vi.fn(),
    };
    await applySessionPermissionTransition(sessionId, { permissionMode: "full" }, transitionService);
    expect(transitionService.schedulePermissionToolRebuild).toHaveBeenCalledWith(sessionId, false);
    const resumeSessionFile = initial.sessionFile!;
    await disposePiSession(initial);
    const resumed = await resumePiSession({ ...opts, resumeSessionFile });
    sessions.push(resumed);
    await resumed.prompt("继续");
    expect(requestTail(2)).toContain("继续");
    expect(requestTail(2)).not.toContain("当前会话权限模式");
    expect(fs.readFileSync(target, "utf8")).toBe(content);
    expect(resumed.messages.filter(message => message.role === "user").map(message => message.content)).toEqual([
      [{ type: "text", text: "请把内容写到桌面。" }], [{ type: "text", text: "继续" }],
    ]);
    expect(fs.readFileSync(resumeSessionFile, "utf8")).not.toContain("momentum_permission_state");

    cache = { ...cache, permissionMode: "readonly" };
    await resumed.prompt("检查当前权限。");
    expect(requestTail(4)).toContain("检查当前权限");
    for (const request of requests) {
      expect(request[0]?.role).toBe("system");
      expect(JSON.stringify(request[0])).toBe(JSON.stringify(requests[0][0]));
      expect(getCurrentSystemPrompt(request)).not.toContain("当前会话权限模式：");
      expect(JSON.stringify(request)).not.toContain("当前会话权限模式：");
    }
  });

  it("keeps read actions and applies the Windows MXC restriction only where needed", () => {
    for (const name of ["memory", "experience", "read", "ls", "ask_user", "yield"]) {
      expect(toolAvailable(name, "readonly")).toBe(true);
    }
    for (const name of ["bash", "powershell", "edit", "write", "grep", "find", "task", "mcp__x__read", "unknown"]) {
      expect(toolAvailable(name, "readonly")).toBe(false);
    }
    expect(toolAvailable("bash", "standard", "win32")).toBe(false);
    expect(toolAvailable("powershell", "standard", "win32")).toBe(true);
    expect(toolAvailable("bash", "standard", "linux")).toBe(true);
    expect(toolAvailable("bash", "auto-review", "win32")).toBe(true);
    expect(toolAvailable("bash", "full", "win32")).toBe(true);
  });

  it("filters actual requests, explicit selections, live changes and resumed sessions", async () => {
    const env = await setup();
    let mode = "auto-review";
    const opts = { ...env.opts, getPermissionMode: () => mode, deliveryMode: "task" as const,
      canUseTool: async () => ({ behavior: "allow" as const }) };
    const requests: string[][] = [];
    const prompts: string[] = [];
    env.faux.setResponses(Array.from({ length: 4 }, () => ctx => {
      requests.push(getCurrentTools(ctx.messages).map(tool => tool.name));
      prompts.push(JSON.stringify(ctx.messages.at(-1)));
      return fauxAssistantMessage("done");
    }));
    const session = await createPiSession(opts);
    sessions.push(session);
    const original = session.getActiveToolNames();
    expect(original).toEqual(expect.arrayContaining(["bash", "read", "ls", "grep", "find", "edit", "write"]));
    await session.prompt("first");
    mode = "readonly";
    syncPermissionTools(session);
    expect(session.getActiveToolNames().sort()).toEqual(["ls", "read"]);
    session.setActiveToolsByName(original);
    await session.prompt("second");
    expect(requests[1]!.sort()).toEqual(["ls", "read"]);
    mode = "auto-review";
    syncPermissionTools(session);
    expect(session.getActiveToolNames().sort()).toEqual([...original].sort());
    await session.prompt("third");
    expect(requests[2]).toContain("bash");
    const resumeSessionFile = session.sessionFile!;
    await disposePiSession(session);
    sessions.pop();
    mode = "readonly";
    const resumed = await resumePiSession({ ...opts, resumeSessionFile });
    sessions.push(resumed);
    await resumed.prompt("fourth");
    expect(requests[3]!.sort()).toEqual(["ls", "read"]);
    // 权限档位不再注入对话，工具可见性由每一轮的实际请求体体现。
    for (const prompt of prompts) expect(prompt).not.toContain("当前会话权限模式");
    expect(prompts[0]).toContain("first");
    expect(prompts[1]).toContain("second");
    expect(prompts[2]).toContain("third");
    const readonlyFile = resumed.sessionFile!;
    await disposePiSession(resumed);
    sessions.pop();
    mode = "standard";
    const standard = await resumePiSession({ ...opts, resumeSessionFile: readonlyFile });
    sessions.push(standard);
    expect(standard.getActiveToolNames()).toEqual(expect.arrayContaining(["grep", "find", "edit", "write"]));
    expect(standard.getActiveToolNames().includes("bash")).toBe(process.platform !== "win32");
    if (process.platform === "win32") expect(standard.getActiveToolNames()).toContain("powershell");
  });
});

describe("delivery rules in production sessions", () => {
  it("writes project documents through Pi and preserves an empty final response after a tool", async () => {
    const env = await setup();
    const session = await createPiSession({ ...env.opts, permissionMode: "full",
      canUseTool: async () => ({ behavior: "allow" as const }) });
    sessions.push(session);
    expect(session.systemPrompt).toContain("交付文件：");
    for (const [file, content] of [
      ["temp/drafts/交付 报告.md", "# Delivery MD"], ["page.html", "<h1>Delivery HTML</h1>"], ["data.json", '{"delivery":true}'],
    ]) {
      env.faux.setResponses([
        () => fauxAssistantMessage(fauxToolCall("write", { path: file, content }), { stopReason: "toolUse" }),
        () => fauxAssistantMessage(file.endsWith(".json") ? [] : "交付文件：`" + file + "`"),
      ]);
      await session.prompt("给我一个文件 " + file);
      expect(fs.readFileSync(path.join(env.cwd, file), "utf8")).toBe(content);
      expect(session.messages.at(-2)).toMatchObject({ role: "toolResult", toolName: "write", isError: false });
    }
    expect(session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "stop", content: [] });
  });

  it.each([
    ["mint", MINT_SYSTEM_PROMPT, "conversation"], ["builder", BUILDER_AGENT_PROMPT, "task"], ["evaluator", EVALUATOR_AGENT_PROMPT, "task"],
    ["designer", DESIGNER_AGENT_PROMPT, "task"], ["custom-main", "CUSTOM_ROLE", "conversation"], ["custom-task", "CUSTOM_ROLE", "task"],
    ["no-template-main", undefined, "conversation"], ["no-template-task", undefined, "task"],
  ] as const)("%s receives one responsibility block without project files or skills", async (_role, base, mode) => {
    const env = await setup();
    const session = await env.create(base, mode);
    const prompt = session.systemPrompt;
    expect(prompt.split(getAgentDeliveryRules(mode))).toHaveLength(2);
    expect(prompt.split("<momentum_delivery_rules>")).toHaveLength(2);
    if (base) expect(prompt).toContain(base);
    else expect(prompt).toContain("You are a coding assistant running inside pi");
    expect(session.resourceLoader.getAgentsFiles().agentsFiles).toEqual([]);
    expect(fs.readdirSync(env.cwd)).toEqual([]);
  });

  it.each([
    [{ "AGENTS.md": "" , "CLAUDE.md": "TEAM_RULE" }, []],
    [{ "AGENTS.md": "USE_PNPM" }, ["USE_PNPM"]],
    [{ "CLAUDE.md": "CLAUDE_ONLY" }, ["CLAUDE_ONLY"]],
    [{ "AGENTS.override.md": "OVERRIDE", "AGENTS.md": "IGNORED", "CLAUDE.md": "IGNORED" }, ["OVERRIDE"]],
  ] as [Record<string, string>, string[]][])("loads applicable rules while keeping responsibility: %j", async (files, expected) => {
    const env = await setup(files);
    const session = await env.create("CUSTOM_ROLE");
    expect(session.systemPrompt).toContain(AGENT_DELIVERY_RULES);
    for (const marker of expected) expect(session.systemPrompt).toContain(marker);
    expect(session.systemPrompt).not.toContain("IGNORED");
    expect(fs.readdirSync(env.cwd).sort()).toEqual(Object.keys(files).sort());
  });

  it.each(["conversation", "task"] as const)("sends %s rules once across a tool turn and disk resume, preserving the complete editable body", async mode => {
    const env = await setup({ "AGENTS.md": "USE_PNPM", "CLAUDE.md": "TEAM_RULE" });
    const requests: string[] = [];
    env.faux.setResponses([
      ctx => { requests.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage(fauxToolCall("read", { path: "AGENTS.md" }), { stopReason: "toolUse" }); },
      ctx => { requests.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage("fixture read complete"); },
      ctx => { requests.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage("fixture resumed"); },
    ]);
    const base = `CUSTOM_ROLE\n\n${THINKING_LANGUAGE_PROMPT}`;
    const first = await env.create(base, mode);
    expect(first.resourceLoader.getSystemPrompt()).toContain(base);
    await first.prompt("Read the existing project rule");
    const resumeSessionFile = first.sessionFile!;
    await disposePiSession(first);
    const resumed = await resumePiSession({ ...env.opts, systemPrompt: base, resumeSessionFile, deliveryMode: mode }); sessions.push(resumed);
    await resumed.prompt("Continue");
    expect(requests).toHaveLength(3);
    for (const prompt of requests) {
      expect(prompt.split(JSON.stringify(getAgentDeliveryRules(mode)).slice(1, -1))).toHaveLength(2);
      expect(prompt).toContain("CUSTOM_ROLE");
      expect(prompt).toContain("USE_PNPM");
      expect(prompt).not.toContain("TEAM_RULE");
    }
  });

  it.each([[undefined, "conversation"], ["CUSTOM_ROLE", "conversation"], [undefined, "task"], ["CUSTOM_ROLE", "task"]] as const)("keeps the session usable with base %s and %s responsibilities", async (base, mode) => {
    const env = await setup({ "AGENTS.md": "UNREADABLE_RULE" });
    const read = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
      if (String(args[0]).toLowerCase() === path.join(fs.realpathSync(env.cwd), "AGENTS.md").toLowerCase()) throw Object.assign(new Error("fixture denied"), { code: "EACCES" });
      return read(...args);
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const session = await env.create(base, mode);
    const requests: string[] = [];
    env.faux.setResponses([0, 1].map(() => ctx => {
      requests.push(getCurrentSystemPrompt(ctx.messages));
      return fauxAssistantMessage("done");
    }));
    await session.prompt("first");
    expect(requests[0]).not.toContain("UNREADABLE_RULE");
    expect(requests[0]).toContain("EACCES");
    expect(requests[0]).toContain("加载失败或跳过的规则文件视为未生效，不得声称已读取或已应用，按实际影响说明限制");
    expect(requests[0].split("<momentum_rule_loading>")).toHaveLength(2);
    expect(requests[0].split(getAgentDeliveryRules(mode))).toHaveLength(2);
    expect(warn).toHaveBeenCalledOnce();
    vi.mocked(fs.readFileSync).mockRestore();
    await session.prompt("重新读取项目规则");
    expect(requests[1]).toContain("UNREADABLE_RULE");
    expect(requests[1]).not.toContain("momentum_rule_loading");
    expect(requests[1]).not.toContain("EACCES");
  });
  it("refreshes controlled rule edits and explicit reloads without reloading the SDK session",async()=>{
    const env=await setup({"AGENTS.md":"ORIGINAL_RULE"}),requests:string[]=[];
    env.faux.setResponses(Array.from({length:4},()=>ctx=>{requests.push(getCurrentSystemPrompt(ctx.messages));return fauxAssistantMessage("DONE");}));
    const session=await env.create("ROLE");const reload=vi.spyOn(session,"reload");
    await session.prompt("first");
    fs.writeFileSync(path.join(env.cwd,"AGENTS.md"),"CONTROLLED_RULE");markProjectRuleChanged(path.join(env.cwd,"AGENTS.md"));await session.prompt("second");
    fs.writeFileSync(path.join(env.cwd,"AGENTS.override.md"),"NEW_OVERRIDE");await session.prompt("重新读取项目规则");
    fs.unlinkSync(path.join(env.cwd,"AGENTS.override.md"));fs.writeFileSync(path.join(env.cwd,"AGENTS.md"),"");markProjectRuleChanged(path.join(env.cwd,"AGENTS.md"));await session.prompt("last");
    expect(requests[0]).toContain("ORIGINAL_RULE");expect(requests[1]).toContain("CONTROLLED_RULE");expect(requests[2]).toContain("NEW_OVERRIDE");expect(requests[2]).not.toContain("CONTROLLED_RULE");expect(requests[3]).not.toContain("NEW_OVERRIDE");expect(reload).not.toHaveBeenCalled();
  });

});
