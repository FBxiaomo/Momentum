import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { BrowserWindow } from "electron";

/**
 * 主窗口几何状态的记忆（大小 / 位置 / 是否最大化）。
 *
 * 此前 macOS 每次启动都无条件 `maximize()`（`index.ts` 的 createWindow），用户手动调整过的
 * 窗口尺寸在重启后被重置。现在：有记录 → 恢复用户最后一次的状态；无记录（首次启动）→ 调用方
 * 保持既有默认行为（macOS 仍「启动即铺满」）。
 *
 * 落盘位置 `userData/window-state.json`：userData 已被重定向到 `~/.momentum/electron`
 * （见 index.ts 的 `app.setPath("userData", …)`），与 `update-downloaded.json` 同一处——属应用
 * 自身的 UI 状态，不是需要登记与保护的 `~/.momentum` 业务数据，故 check:em-home 无需登记。
 *
 * 只服务主窗口：多窗口共存时同一份记录会被互相覆盖，且恢复旧几何会让新窗口叠在主窗口上。
 */

export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState extends WindowRect {
  maximized: boolean;
}

/** 1280 宽的桌面可并排两个工作台。独立对话窗不需要项目向导和工具栏的宽度。 */
export const WINDOW_MIN_WIDTH = 640;
export const WINDOW_MIN_HEIGHT = 600;
export type WindowLayout = "workspace" | "mlin" | "editor";

const minWidths: Record<WindowLayout, number> = {
  workspace: WINDOW_MIN_WIDTH,
  mlin: 480,
  editor: 800,
};

/** Electron 的 workArea 使用逻辑像素，包含缩放和任务栏留白。 */
export function windowLimits(layout: WindowLayout, workArea: WindowRect) {
  return {
    minWidth: Math.min(minWidths[layout], workArea.width),
    minHeight: Math.min(WINDOW_MIN_HEIGHT, workArea.height),
  };
}

export function initialWindowBounds(layout: WindowLayout, area: WindowRect, saved?: WindowRect | null) {
  const limits = windowLimits(layout, area);
  const width = Math.min(area.width, Math.max(limits.minWidth, saved?.width ?? 1400));
  const height = Math.min(area.height, Math.max(limits.minHeight, saved?.height ?? 900));
  return { ...limits, width, height };
}

/** 恢复后至少要露出这么多像素才算「这块屏还看得见它」：外接屏拔掉后旧坐标会把窗口丢到屏幕外。 */
const MIN_VISIBLE = 100;

/** 几何变化写盘的防抖间隔（拖动缩放期间不逐帧写）。 */
const SAVE_DEBOUNCE_MS = 500;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * 校验磁盘上的记录并规整：字段齐全且有限、尺寸不小于窗口下限、与某块屏幕的工作区有足够重叠。
 * 任一条不满足返回 null —— 调用方按「无记录」处理（保持默认启动行为，不把窗口丢在屏幕外）。
 */
export function normalizeWindowState(raw: unknown, workAreas: WindowRect[]): WindowState | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  if (!isFiniteNumber(source.x) || !isFiniteNumber(source.y)
    || !isFiniteNumber(source.width) || !isFiniteNumber(source.height)) return null;

  const width = Math.round(source.width);
  const height = Math.round(source.height);
  const x = Math.round(source.x);
  const y = Math.round(source.y);

  // 先按旧尺寸寻找屏幕，避免扩大旧窗口后将它错误地归到相邻屏幕。
  let display: WindowRect | undefined;
  let overlap = 0;
  for (const area of workAreas) {
    const dx = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
    const dy = Math.min(y + height, area.y + area.height) - Math.max(y, area.y);
    if (dx > MIN_VISIBLE && dy > MIN_VISIBLE && dx * dy > overlap) {
      display = area;
      overlap = dx * dy;
    }
  }
  if (!display) return null;

  const size = initialWindowBounds("workspace", display, { x, y, width, height });
  // 仅在尺寸修正时挪动贴边窗口。保留用户有意选择的跨屏位置。
  const resized = width !== size.width || height !== size.height;
  return {
    x: resized ? Math.max(display.x, Math.min(x, display.x + display.width - size.width)) : x,
    y: resized ? Math.max(display.y, Math.min(y, display.y + display.height - size.height)) : y,
    width: size.width, height: size.height, maximized: source.maximized === true,
  };
}

/** 高缩放、小屏幕及跨屏移动时，最小尺寸不得把窗口撑出工作区。 */
export function syncWindowLimits(window: BrowserWindow, layout: WindowLayout): void {
  const { screen } = require("electron") as typeof import("electron");
  const sync = () => {
    if (window.isDestroyed()) return;
    const bounds = window.getNormalBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const { minWidth, minHeight } = windowLimits(layout, area);
    const [w, h] = window.getMinimumSize();
    if (w === minWidth && h === minHeight) return;
    window.setMinimumSize(minWidth, minHeight);
    if (window.isMaximized() || window.isMinimized() || window.isFullScreen()) return;
    const size = initialWindowBounds(layout, area, bounds);
    if (bounds.width === size.width && bounds.height === size.height) return;
    window.setBounds({
      x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - size.width)),
      y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - size.height)),
      width: size.width, height: size.height,
    });
  };
  window.on("moved", sync);
  screen.on("display-metrics-changed", sync);
  screen.on("display-removed", sync);
  window.once("closed", () => {
    screen.off("display-metrics-changed", sync);
    screen.off("display-removed", sync);
  });
}

function statePath(): string {
  // 延迟取 electron：本模块的校验部分是纯函数，单测里不引入 electron 运行时
  const { app } = require("electron") as typeof import("electron");
  return path.join(app.getPath("userData"), "window-state.json");
}

export function readWindowState(): WindowState | null {
  const file = statePath();
  if (!existsSync(file)) return null; // 首次启动：交给调用方的默认行为

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf-8"));
  } catch (error) {
    // 用户手改或写坏的配置文件属可预期场景：丢弃记录走默认行为，并留下可诊断的日志
    console.warn("[window-state] 状态文件解析失败，按无记录处理:", error instanceof Error ? error.message : String(error));
    return null;
  }

  const { screen } = require("electron") as typeof import("electron");
  const workAreas = screen.getAllDisplays().map((display) => display.workArea);
  return normalizeWindowState(raw, workAreas);
}

/**
 * 跟踪窗口几何并写盘：几何变化按防抖写，「关闭」时立即写一次（覆盖 Cmd+Q 这类
 * 不触发几何事件的退出）。`getNormalBounds()` 在最大化/最小化时给的是还原后的几何，
 * 正是下次要恢复的值。
 */
export function trackWindowState(window: BrowserWindow): void {
  let timer: NodeJS.Timeout | null = null;

  const save = (): void => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (window.isDestroyed()) return;
    const state: WindowState = { ...window.getNormalBounds(), maximized: window.isMaximized() };
    writeFileSync(statePath(), JSON.stringify(state, null, 2));
  };

  const schedule = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, SAVE_DEBOUNCE_MS);
  };

  // 逐个注册：BrowserWindow.on 的签名按事件名重载，传联合类型无法通过类型检查
  window.on("resize", schedule);
  window.on("move", schedule);
  window.on("maximize", schedule);
  window.on("unmaximize", schedule);
  window.on("close", save);
  window.on("closed", () => {
    if (timer) { clearTimeout(timer); timer = null; }
  });
}
