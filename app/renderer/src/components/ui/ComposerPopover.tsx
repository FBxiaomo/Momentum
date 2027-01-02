import { Fragment, useLayoutEffect, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { isCompositionKey, useAnchoredPanel, type PanelAlign } from "./menu";
import { hasOpenModal, registerLocalEscape } from "./Modal";
import { useLayerPresence } from "./use-layer-presence";

const openedEvent = "momentum-composer-popover-opened";

/** Position input-card popovers against the trigger's actual viewport bounds. */
export function ComposerPopover({ open = true, anchor, panel, onDismiss, children, className = "", align = "start", role = "dialog", observeAnchor = true, ...props }: {
  open?: boolean;
  anchor: RefObject<HTMLElement | null>;
  panel: RefObject<HTMLDivElement | null>;
  onDismiss: (reason: "escape" | "outside") => void;
  children: ReactNode | (() => ReactNode);
  className?: string;
  align?: PanelAlign;
  role?: "dialog" | "menu";
  /** 锚点宽度会弹性变化时传 false，避免浮层跟着每帧重新定位 */
  observeAnchor?: boolean;
  id?: string;
  "aria-label": string;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  onFocusCapture?: React.FocusEventHandler<HTMLDivElement>;
}): JSX.Element | null {
  const presence = useLayerPresence(open ? true : null, panel);
  useAnchoredPanel(open, anchor, panel, align, true, observeAnchor);
  useLayoutEffect(() => {
    if (!open) return;
    panel.current?.dispatchEvent(new Event(openedEvent, { bubbles: true }));
  }, [open, panel]);

  useLayoutEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!(event.target instanceof Node) || panel.current?.contains(event.target) || anchor.current?.contains(event.target)) return;
      onDismiss("outside");
    };
    const focusOutside = (event: FocusEvent) => { if (event.target !== document.body) outside(event); };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isCompositionKey(event) || event.defaultPrevented || hasOpenModal()) return;
      event.preventDefault();
      onDismiss("escape");
    };
    const unregister = hasOpenModal() && anchor.current ? registerLocalEscape(anchor.current, () => onDismiss("escape")) : undefined;
    const blur = () => onDismiss("outside");
    document.addEventListener("mousedown", outside);
    document.addEventListener("focusin", focusOutside);
    document.addEventListener(openedEvent, outside);
    document.addEventListener("keydown", keyDown);
    window.addEventListener("blur", blur);
    return () => {
      unregister?.();
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("focusin", focusOutside);
      document.removeEventListener(openedEvent, outside);
      document.removeEventListener("keydown", keyDown);
      window.removeEventListener("blur", blur);
    };
  }, [anchor, onDismiss, open, panel]);

  if (!presence.value) return null;
  return createPortal(
    <div ref={panel} role={role} className={`composer-popover md-floating no-drag z-dropdown ${className}`} {...props} {...presence.layerProps}>
      <Fragment key={presence.cycle}>{typeof children === "function" ? children() : children}</Fragment>
    </div>, document.body);
}
