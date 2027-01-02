import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { motionAllowed, motionTiming } from "../lib/material-motion";

// 在提交列表变更前按视口采样，开销只与侧栏可见高度有关。直接记录有稳定 key 的 DOM 节点，
// 因而标题更新、用户正在改名、列表首项被移除时都不需要猜测行号。
function visibleRows(view: HTMLElement) {
  const rows = new Map<HTMLElement, number>();
  const { left, width, top, bottom } = view.getBoundingClientRect();
  for (let y = top + 2; y < bottom; y += 22) {
    const row = document.elementFromPoint(left + width / 2, y)?.closest<HTMLElement>(".pt-project-row, .pt-session-item");
    if (row && view.contains(row) && !rows.has(row)) rows.set(row, row.getBoundingClientRect().top);
  }
  return rows;
}

export function useTreeMotion(list: RefObject<HTMLElement | null>, search: string, projects: object, sessions: object) {
  const pending = useRef<{ view: HTMLElement; rows: Map<HTMLElement, number>; scroll: number } | null>(null);
  const moving = useRef(new Map<HTMLElement, Animation>());
  const capture = useCallback(() => {
    const view = list.current?.closest<HTMLElement>(".sb-content");
    if (!view || pending.current || view.closest("[inert]") || !document.elementFromPoint) return;
    pending.current = { view, rows: visibleRows(view), scroll: view.scrollTop };
    // 某些重复事件不会引起 React 更新，快照不跨帧使用。
    requestAnimationFrame(() => { pending.current = null; });
  }, [list]);

  useLayoutEffect(() => {
    const before = pending.current;
    pending.current = null;
    if (!before || search || !before.view.isConnected || !before.rows.size) return;
    const { view, rows, scroll } = before;
    const deltas: number[] = [];
    for (const [row, top] of rows) {
      if (row.isConnected) deltas.push(row.getBoundingClientRect().top - top);
    }
    // 多行共同移动才校正滚动，避免跟随被置顶或移到首位的单条会话。
    if (scroll > 0 && view.scrollTop === scroll && deltas.length) {
      deltas.sort((a, b) => a - b);
      const shift = deltas[Math.floor(deltas.length / 2)]!;
      if (Math.abs(shift) >= 1) view.scrollTop += shift;
    }
    if (!motionAllowed(view)) return;
    const after = visibleRows(view);
    const timing = motionTiming(view);
    for (const [row, top] of after) {
      const start = rows.get(row);
      if (start === undefined || Math.abs(start - top) < 1) continue;
      const running = moving.current;
      running.get(row)?.cancel();
      const distance = Math.max(-timing.distance, Math.min(timing.distance, start - row.getBoundingClientRect().top));
      const move = row.animate([{ translate: `0 ${distance}px` }, { translate: "0 0" }], timing.spatialTrack);
      running.set(row, move);
      const release = () => { if (running.get(row) === move) running.delete(row); };
      void move.finished.then(release, release);
    }
  }, [projects, sessions, search]);

  useLayoutEffect(() => {
    const running = moving.current;
    return () => { for (const move of running.values()) move.cancel(); };
  }, []);
  return capture;
}
