import { useLayoutEffect, useRef } from "react";

interface SelectionIndicatorProps {
  /** 触发重新测量的当前选中值 */
  value: string;
  /** 查找激活按钮的选择器，默认匹配分段按钮，侧栏可传 button[aria-current="page"] */
  selector?: string;
  className?: string;
}

/**
 * 仅驱动选中态底板滑块做可打断的弹簧位移，按钮自身几何、配色与键盘语义保持原样。
 * 使用相对宿主的视口差值 + scroll 偏移定位，支持嵌套分组（如设置页侧栏分组）及滚动容器。
 */
export function SelectionIndicator({
  value,
  selector = 'button[aria-pressed="true"]',
  className = "selection-indicator",
}: SelectionIndicatorProps): JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const indicator = ref.current;
    const host = indicator?.parentElement;
    if (!indicator || !host) return;

    let frame = 0;
    const update = () => {
      const selected = host.querySelector<HTMLElement>(selector);
      if (!selected) {
        indicator.hidden = true;
        delete indicator.dataset.positioned;
        return;
      }
      // 使用 offset 几何（不受按钮 :active 的 transform: scale 影响），沿 offsetParent 累加到 host
      const width = selected.offsetWidth;
      const height = selected.offsetHeight;
      // 未布局或隐藏（如窄屏侧栏隐藏、happy-dom 无真实几何）时退回按钮自身激活样式
      if (width <= 0 || height <= 0) {
        indicator.hidden = true;
        delete indicator.dataset.positioned;
        return;
      }
      let x = 0;
      let y = 0;
      let node: HTMLElement | null = selected;
      while (node && node !== host) {
        x += node.offsetLeft;
        y += node.offsetTop;
        node = node.offsetParent as HTMLElement | null;
      }
      if (node !== host) {
        const hostRect = host.getBoundingClientRect();
        const rect = selected.getBoundingClientRect();
        x = rect.left - hostRect.left - host.clientLeft + host.scrollLeft;
        y = rect.top - hostRect.top - host.clientTop + host.scrollTop;
      }
      indicator.hidden = false;
      indicator.style.width = `${width}px`;
      indicator.style.height = `${height}px`;
      indicator.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      if (indicator.dataset.positioned !== "true" && !frame) {
        // 首次定位不做过渡动画；之后每次切换均为可随时打断的 M3 弹簧过渡
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (!indicator.hidden) indicator.dataset.positioned = "true";
        });
      }
    };

    update();
    if (typeof ResizeObserver === "undefined") {
      return () => { if (frame) cancelAnimationFrame(frame); };
    }
    const observer = new ResizeObserver(update);
    observer.observe(host);
    host.querySelectorAll("button").forEach(button => observer.observe(button));
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [value, selector]);

  return <span ref={ref} className={className} aria-hidden="true" hidden />;
}
