import type { IpcMain } from "electron";
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { resolveHome } from "../utils/paths";
import { broadcastDesktop } from "./ipc-broadcast";
import { addTodo, listTodos, removeTodo, toggleTodo, updateTodo, type TodoResult } from "./todo-service";

function todoRoot(value: string): string {
  if (typeof value !== "string") return "";
  const root = /^~[\\/]/.test(value) ? resolveHome(value) : value;
  // 空路径和其他相对路径交给存储服务拒绝，避免误用主进程启动目录。
  return path.isAbsolute(root) ? path.resolve(root) : "";
}

function notify<T>(projectPath: string, result: TodoResult<T>): TodoResult<T> {
  if (result.ok) broadcastDesktop("todos:changed", { projectPath });
  return result;
}

export function registerTodoIpc(ipcMain: Pick<IpcMain, "handle">, defaultProjectDir: () => string): void {
  type Scope = { projectPath: string };
  type Target = Scope & { id: number };
  function isNewWorkspace(root: string): boolean {
    // 普通项目以及已存在的工作区无需额外加载设置。
    if (path.basename(root).toLowerCase() !== "workspace" || statSync(root, { throwIfNoEntry: false })) return false;
    const base = todoRoot(defaultProjectDir());
    return !!base && path.relative(path.join(base, "workspace"), root) === "";
  }

  // 首页首次发消息前默认工作区可能尚未创建。只为它延迟建目录，不重建已移除的项目。
  ipcMain.handle("todos:list", (_e, { projectPath }: Scope) => {
    const root = todoRoot(projectPath);
    try {
      if (isNewWorkspace(root)) return { ok: true, projectPath: root, data: { todos: [] } };
    } catch {
      return { ok: false, error: "项目目录不可用，无法访问待办" };
    }
    return { ...listTodos(root), projectPath: root };
  });
  ipcMain.handle("todos:add", (_e, { projectPath, title, note, source }: Scope & { title: string; note?: string; source?: "mlin" }) => {
    const root = todoRoot(projectPath);
    try {
      if (isNewWorkspace(root)) mkdirSync(root, { recursive: true });
    } catch {
      return { ok: false, error: "项目目录不可用，无法访问待办" };
    }
    return notify(root, addTodo(root, { title, note, source }));
  });
  ipcMain.handle("todos:update", (_e, { projectPath, id, title, note }: Target & { title?: string; note?: string }) => {
    const root = todoRoot(projectPath);
    return notify(root, updateTodo(root, { id, title, note }));
  });
  ipcMain.handle("todos:toggle", (_e, { projectPath, id }: Target) => {
    const root = todoRoot(projectPath);
    return notify(root, toggleTodo(root, id));
  });
  ipcMain.handle("todos:remove", (_e, { projectPath, id }: Target) => {
    const root = todoRoot(projectPath);
    return notify(root, removeTodo(root, id));
  });
}
