import type { IpcMain } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentToolsHost } from "./agent/tools";
import { broadcast, broadcastDesktop } from "./ipc-broadcast";
import { registerTodoIpc } from "./todo-ipc";
import { createUserTodoTool } from "./tools/user-todo-tool";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() } }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn(), broadcastDesktop: vi.fn() }));
vi.mock("./agent-templates", () => ({ listTemplates: () => [] }));
vi.mock("./pi-sdk", async original => ({
  ...await original<typeof import("./pi-sdk")>(),
  getDefineToolFn: async () => (definition: unknown) => definition,
}));

let root: string;
const handlers = new Map<string, Parameters<IpcMain["handle"]>[1]>();
const call = (action: string, projectPath: string, fields = {}) =>
  handlers.get(`todos:${action}`)!(undefined as never, { projectPath, ...fields });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-todo-ipc-"));
  vi.stubEnv("MOMENTUM_HOME", path.join(root, "local-data"));
  registerTodoIpc({ handle: (name, fn) => { handlers.set(name, fn); } }, () => path.join(root, "projects"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

it("只在首次新增时创建默认工作区，拒绝空路径、相对路径和已移除的项目", () => {
  vi.spyOn(os, "homedir").mockReturnValue(root);
  const home = "~/projects/workspace";
  const workspace = path.join(root, "projects", "workspace");
  expect(call("list", home)).toEqual({ ok: true, projectPath: workspace, data: { todos: [] } });
  expect(fs.existsSync(workspace)).toBe(false);
  for (const invalid of ["", "relative", path.join(root, "gone")]) {
    expect(call("add", invalid, { title: "blocked" })).toMatchObject({ ok: false });
  }
  expect(fs.readdirSync(root)).toEqual([]);
  expect(broadcastDesktop).not.toHaveBeenCalled();
  expect(call("add", home, { title: "saved" })).toMatchObject({ ok: true });
  expect(call("list", workspace)).toMatchObject({ data: { todos: [{ title: "saved" }] } });
  expect(broadcastDesktop).toHaveBeenCalledWith("todos:changed", { projectPath: workspace });
});

it("面板写入仅成功时通知其他桌面会话，通知不携带清单内容", () => {
  const input = root + path.sep;
  expect(call("add", input, { title: "first" })).toMatchObject({ ok: true });
  expect(call("update", input, { id: 1, title: "edited" })).toMatchObject({ ok: true });
  expect(call("toggle", input, { id: 1 })).toMatchObject({ ok: true });
  expect(call("remove", input, { id: 1 })).toMatchObject({ ok: true });
  expect(call("remove", input, { id: 1 })).toMatchObject({ ok: false });
  expect(call("list", input)).toMatchObject({ ok: true, projectPath: root, data: { todos: [] } });
  expect(vi.mocked(broadcastDesktop).mock.calls).toEqual(
    Array.from({ length: 4 }, () => ["todos:changed", { projectPath: root }]),
  );
});

it("独立工作树中的项目待办与面板同源，执行步骤仍留在工作树", async () => {
  const worktree = path.join(root, "worktree");
  fs.mkdirSync(worktree);
  const { AgentToolFactory } = await import("./agent/tools");
  const factory = new AgentToolFactory({
    store: { getSettings: () => ({}) },
    getAgentDir: () => path.join(root, "agent"),
  } as unknown as AgentToolsHost);
  const { tools } = await factory.buildExtraTools(worktree, "test-session", undefined, { ownerRoot: root });
  const invoke = async (name: string, args: Record<string, unknown>) => {
    const tool = tools.find(item => item.name === name)!;
    const result = await tool.execute("call", args, undefined, undefined, {} as never);
    return JSON.stringify(result.content);
  };
  call("add", root, { title: "existing-item" });
  expect(await invoke("todo_user", { action: "list" })).toContain("existing-item");
  const reply = await invoke("todo_user", { action: "add", title: "new-item" });
  expect(reply).toContain("new-item");
  expect(reply).toContain("2/2");
  expect(reply).not.toContain("existing-item");
  expect(broadcast).toHaveBeenCalledWith("todos:changed", { projectPath: root });
  expect(call("list", root)).toMatchObject({ data: { todos: [{ title: "existing-item" }, { title: "new-item" }] } });
  expect(call("list", worktree)).toMatchObject({ data: { todos: [] } });
  await invoke("todo_write", { todos: [{ content: "check", status: "in_progress" }] });
  expect(fs.existsSync(path.join(worktree, ".momentum", "session-todos", "test-session.json"))).toBe(true);
});

it("AI 不会把读取失败误报为空清单", async () => {
  const tool = await createUserTodoTool(path.join(root, "missing"));
  const result = await tool.execute("call", { action: "list" }, undefined, undefined, {} as never);
  expect(JSON.stringify(result.content)).toContain("查询失败");
  expect(broadcast).not.toHaveBeenCalled();
});
