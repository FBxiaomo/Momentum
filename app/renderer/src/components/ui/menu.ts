import { useLayoutEffect, type KeyboardEvent, type RefObject } from "react";
import { registerOverlay } from "../../lib/overlay-stack";

export type PanelAlign = "start" | "center" | "end";

/** 按布局尺寸定位，避免把入场动画的缩放、位移算进菜单宽高。 */
export function useAnchoredPanel(
  open: boolean,
  anchor: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
  align: PanelAlign,
  preferAbove = false,
  /** 锚点自身宽度做弹簧动画时传 false：避免每一帧重算浮层位置导致选定器框体抖动 */
  observeAnchor = true,
): void {
  useLayoutEffect(() => {
    const trigger = anchor.current;
    const popup = panel.current;
    if (!open || !trigger || !popup) return;
    const listbox = popup.getAttribute("role") === "listbox";
    const limit = listbox ? 280 : Infinity;
    // 锚点宽度做弹簧动画时冻结初始锚点矩形：内容区/滚动触发的重新定位都不会跟着宽度变化抖动
    const frozenRect = observeAnchor ? null : trigger.getBoundingClientRect();
    const place = (live = false) => {
      const rect = frozenRect && !live ? frozenRect : trigger.getBoundingClientRect();
      const inset = 8;
      const gap = 6;
      const above = Math.max(0, rect.top - gap - inset);
      const below = Math.max(0, window.innerHeight - rect.bottom - gap - inset);
      if (listbox) {
        popup.style.minWidth = `${Math.min(rect.width, window.innerWidth - 2 * inset)}px`;
      }
      const width = popup.offsetWidth;
      const height = Math.min(popup.scrollHeight, limit);
      const up = preferAbove ? above >= height || above >= below : below < height && above > below;
      const aligned = align === "end" ? rect.right - width
        : align === "center" ? rect.left + (rect.width - width) / 2 : rect.left;
      const left = Math.max(inset, Math.min(aligned, window.innerWidth - width - inset));
      popup.dataset.side = up ? "above" : "below";
      popup.style.setProperty("--md-origin-x", `${Math.max(0, Math.min(width, rect.left + rect.width / 2 - left))}px`);
      popup.style.left = `${left}px`;
      popup.style.top = up ? "auto" : `${rect.bottom + gap}px`;
      popup.style.bottom = up ? `${window.innerHeight - rect.top + gap}px` : "auto";
      popup.style.maxHeight = `${Math.min(up ? above : below, limit)}px`;
    };
    place();
    const unregister = registerOverlay(popup);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => place());
    if (observeAnchor) observer?.observe(trigger);
    observer?.observe(popup);
    const card = trigger.closest(".input-card");
    if (card) observer?.observe(card);
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node && popup.contains(event.target))) place();
    };
    const resize = () => place(true);
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", scroll, true);
    return () => {
      observer?.disconnect();
      unregister();
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [align, anchor, observeAnchor, open, panel, preferAbove]);
}

/** 菜单和选项列表共用方向键、首尾跳转，保留原生按钮的确认行为。 */
export function navigateMenu(event: KeyboardEvent<HTMLElement>): void {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled, [aria-disabled="true"])'));
  if (!items.length) return;
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  const last = items.length - 1;
  const next = event.key === "Home" ? 0 : event.key === "End" ? last
    : event.key === "ArrowDown" ? (index + 1) % items.length : index <= 0 ? last : index - 1;
  event.preventDefault();
  items[next]?.focus();
}
