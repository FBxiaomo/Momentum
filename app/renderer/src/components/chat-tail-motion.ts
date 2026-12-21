// Kimi Code 对齐：回底胶囊在离开底部超过半屏时显示，回到 80px 内隐藏，中间区间保持原状态。
export const CHAT_JUMP_HIDE_DISTANCE = 80;
// 与 Kimi Code 的 followThreshold 一致：距底 24px 内向下滚回即恢复跟随。
export const CHAT_FOLLOW_THRESHOLD_PX = 24;
// 悬浮输入区上方的渐隐过渡高度；内容底部留白 = 输入区高度 + 该值。
export const CHAT_DOCK_FADE_PX = 48;

export function showTailButton(el: Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">, visible: boolean) {
  if (!(el.clientHeight > 0)) return false;
  const gap = el.scrollHeight - el.clientHeight - Math.max(0, el.scrollTop);
  if (gap > el.clientHeight / 2) return true;
  if (gap <= CHAT_JUMP_HIDE_DISTANCE) return false;
  return visible;
}

export function chatBottomPadding(dockHeight: number): string {
  return `${Math.max(0, dockHeight) + CHAT_DOCK_FADE_PX}px`;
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
