import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { motionAllowed, motionTiming } from "./material-motion";

interface Surface {
  rect: DOMRect;
  radius: string;
  fill: string;
}

export interface ContainerOrigin {
  element: HTMLElement;
  focusTarget: HTMLElement | null;
  surface: Surface;
  preview: HTMLElement;
}

function surfaceOf(element: HTMLElement): Surface {
  const style = getComputedStyle(element);
  return {
    rect: element.getBoundingClientRect(),
    radius: style.borderRadius || "0px",
    fill: style.backgroundColor,
  };
}

export function captureContainerOrigin(element: HTMLElement, label?: string, focusTarget: HTMLElement | null = element): ContainerOrigin {
  const surface = surfaceOf(element);
  const image = element.querySelector("img");
  const preview = image ? image.cloneNode(false) as HTMLImageElement : document.createElement("span");
  if (preview instanceof HTMLImageElement) {
    preview.className = "md-transform-preview-image";
    preview.alt = "";
  } else {
    preview.className = "md-transform-preview-label";
    preview.textContent = label ?? element.textContent;
    const style = getComputedStyle(element);
    preview.style.font = style.font;
    preview.style.color = style.color;
  }
  return { element, focusTarget, surface, preview };
}

function frame(surface: Surface, viewport: DOMRect): Keyframe {
  const { rect, radius } = surface;
  return {
    left: `${rect.left - viewport.left}px`,
    top: `${rect.top - viewport.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    borderRadius: radius,
  };
}

function clipTo(surface: Surface, bounds: DOMRect): string {
  const { rect, radius } = surface;
  return `inset(${rect.top - bounds.top}px ${bounds.right - rect.right}px ${bounds.bottom - rect.bottom}px ${rect.left - bounds.left}px round ${radius})`;
}

function createPlate(root: HTMLElement, origin: ContainerOrigin): HTMLDivElement {
  const plate = document.createElement("div");
  plate.className = "md-transform-plate";
  plate.setAttribute("aria-hidden", "true");
  plate.append(origin.preview.cloneNode(true));
  root.append(plate);
  return plate;
}

function visibleOrigin(origin: ContainerOrigin): boolean {
  const element = origin.element;
  if (!element.isConnected || element.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  // The list or attachment can have scrolled away while the viewer was open.
  const hit = document.elementsFromPoint?.(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return !!hit?.some(node => element.contains(node));
}

/** The first child is the live destination. The animation owns only visual
 *  frames, so there are no cloned controls, duplicated handlers or delayed data reads. */
export function useContainerTransform(
  rootRef: RefObject<HTMLDivElement | null>,
  origin: ContainerOrigin | undefined,
  onClose: () => void,
  { enabled = !!origin, ready = true, key }: { enabled?: boolean; ready?: boolean; key?: unknown } = {},
): () => void {
  const animations = useRef<Animation[]>([]);
  const plateRef = useRef<HTMLElement | null>(null);
  const closing = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const clear = useCallback(() => {
    animations.current.forEach(animation => animation.cancel());
    animations.current = [];
    plateRef.current?.remove();
    plateRef.current = null;
  }, []);

  useLayoutEffect(() => {
    closing.current = false;
    return clear;
  }, [clear, enabled, key, origin]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const panel = root?.firstElementChild;
    if (closing.current || !enabled || !ready || !root || !(panel instanceof HTMLElement) || !motionAllowed(root)) return;
    const motion = motionTiming(root);
    const bounds = surfaceOf(panel);
    const canMorph = origin && origin.surface.rect.width > 0 && origin.surface.rect.height > 0 &&
      bounds.rect.width > 0 && bounds.rect.height > 0;
    if (canMorph) {
      const plate = createPlate(root, origin);
      plateRef.current = plate;
      const viewport = root.getBoundingClientRect();
      // M3 Motion Physics：容器几何形变走 Default Spatial 弹簧，透明度与遮罩色走 Default Effects（零过冲）
      const geometry = { ...motion.spatialDefault, fill: "both" as const };
      animations.current = [
        plate.animate([frame(origin.surface, viewport), frame(bounds, viewport)], geometry),
        plate.animate([{ backgroundColor: origin.surface.fill }, { backgroundColor: bounds.fill }], { ...motion.effectsDefault, fill: "both" }),
        plate.animate([{ opacity: 1 }, { opacity: 0 }], { ...motion.exit, fill: "both" }),
        panel.animate([{ clipPath: clipTo(origin.surface, bounds.rect) }, { clipPath: clipTo(bounds, bounds.rect) }], geometry),
        panel.animate([{ opacity: 0 }, { opacity: 1 }], { ...motion.effectsDefault, fill: "both" }),
      ];
    } else {
      animations.current = [panel.animate([{ opacity: 0 }, { opacity: 1 }], { ...motion.effectsDefault, fill: "both" })];
    }
    const opening = animations.current;
    if (origin && !root.classList.contains("modal-overlay")) {
      opening.push(root.animate(
        [{ backgroundColor: "transparent" }, { backgroundColor: getComputedStyle(root).backgroundColor }],
        motion.effectsDefault,
      ));
    }
    void Promise.allSettled(opening.map(animation => animation.finished)).then(() => {
      if (opening === animations.current && !closing.current) clear();
    });
  }, [clear, enabled, key, origin, ready, rootRef]);

  return useCallback(() => {
    const root = rootRef.current;
    const panel = root?.firstElementChild;
    if (closing.current) return;
    if (!enabled || !root || !(panel instanceof HTMLElement) || !motionAllowed(root)) {
      closeRef.current();
      return;
    }

    const motion = motionTiming(root);
    const wasOpening = animations.current.length > 0;
    closing.current = true;
    // Keep the destination alive until its visual exit has settled.
    const exit = root.animate([{ opacity: 1 }, { opacity: 0 }], { ...motion.exit, fill: "forwards" });
    animations.current.push(exit);
    if (!wasOpening && origin && visibleOrigin(origin)) {
      const plate = createPlate(root, origin);
      plateRef.current = plate;
      const viewport = root.getBoundingClientRect();
      const from = surfaceOf(panel), to = surfaceOf(origin.element);
      animations.current.push(
        plate.animate([frame(from, viewport), frame(to, viewport)], { ...motion.exit, fill: "both" }),
        plate.animate([{ backgroundColor: from.fill }, { backgroundColor: to.fill }], { ...motion.exit, fill: "both" }),
        plate.animate([{ opacity: 0 }, { opacity: 1 }], { ...motion.enter, duration: motion.exit.duration, fill: "both" }),
        panel.animate([{ opacity: 1 }, { opacity: 0 }], { ...motion.exit, fill: "both" }),
      );
    }
    void exit.finished.then(() => {
      if (!closing.current || !root.isConnected) return;
      clear();
      closeRef.current();
    }, () => {});
  }, [clear, enabled, origin, rootRef]);
}
