import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addTodo, listTodos, removeTodo, toggleTodo, updateTodo } from "./todo-service";

let project: string;
let dir: string;
let file: string;
beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-todos-"));
  dir = path.join(project, ".momentum");
  file = path.join(dir, "todos.json");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(project, { recursive: true, force: true });
});

it("按项目隔离，读取空清单不建目录，修改和重新打开保留原条目信息", () => {
  const other = path.join(project, "other");
  fs.mkdirSync(other);
  expect(listTodos(project)).toEqual({ ok: true, data: { todos: [] } });
  expect(fs.existsSync(dir)).toBe(false);
  const original = addTodo(project, { title: "  复查  ", source: "mlin", note: "详情" }).data;
  expect(original).toMatchObject({ id: 1, title: "复查", status: "open" });
  expect(toggleTodo(project, 1).data).toMatchObject({ status: "done", doneAt: expect.any(Number) });
  expect(updateTodo(project, { id: 1, title: "改名" }).ok).toBe(true);
  expect(toggleTodo(project, 1).data).toEqual({ ...original, title: "改名" });
  expect(listTodos(project).data?.todos).toEqual([{ ...original, title: "改名" }]);
  expect(listTodos(other).data?.todos).toEqual([]);
});

const oldItem = { id: 7, title: "旧待办", status: "open", createdAt: 100, doneAt: null };
it("旧清单首次删除最高编号后不会复用，即使清空所有条目", () => {
  fs.mkdirSync(dir);
  const old = JSON.stringify({ updatedAt: 123, todos: [oldItem] });
  fs.writeFileSync(file, old);
  expect(listTodos(project).data?.todos).toEqual([oldItem]);
  expect(fs.readFileSync(file, "utf8")).toBe(old);
  expect(removeTodo(project, 7).ok).toBe(true);
  expect(addTodo(project, { title: "新待办" }).data?.id).toBe(8);
  expect(toggleTodo(project, 7).ok).toBe(false);
  expect(removeTodo(project, 8).ok).toBe(true);
  expect(addTodo(project, { title: "另一条" }).data?.id).toBe(9);
});

it.each([
  "{", "{}", '{"todos":null}',
  JSON.stringify({ todos: [oldItem, null] }),
  JSON.stringify({ todos: [oldItem, oldItem] }),
  JSON.stringify({ todos: [oldItem], lastId: -1 }),
])("对异常文件 %s 明确报错并保持原样", (content) => {
  fs.mkdirSync(dir);
  fs.writeFileSync(file, content);
  expect(listTodos(project)).toMatchObject({ ok: false, error: expect.any(String) });
  expect(addTodo(project, { title: "测试" }).ok).toBe(false);
  expect(removeTodo(project, 7).ok).toBe(false);
  expect(fs.readdirSync(dir)).toEqual(["todos.json"]);
  expect(fs.readFileSync(file, "utf8")).toBe(content);
});

it("替换失败时保留旧内容，释放锁并清理临时文件", () => {
  expect(addTodo(project, { title: "保留原件" }).ok).toBe(true);
  const before = fs.readFileSync(file, "utf8");
  const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw new Error("busy"); });
  expect(toggleTodo(project, 1)).toMatchObject({ ok: false, error: expect.any(String) });
  expect(rename).toHaveBeenCalledWith(expect.any(String), file);
  expect(fs.readdirSync(dir)).toEqual(["todos.json"]);
  expect(fs.readFileSync(file, "utf8")).toBe(before);
  expect(toggleTodo(project, 1).data?.status).toBe("done");
});

it("不使用进程工作目录，也不重建缺失项目", () => {
  const missing = path.join(project, "missing");
  for (const invalid of ["", "relative", missing]) {
    expect(listTodos(invalid).ok).toBe(false);
    expect(addTodo(invalid, { title: "无效" }).ok).toBe(false);
  }
  expect(fs.existsSync(missing)).toBe(false);
});

it("不跟随链接到其他目录的 .momentum", () => {
  const other = path.join(project, "other");
  fs.mkdirSync(other);
  fs.symlinkSync(other, dir, "junction");
  expect(listTodos(project).ok).toBe(false);
  expect(addTodo(project, { title: "不能写入" }).ok).toBe(false);
  expect(fs.readdirSync(other)).toEqual([]);
});
