// Kimi Code 对齐：回底胶囊在离开底部超过半屏时显示，回到 80px 内隐藏，中间区间保持原状态。
export const CHAT_JUMP_HIDE_DISTANCE = 80;
// 与 Kimi Code 的 followThreshold 一致：距底 24px 内向下滚回即恢复跟随。
export const CHAT_FOLLOW_THRESHOLD_PX = 24;
// 输入区占用独立布局空间；滚动区底部仅留渐隐过渡的高度。
export const CHAT_DOCK_FADE_PX = 54;

export type ReadingAnchor = { kind: "control" | "row"; key: string; offset: number }[];

/** 只保留稳定标识与相对位置，不让已离开虚拟窗口的节点留在内存中。 */
export function captureReadingAnchor(el: HTMLElement, inspecting: boolean): ReadingAnchor {
  const { top, bottom } = el.getBoundingClientRect();
  const anchors: ReadingAnchor = [];
  const button = inspecting ? document.activeElement : null;
  const id = button?.getAttribute("aria-controls");
  if (button && id && button.hasAttribute("aria-expanded") && el.contains(button)) {
    anchors.push({ kind: "control", key: id, offset: button.getBoundingClientRect().top - top });
  }
  // 首行在结算时可能折成零高，或从待发队列中移除。第二个可见行仍能定位原文。
  const limit = anchors.length + 2;
  for (const row of el.querySelectorAll<HTMLElement>("[data-reader-key]")) {
    const rect = row.getBoundingClientRect();
    if (rect.top >= bottom) break;
    if (rect.height <= 0 || rect.bottom <= top + 1) continue;
    anchors.push({ kind: "row", key: row.dataset.readerKey!, offset: rect.top - top });
    if (anchors.length === limit) break;
  }
  return anchors;
}

export function restoreReadingAnchor(el: HTMLElement, anchors: ReadingAnchor): void {
  let rows: HTMLElement[] | undefined;
  for (const anchor of anchors) {
    let row: HTMLElement | undefined;
    if (anchor.kind === "control") {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && el.contains(focused) && focused.getAttribute("aria-controls") === anchor.key) row = focused;
    } else {
      rows ??= Array.from(el.querySelectorAll<HTMLElement>("[data-reader-key]"));
      row = rows.find(candidate => candidate.dataset.readerKey === anchor.key);
    }
    if (!row || !row.offsetHeight) continue;
    const diff = row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
    if (Math.abs(diff) > 1) el.scrollBy({ top: diff, behavior: "instant" });
    return;
  }
}

export function showTailButton(el: Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">, visible: boolean) {
  if (!(el.clientHeight > 0)) return false;
  const gap = el.scrollHeight - el.clientHeight - Math.max(0, el.scrollTop);
  if (gap > el.clientHeight / 2) return true;
  if (gap <= CHAT_JUMP_HIDE_DISTANCE) return false;
  return visible;
}

export interface ChatTailDriver {
  frame(next: (time: number) => void): number;
  cancel(frame: number): void;
  read(): { top: number; end: number; reduced: boolean } | null;
  write(top: number): void;
  reached(): void;
}

// A single cancellable position writer; deliberately never target a virtual row index.
// Re-read the actual scroll extent each frame (live cards, padding and runway are outside
// the virtual list). Content updates coalesce rather than restarting a smooth scroll.
export function createChatTailMotion(driver: ChatTailDriver) {
  let frame: number | null = null, lastTime = 0;
  const step = (time: number) => {
    frame = null;
    const position = driver.read();
    if (!position) { lastTime = 0; return; }
    const {top,end,reduced} = position;
    const delta = end-top;
    if (reduced || Math.abs(delta) <= 2) {
      if (delta !== 0) driver.write(end);
      lastTime = 0; driver.reached(); return;
    }
    const elapsed = lastTime ? Math.min(40,Math.max(1,time-lastTime)) : 16;
    lastTime = time;
    const amount = Math.min(Math.abs(delta),Math.max(1,Math.abs(delta)*(1-Math.exp(-elapsed/66))));
    driver.write(top+Math.sign(delta)*amount);
    frame = driver.frame(step);
  };
  return {
    request() { if (frame === null) frame = driver.frame(step); },
    cancel() { if (frame !== null) driver.cancel(frame); frame = null; lastTime = 0; },
    get moving() { return frame !== null; },
  };
}
