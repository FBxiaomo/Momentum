import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAnchoredPanel } from "./menu";

interface TooltipProps {
  tip: string;
  children: ReactNode;
  /** 浮层方向（相对被包元素） */
  side?: "top" | "bottom";
  /** 显示延迟 ms（默认 200——原生 title 的 ~1s 感知对比） */
  delay?: number;
  /** 消失延迟 ms（默认 200） */
  hideDelay?: number;
  /** wrapper 附加类（外包后原元素的 flex 布局类如 shrink-0 需移到这里） */
  className?: string;
}

export const Tooltip = memo(function Tooltip({ tip, children, side = "top", delay = 200, hideDelay = 200, className }: TooltipProps): JSX.Element {
  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [shown, setShown] = useState(false);
  useAnchoredPanel(shown, anchor, panel, "center", side === "top");

  const schedule = (next: boolean) => {
    clearTimeout(timer.current);
    if (next !== shown) timer.current = setTimeout(() => setShown(next), next ? delay : hideDelay);
  };
  const dismiss = () => {
    clearTimeout(timer.current);
    setShown(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") dismiss(); };
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", dismiss);
    };
  }, [shown]);

  return (
    <span
      ref={anchor}
      className={`relative inline-flex ${className ?? ""}`}
      onMouseEnter={() => schedule(true)}
      onMouseLeave={() => schedule(false)}
      onFocus={event => { if (event.target.matches(":focus-visible")) schedule(true); }}
      onBlur={dismiss}
      onPointerDown={dismiss}
    >
      {children}
      {shown && tip && createPortal(
        <span role="tooltip" ref={panel} className="md-tip md-anchor-tip">{tip}</span>,
        document.body,
      )}
    </span>
  );
});
