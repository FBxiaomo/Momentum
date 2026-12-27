import { useEffect, useState } from "react";

export interface SeasonalAnchorBox {
  /** 装饰舞台相对于视口的 left */
  left: number;
  /** 装饰舞台相对于视口的 bottom（对齐输入框上沿） */
  bottom: number;
  /** 装饰舞台宽度 */
  width: number;
  /** 是否进入窄窗退化模式 */
  narrow: boolean;
}

const COMPOSER_SELECTOR = ".input-card:not([inert] *):not([aria-hidden='true'] *)";

function measureAnchor(companionSize: number): SeasonalAnchorBox | null {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  const el = document.querySelector(COMPOSER_SELECTOR);
  if (!(el instanceof HTMLElement)) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width < 80 || rect.height < 20) return null;
  // Keep the trim on the straight edge. Move the companion by the same 18px on wide cards.
  const insetRight = rect.width < 380 ? 6 : 24;
  const width = Math.min(Math.max(210, companionSize * 2.15), rect.width - 6 - insetRight);
  if (width < 72) return null;
  const rightEdge = Math.min(window.innerWidth - 2, rect.right - insetRight);
  const left = Math.max(rect.left + 6, rightEdge - width);
  const bottom = Math.max(15, Math.min(window.innerHeight - 162, window.innerHeight - rect.top));
  return {
    left: Math.round(left),
    bottom: Math.round(bottom),
    width: Math.round(Math.min(width, rightEdge - left)),
    narrow: rect.width < 380,
  };
}

/**
 * 追踪当前活跃 `.input-card` 的上沿安全区域，绝不修改输入卡片布局或伙伴锚点。
 */
export function useSeasonalLayout(enabled: boolean, companionSize: number): SeasonalAnchorBox | null {
  const [box, setBox] = useState<SeasonalAnchorBox | null>(null);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") {
      setBox(null);
      return;
    }

    let raf: number | undefined;
    let observed: Element | null = null;
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;

    function update() {
      raf = undefined;
      const current = document.querySelector(COMPOSER_SELECTOR);
      if (current !== observed) {
        if (observed && ro) ro.unobserve(observed);
        observed = current;
        if (observed && ro) ro.observe(observed);
      }
      const next = measureAnchor(companionSize);
      setBox((prev) => {
        if (!prev && !next) return prev;
        if (
          prev &&
          next &&
          prev.left === next.left &&
          prev.bottom === next.bottom &&
          prev.width === next.width &&
          prev.narrow === next.narrow
        ) {
          return prev;
        }
        return next;
      });
    }

    function schedule() {
      if (raf !== undefined) return;
      raf = window.requestAnimationFrame(update);
    }

    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(schedule) : null;
    mo?.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-hidden", "inert", "class"] });

    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    document.addEventListener("visibilitychange", schedule);
    update();

    return () => {
      if (raf !== undefined) window.cancelAnimationFrame(raf);
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [enabled, companionSize]);

  return box;
}
