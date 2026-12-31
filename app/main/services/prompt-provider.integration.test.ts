import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModelRuntime, type AgentSession, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./pi-init", async original => ({ ...await original<object>(), getModelRuntime: vi.fn() }));
vi.mock("./mcp-runtime", () => ({
  createMcpSessionExtensions: async () => [{ name: "forced-prompt-fixture", factory: (pi: ExtensionAPI) => {
    pi.on("before_agent_start", event => ({ systemPrompt: `${event.systemPrompt}\nEXTENSION_BASE` }));
  } }], disposeMcpSession: async () => {},
}));
let root: string;
let session: AgentSession | undefined;

function expectTodoVisibilityContract(description: string) {
  // 同义操作应与“不改清单”出现在同一条规则里，不依赖固定分隔符或排列顺序。
  const rule = description.split(/[。\n]/).find(sentence => sentence.includes("不改清单"));
  for (const phrase of ["关闭面板", "收起", "隐藏", "关掉", "进度条", "待办条", "不标记完成"]) {
    expect(rule).toContain(phrase);
  }
  expect(description).toContain("只有明确要求重置或结束当前任务进度时才清理执行步骤");
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "em-forced-prompt-"));
  vi.stubEnv("MOMENTUM_HOME", root); vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "agent")); vi.resetModules();
});
afterEach(async () => {
  if (session) await (await import("./pi-session")).disposePiSession(session);
  session = undefined; vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
it("delivers current project visuals under a forced extension and leaves experience delivery untouched", async () => {
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "forced-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider); await runtime.refresh({ allowNetwork: false });
  const { getModelRuntime } = await import("./pi-init"); vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const { Store } = await import("./store");
  const { createPiSession } = await import("./pi-session");
  const { createTodoWriteTool } = await import("./tools/todo-tool");
  const { createTaskTool } = await import("./task/tool");
  const { saveProjectDesign } = await import("./project-design");
  const requests: Array<{ prompt: string; payload: string; todoDescription: string }> = [];
  faux.setResponses([0, 1].map(() => context => {
    const tool = getCurrentTools(context.messages).find(item => item.name === "todo_write");
    requests.push({
      prompt: getCurrentSystemPrompt(context.messages),
      payload: JSON.stringify(context.messages),
      todoDescription: tool?.description ?? "",
    });
    return fauxAssistantMessage("done");
  }));
  fs.mkdirSync(path.join(root, "agent"));
  fs.writeFileSync(path.join(root, "AGENTS.md"), "FORCED_RULE");
  saveProjectDesign(root, { styleId: "flat" }, "technical", path.resolve("resources"));
  const todo = await createTodoWriteTool(root, "fixture-session");
  const store = new Store(root);
  const task = await createTaskTool({ cwd: root, agentDir: path.join(root, "agent"), store, parentSessionId: "fixture-session" });
  expectTodoVisibilityContract(todo.description);
  session = await createPiSession({ cwd: root, agentDir: path.join(root, "agent"), store,
    model: runtime.getModel("forced-fixture", "fixture")!, systemPrompt: "HOST_BASE\nEXPERIENCE_SENTINEL",
    permissionMode: "standard", canUseTool: async () => ({ behavior: "allow" }), extraTools: [todo, task],
  });
  const reads = vi.spyOn(fs, "readFileSync");
  const isVisualSpec = ([filename]: unknown[]) =>
    typeof filename === "string" && filename.endsWith(path.join("design", "visual-spec.json"));
  await session.prompt("first");
  expect(reads.mock.calls.filter(isVisualSpec)).toHaveLength(1);
  expect(requests[0].prompt).toContain("EXTENSION_BASE");
  expect(requests[0].prompt).toContain("flat; palette");
  expect(requests[0].payload).toContain("模型与思考级别跟随主会话");
  expect(requests[0].payload).toContain("已有正式 task.json 任务时传 taskId 关联");
  expect(requests[0].payload).not.toContain("用户纠正/推翻某条经验");
  saveProjectDesign(root, { styleId: "glass" }, "technical", path.resolve("resources"));
  reads.mockClear();
  await session.prompt("second");
  expect(reads.mock.calls.filter(isVisualSpec)).toHaveLength(1);
  expect(requests[1].prompt).toContain("glass; palette");
  expect(requests[1].prompt).not.toContain("flat; palette");
  for (const { prompt, todoDescription } of requests) {
    expectTodoVisibilityContract(todoDescription);
    for (const marker of ["<momentum_delivery_rules>", "<project_context>", "FORCED_RULE", "<momentum_project_visual>"]) {
      expect(prompt.split(marker)).toHaveLength(2);
    }
    expect(prompt).not.toContain("momentum_rule_loading");
  }
  expect(requests[1].prompt.split("EXPERIENCE_SENTINEL")).toHaveLength(2);
}, 20_000);
