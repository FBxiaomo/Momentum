import { BrowserWindow } from "electron";
import { appEventBus } from "./app-event-bus";

/** Track which BrowserWindow is showing which project */
const projectWindows = new Map<number, string>();
/** Track live watched BrowserWindow instances so CLI/drop can focus or reuse them */
const trackedWindows = new Map<number, BrowserWindow>();
const activeChats = new Map<number, { route: string | undefined; projectId: string | null }>();

function publishIfChanged(before: string[]): void {
  const after = listOpenProjectIds();
  if (before.length === after.length && before.every((id, i) => id === after[i])) return;
  appEventBus.publish("project:open-windows-changed", { projectIds: after });
}

function projectIdFromUrl(url: string): string | null {
  const match = url.match(/#\/project\/([^/?#]+)/);
  if (!match?.[1]) return null;
  try { return decodeURIComponent(match[1]); } catch { return match[1]; }
}

/** 跟随 SPA hash 路由，维护真正处于打开状态的项目集合。 */
export function watchProjectWindow(win: BrowserWindow): void {
  const windowId = win.id;
  trackedWindows.set(windowId, win);
  const sync = (url: string): void => {
    const before = listOpenProjectIds();
    const projectId = projectIdFromUrl(url);
    if (projectId) projectWindows.set(windowId, projectId);
    else projectWindows.delete(windowId);
    publishIfChanged(before);
  };
  win.webContents.on("did-navigate", (_event, url) => {
    activeChats.delete(windowId);
    sync(url);
  });
  win.webContents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    if (!isMainFrame) return;
    if (activeChats.get(windowId)?.route !== (projectIdFromUrl(url) ?? undefined)) {
      activeChats.delete(windowId);
    }
    sync(url);
  });
  win.webContents.on("render-process-gone", () => activeChats.delete(windowId));
  win.on("closed", () => {
    const before = listOpenProjectIds();
    projectWindows.delete(windowId);
    activeChats.delete(windowId);
    trackedWindows.delete(windowId);
    publishIfChanged(before);
  });
  sync(win.webContents.getURL());
}

export function setWindowActiveChat(win: BrowserWindow, route: string | undefined, projectId: string | null): void {
  if (!isWorkspaceWindow(win) || (projectIdFromUrl(win.webContents.getURL()) ?? undefined) !== route) return;
  activeChats.set(win.id, { route, projectId });
}

/** Route is the fallback while a workspace is loading its first active tab. */
export function listActiveChatProjectIds(): string[] {
  const ids = new Set<string>();
  for (const [id, win] of trackedWindows) {
    if (win.isDestroyed() || win.webContents.isDestroyed() || win.webContents.isCrashed()) continue;
    const route = projectIdFromUrl(win.webContents.getURL()) ?? undefined;
    const active = activeChats.get(id);
    const projectId = active && active.route === route ? active.projectId : route;
    if (projectId) ids.add(projectId);
  }
  return [...ids];
}

export function listOpenProjectIds(): string[] {
  return [...new Set(projectWindows.values())].sort();
}

export function getWindowProjectId(windowId: number): string | undefined {
  return projectWindows.get(windowId);
}

export function isWorkspaceWindow(win: BrowserWindow): boolean {
  if (trackedWindows.get(win.id) !== win || win.isDestroyed()) return false;
  const route = win.webContents.getURL().split("#")[1]?.split("?")[0];
  return !route || route === "/" || /^\/project\/[^/]+$/.test(route);
}

export function isProjectOpenInAnotherWindow(projectId: string, windowId: number): boolean {
  return [...projectWindows].some(([id, project]) => id !== windowId && project === projectId);
}

/** 查找当前已打开指定项目的窗口 */
export function findProjectWindow(projectId: string): BrowserWindow | undefined {
  for (const [windowId, openProjectId] of projectWindows) {
    if (openProjectId !== projectId) continue;
    const win = trackedWindows.get(windowId);
    if (win && !win.isDestroyed()) return win;
  }
  return undefined;
}

/** 查找未打开任何项目且不在首次引导页的空闲窗口，供 CLI/拖放直接复用 */
export function findEmptyWorkspaceWindow(): BrowserWindow | undefined {
  for (const [windowId, win] of trackedWindows) {
    if (win.isDestroyed() || projectWindows.has(windowId)) continue;
    const url = win.webContents.getURL();
    if (/#\/onboarding(?:[/?#]|$)/.test(url)) continue;
    return win;
  }
  return undefined;
}

/** 将窗口恢复显示并前置聚焦 */
export function focusWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

/** 聚焦已打开指定项目的窗口；未找到时返回 false */
export function focusProjectWindow(projectId: string): boolean {
  const win = findProjectWindow(projectId);
  if (!win) return false;
  focusWindow(win);
  return true;
}

/** 等窗口把 projectId 登记进 projectWindows（loadURL 是异步的，靠 did-navigate 触发 sync）。
 *  isOpen / 超时 / 轮询间隔可注入，便于单测覆盖超时与延迟登记，不依赖真实 Electron 窗口。 */
export async function waitForProjectWindow(
  projectId: string,
  opts: { isOpen?: (id: string) => boolean; timeoutMs?: number; pollMs?: number } = {},
): Promise<void> {
  const isOpen = opts.isOpen ?? ((id: string) => listOpenProjectIds().includes(id));
  const deadline = Date.now() + (opts.timeoutMs ?? 5_000);
  while (!isOpen(projectId)) {
    if (Date.now() > deadline) {
      throw new Error("项目窗口已在桌面端打开，但尚未就绪，请返回项目列表重试");
    }
    await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? 50));
  }
}
