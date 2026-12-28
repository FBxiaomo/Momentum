export const SIDEBAR_WIDTH_STORAGE_KEY = "momentum.sidebar.width";
export const SIDEBAR_DEFAULT_WIDTH = 280;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 480;
export const SIDEBAR_MAIN_MIN_WIDTH = 380;

/**
 * 将侧边栏目标宽度限制在允许范围内，并为主工作区预留最小可用宽度。
 */
export function clampSidebarWidth(width: number, viewportWidth?: number): number {
  const dynamicMax =
    typeof viewportWidth === "number" && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, viewportWidth - SIDEBAR_MAIN_MIN_WIDTH))
      : SIDEBAR_MAX_WIDTH;
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.round(Math.max(SIDEBAR_MIN_WIDTH, Math.min(width, dynamicMax)));
}

/**
 * 读取持久化的侧边栏宽度；无效或未设置时返回 undefined（回退至响应式默认宽度）。
 */
export function readSidebarWidth(
  storage: Pick<Storage, "getItem"> | undefined = typeof localStorage !== "undefined" ? localStorage : undefined,
): number | undefined {
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw == null || raw === "") return undefined;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value >= SIDEBAR_MIN_WIDTH && value <= SIDEBAR_MAX_WIDTH
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 持久化侧边栏宽度；传入 undefined 时清除记录并恢复默认宽度。
 */
export function writeSidebarWidth(
  width: number | undefined,
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined = typeof localStorage !== "undefined" ? localStorage : undefined,
): void {
  if (!storage) return;
  try {
    if (width === undefined) storage.removeItem(SIDEBAR_WIDTH_STORAGE_KEY);
    else storage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch {
    /* 当前窗口仍保留内存中的宽度状态 */
  }
}
