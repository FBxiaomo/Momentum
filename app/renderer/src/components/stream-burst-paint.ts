let segmenter: Intl.Segmenter | undefined;

const frameMs = 1000 / 60;
const maxWindowMs = 112;

/** 适应消息抵达间隔，不让高频快照堆积成队列。 */
export function packetWindow(previous: number, interval: number): number {
  if (interval <= 0 || interval > 350) return 76;
  const sample = Math.min(maxWindowMs, Math.max(frameMs, interval));
  return Math.round(previous * .35 + sample * .65);
}

export interface ProseBurst {
  target: string;
  start: number;
  duration: number;
  boundaries: number[];
}

/** 只有追加的普通文本参与分帧，改写、Markdown 结构、未闭合围栏和大块快照直接展示。 */
export function planProseBurst(previous: string, target: string, now: number, windowMs: number): ProseBurst | undefined {
  const n = target.length - previous.length;
  if (!previous || n < 2 || n > 256 || !target.startsWith(previous) || typeof Intl.Segmenter !== "function") return;
  const delta = target.slice(previous.length);
  if (/[\n\r`*_[\]\\|<>#~&]/u.test(delta)) return;
  if (previous.includes("```") && (previous.match(/```/g)?.length ?? 0) % 2) return;
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const boundaries: number[] = [];
  for (const { index, segment } of segmenter.segment(delta)) {
    boundaries.push(previous.length + index + segment.length);
  }
  if (boundaries.length < 2) return;
  return { target, start: now, duration: Math.min(maxWindowMs, windowMs, boundaries.length * 30), boundaries };
}

export function burstFrame(burst: ProseBurst, now: number): string {
  const { target, start, duration, boundaries } = burst;
  const elapsed = Math.max(0, now - start) + frameMs;
  if (elapsed >= duration) return target;
  const count = Math.max(1, Math.round(boundaries.length * elapsed / duration));
  return target.slice(0, boundaries[count - 1]);
}
