interface StreamSnapshot {
  text: string;
  prefix: string;
  tail?: boolean;
  streaming?: boolean;
}

/** 只合并同一个流式尾块的追加。切到另一块、改写或离开尾部时不能等下一帧。 */
export function canBatchAppend(previous: StreamSnapshot, next: StreamSnapshot): boolean {
  return !!(previous.streaming && next.streaming && previous.tail && next.tail &&
    previous.prefix === next.prefix && next.text.startsWith(previous.text));
}

/** 大代码块的重排开销较高，合并短时间内的追加；围栏跨包闭合时立即展示后文。 */
export function deferLargeCodePaint(previous: StreamSnapshot, next: StreamSnapshot, elapsedMs: number): boolean {
  return elapsedMs < 64 && canBatchAppend(previous, next) && !next.text.includes("```", previous.text.length - 2);
}
