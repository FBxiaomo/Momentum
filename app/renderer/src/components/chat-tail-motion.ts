// Separate thresholds keep small scroll corrections from toggling the button.
export function showTailButton(el: Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">, visible: boolean) {
  const gap = el.scrollHeight - el.clientHeight - Math.max(0, el.scrollTop);
  return el.clientHeight > 0 && (visible ? gap > 24 : gap >= 96);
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
