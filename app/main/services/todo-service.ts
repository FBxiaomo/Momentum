/**
 * 项目待办由输入框面板和 AI 共同维护，独立于 task.json 和会话执行步骤。
 */

import { lstatSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { atomicWrite, encode, lockConfigDirectory } from "./native-config-storage";

export interface UserTodo {
  id: number;
  title: string;
  source?: "mlin";
  /** 补充说明（可空；历史导入 = 原 md 条目全文） */
  note?: string;
  status: "open" | "done";
  createdAt: number;
  doneAt: number | null;
}

export interface TodosFile {
  updatedAt: number;
  lastId: number;
  todos: UserTodo[];
}

export interface TodoResult<T = unknown> {
  ok: boolean;
  error?: string;
  data?: T;
}

const projectError = "项目目录不可用，无法访问待办";
const readError = "无法读取项目待办，请检查 .momentum/todos.json";
const writeError = "无法保存项目待办，请重试";

/** 只有文件不存在才视为空清单，解析失败或部分条目损坏时禁止用残缺数据回写。 */
function readTodos(file: string): TodosFile | null {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return { updatedAt: 0, lastId: 0, todos: [] };
  if (!info.isFile() || info.isSymbolicLink()) return null;
  const data = JSON.parse(readFileSync(file, "utf8")) as Partial<TodosFile>;
  if (!Array.isArray(data?.todos)) return null;
  // 旧文件没有 lastId。首次修改前先取最大编号，即使这次删掉最大项也不会复用。
  let lastId = data.lastId === undefined ? 0 : data.lastId;
  if (!Number.isSafeInteger(lastId) || lastId < 0) return null;
  const ids = new Set<number>();
  for (const item of data.todos) {
    if (!item || !Number.isSafeInteger(item.id) || item.id <= 0 || ids.has(item.id)
      || typeof item.title !== "string" || (item.note !== undefined && typeof item.note !== "string")
      || (item.status !== "open" && item.status !== "done")) return null;
    ids.add(item.id);
    lastId = Math.max(lastId, item.id);
  }
  return { ...data, updatedAt: data.updatedAt ?? 0, lastId, todos: data.todos };
}

function withTodos<T>(projectPath: string, write: boolean, action: (data: TodosFile) => TodoResult<T>): TodoResult<T> {
  let error = projectError;
  try {
    if (!path.isAbsolute(projectPath) || !statSync(projectPath).isDirectory()) return { ok: false, error };
    const dir = path.join(projectPath, ".momentum");
    error = readError;
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (info && (!info.isDirectory() || info.isSymbolicLink())) return { ok: false, error };
    // 读取不建目录。跨进程写入必须在持锁之后重新读取，防止覆盖其他窗口的修改。
    error = writeError;
    const release = write ? lockConfigDirectory(dir) : undefined;
    try {
      error = readError;
      const file = path.join(dir, "todos.json");
      const data = readTodos(file);
      if (!data) return { ok: false, error };
      const result = action(data);
      if (write && result.ok) {
        error = writeError;
        atomicWrite(file, encode({ ...data, updatedAt: Date.now() }));
      }
      return result;
    } finally {
      release?.();
    }
  } catch {
    return { ok: false, error };
  }
}

// ── IPC 操作 ─────────────────────────────────────

export function listTodos(projectPath: string): TodoResult<{ todos: UserTodo[] }> {
  return withTodos(projectPath, false, ({ todos }) => ({ ok: true, data: { todos } }));
}

export function addTodo(projectPath: string, input: { title: string; note?: string; source?: "mlin" }): TodoResult<UserTodo> {
  const title = String(input.title || "").trim();
  if (!title) return { ok: false, error: "待办内容不能为空" };
  if (title.length > 200) return { ok: false, error: "待办内容超长（≤200 字符）" };
  return withTodos(projectPath, true, (data) => {
    if (data.lastId === Number.MAX_SAFE_INTEGER) return { ok: false, error: writeError };
    const todo: UserTodo = {
      id: ++data.lastId,
      title,
      ...(input.source === "mlin" ? { source: "mlin" as const } : {}),
      note: input.note ? String(input.note).trim().slice(0, 5000) : undefined,
      status: "open",
      createdAt: Date.now(),
      doneAt: null,
    };
    data.todos.push(todo);
    return { ok: true, data: todo };
  });
}

export function updateTodo(projectPath: string, input: { id: number; title?: string; note?: string }): TodoResult<UserTodo> {
  return withTodos(projectPath, true, ({ todos }) => {
    const todo = todos.find((t) => t.id === input.id);
    if (!todo) return { ok: false, error: `待办 #${input.id} 不存在` };
    if (input.title !== undefined) {
      const title = String(input.title).trim();
      if (!title) return { ok: false, error: "待办内容不能为空" };
      if (title.length > 200) return { ok: false, error: "待办内容超长（≤200 字符）" };
      todo.title = title;
    }
    if (input.note !== undefined) todo.note = String(input.note).trim().slice(0, 5000) || undefined;
    return { ok: true, data: todo };
  });
}

export function toggleTodo(projectPath: string, id: number): TodoResult<UserTodo> {
  return withTodos(projectPath, true, ({ todos }) => {
    const todo = todos.find((t) => t.id === id);
    if (!todo) return { ok: false, error: `待办 #${id} 不存在` };
    todo.status = todo.status === "open" ? "done" : "open";
    todo.doneAt = todo.status === "done" ? Date.now() : null;
    return { ok: true, data: todo };
  });
}

export function removeTodo(projectPath: string, id: number): TodoResult<null> {
  return withTodos(projectPath, true, ({ todos }) => {
    const idx = todos.findIndex((t) => t.id === id);
    if (idx === -1) return { ok: false, error: `待办 #${id} 不存在` };
    todos.splice(idx, 1);
    return { ok: true };
  });
}
