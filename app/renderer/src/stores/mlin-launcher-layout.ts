import { useEffect, useState, useSyncExternalStore } from "react";
import { DEFAULT_BOT, catId, isBot, type PetId } from "../components/mlin/cats/cat-state";
import { botKey, readBots } from "../components/mlin/cats/bot-store";

/**
 * Mlin 悬浮伙伴的布局偏好（尺寸 / 位置 / 是否隐藏 / 形象）。
 *
 * 存在 localStorage：这是纯界面偏好，且被同机多个 Electron 窗口共享；
 * 与「Mlin 助理配置」（mlin-config.json，主进程所有）分开，避免每次拖动都走 IPC 落盘。
 */

export const launcherSize = { min: 64, max: 160, step: 4, default: 96 } as const;

export interface LauncherPosition { x: number; y: number }

const sizeKey = "momentum.mlin.launcher.size";
const positionKey = "momentum.mlin.launcher.position";
const hiddenKey = "momentum.mlin.launcher.hide-character";
const styleKey = "momentum.mlin.launcher.style";
const dockKey = "momentum.mlin.launcher.dock-composer";
const changed = "momentum:mlin-launcher-layout";


interface LauncherLayout {
  size: number;
  hidden: boolean;
  position: LauncherPosition | null;
  style: PetId;
  /** 停靠在会话输入框上沿；false 时使用 position 自由摆放 */
  docked: boolean;
}

function readLayout(): LauncherLayout {
  let size: number = launcherSize.default;
  let hidden = false;
  let style: PetId = DEFAULT_BOT;
  let docked = true;
  try {
    hidden = localStorage.getItem(hiddenKey) === "true";
    style = readCat();
    docked = localStorage.getItem(dockKey) !== "false";
    const storedSize = Number(localStorage.getItem(sizeKey));
    if (Number.isInteger(storedSize) && storedSize >= launcherSize.min && storedSize <= launcherSize.max) {
      size = storedSize;
    }
    const position = JSON.parse(localStorage.getItem(positionKey) ?? "null") as LauncherPosition | null;
    // 位置以 0~1 的比例保存，窗口缩放后仍能落在可视区内
    if (position && [position.x, position.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) {
      return { size, hidden, position, style, docked };
    }
    return { size, hidden, position: null, style, docked };
  } catch { /* 存储不可用或内容损坏时退回默认位置 */ }
  return { size, hidden, position: null, style, docked };
}

export function useMlinLauncherLayout(): LauncherLayout {
  const [layout, setLayout] = useState(readLayout);
  useEffect(() => {
    const refresh = () => setLayout(readLayout());
    const storageChanged = (event: StorageEvent) => {
      if (event.key === sizeKey || event.key === positionKey || event.key === hiddenKey || event.key === styleKey || event.key === dockKey || event.key === botKey || event.key === null) {
        refresh();
      }
    };
    window.addEventListener("storage", storageChanged);
    window.addEventListener(changed, refresh);
    refresh();
    return () => {
      window.removeEventListener("storage", storageChanged);
      window.removeEventListener(changed, refresh);
    };
  }, []);
  return layout;
}

export function setLauncherSize(size: number): void {
  if (!Number.isFinite(size)) return;
  localStorage.setItem(sizeKey, String(Math.min(launcherSize.max, Math.max(launcherSize.min, Math.round(size)))));
  window.dispatchEvent(new Event(changed));
}

export function saveLauncherPosition(position: LauncherPosition | null): void {
  if (position) localStorage.setItem(positionKey, JSON.stringify(position));
  else localStorage.removeItem(positionKey);
  window.dispatchEvent(new Event(changed));
}

export function setCharacterDocked(docked: boolean): void {
  if (docked) localStorage.removeItem(dockKey);
  else localStorage.setItem(dockKey, "false");
  window.dispatchEvent(new Event(changed));
}

export function setCharacterHidden(hidden: boolean): void {
  if (hidden) localStorage.setItem(hiddenKey, "true");
  else localStorage.removeItem(hiddenKey);
  window.dispatchEvent(new Event(changed));
}

function listenToCat(notify: () => void) {
  const onStorage = (event: StorageEvent) => { if (!event.key || event.key === styleKey || event.key === botKey) notify(); };
  window.addEventListener("storage", onStorage);
  window.addEventListener(changed, notify);
  return () => { window.removeEventListener("storage", onStorage); window.removeEventListener(changed, notify); };
}
function readCat(): PetId {
  try {
    const id = catId(localStorage.getItem(styleKey));
    return isBot(id) && !readBots().some(bot => bot.id === id) ? DEFAULT_BOT : id;
  } catch { return DEFAULT_BOT; }
}
export function useCatId(): PetId {
  return useSyncExternalStore(listenToCat, readCat, () => DEFAULT_BOT);
}
export function setCharacterStyle(style: PetId): void {
  localStorage.setItem(styleKey, style);
  window.dispatchEvent(new Event(changed));
}
