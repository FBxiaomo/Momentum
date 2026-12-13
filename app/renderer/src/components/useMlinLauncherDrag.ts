import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { saveLauncherPosition, type LauncherPosition } from "../stores/mlin-launcher-layout";
import { mlinReleaseProgress, planMlinRelease, type PointerSample } from "./mlin-launcher-inertia";

const dragThreshold = 5;
const maxSamples = 16;
const fraction = (offset: number, span: number) => (span > 0 ? Math.max(0, Math.min(1, offset / span)) : 0);
const sample = (e: {clientX:number;clientY:number;timeStamp:number}): PointerSample =>
  ({x:e.clientX,y:e.clientY,t:e.timeStamp});

interface Settlement { frame:number; last:LauncherPosition }

/** Drag in normalized window coordinates; after release only the final settled position is saved. */
export function useMlinLauncherDrag(saved: LauncherPosition | null, enabled: boolean, onSaveError: () => void) {
  const [preview, setPreview] = useState<LauncherPosition | null>(null);
  const [dragging, setDragging] = useState(false);
  const [settling, setSettling] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const gesture = useRef<AbortController | null>(null);
  const motion = useRef<Settlement | null>(null);
  const suppressClick = useRef(false);
  const saveError = useRef(onSaveError);
  useEffect(() => { saveError.current = onSaveError; }, [onSaveError]);

  const persist = useCallback((position: LauncherPosition) => {
    try { saveLauncherPosition(position); }
    catch { saveError.current(); }
  }, []);

  const stopMotion = useCallback(() => {
    const current = motion.current;
    if (!current) return;
    window.cancelAnimationFrame(current.frame);
    motion.current = null;
    setSettling(false);
    return current.last;
  }, []);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const stopIfNeeded = () => {
      if (!document.hidden && !reduced.matches) return;
      const current = stopMotion();
      if (current) { persist(current); setPreview(null); }
    };
    document.addEventListener("visibilitychange", stopIfNeeded);
    reduced.addEventListener("change", stopIfNeeded);
    return () => {
      document.removeEventListener("visibilitychange", stopIfNeeded);
      reduced.removeEventListener("change", stopIfNeeded);
      gesture.current?.abort();
      const current = stopMotion();
      if (current) { persist(current); setPreview(null); }
    };
  }, [enabled, persist, stopMotion]);

  function settle(from: LauncherPosition, to: LauncherPosition, durationMs: number) {
    const started = performance.now();
    const current: Settlement = { frame:0, last:from };
    motion.current = current;
    setPreview(from);
    setSettling(true);
    const advance = (now: number) => {
      if (motion.current !== current) return;
      const t = Math.max(0,Math.min(1,(now-started)/durationMs));
      const amount = mlinReleaseProgress(t);
      const next = {
        x:from.x+(to.x-from.x)*amount,
        y:from.y+(to.y-from.y)*amount,
      };
      current.last = next;
      if (t === 1) {
        motion.current = null;
        persist(to);
        setPreview(null);
        setSettling(false);
        return;
      }
      setPreview(next);
      current.frame = window.requestAnimationFrame(advance);
    };
    current.frame = window.requestAnimationFrame(advance);
  }

  function onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!enabled || !event.isPrimary || event.button !== 0 || event.ctrlKey) return;
    const plane = area.current;
    if (!plane) return;
    const button = event.currentTarget;
    const rect = button.getBoundingClientRect();
    const stopped = stopMotion();
    gesture.current?.abort();
    if (stopped) {
      // Grab the displayed position, not the pre-glide start or an unpainted frame.
      const bounds = plane.getBoundingClientRect();
      const held = {x:fraction(rect.left-bounds.left,bounds.width-rect.width),
        y:fraction(rect.top-bounds.top,bounds.height-rect.height)};
      persist(held);
      setPreview(held);
    }
    const { pointerId, clientX: startX, clientY: startY } = event;
    const offsetX = startX - rect.left;
    const offsetY = startY - rect.top;
    const samples: PointerSample[] = [sample(event)];
    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    let moved = false, keepPreview = false;
    let last: LauncherPosition | null = null;

    const finishStill = () => {
      if (last) persist(last);
      controller.abort();
    };

    suppressClick.current = false;
    gesture.current = controller;
    // Track the window even if the pointer crosses outside the companion before a frame paints.
    const track = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (e.type === "pointercancel") { controller.abort(); return; }
      if (e.type === "pointermove") {
        if (!(e.buttons & 1)) { finishStill(); return; }
        const recent = e.getCoalescedEvents?.() ?? [];
        for (const point of recent.length ? recent.slice(-maxSamples) : [e]) samples.push(sample(point));
        if (samples.length > maxSamples) samples.splice(0,samples.length-maxSamples);
      }
      if (!moved && Math.hypot(e.clientX-startX,e.clientY-startY) >= dragThreshold) {
        moved = true;
        suppressClick.current = true;
        setDragging(true);
      }
      if (!moved) { if (e.type === "pointerup") controller.abort(); return; }

      const {width,height} = button.getBoundingClientRect();
      const bounds = plane.getBoundingClientRect();
      const spanX = Math.max(0,bounds.width-width), spanY = Math.max(0,bounds.height-height);
      last = {x:fraction(e.clientX-offsetX-bounds.left,spanX),y:fraction(e.clientY-offsetY-bounds.top,spanY)};
      if (e.type !== "pointerup") { setPreview(last); return; }

      const glide = !document.hidden && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? planMlinRelease(samples,sample(e)) : null;
      if (glide) {
        const target = {x:fraction(last.x*spanX+glide.dx,spanX),y:fraction(last.y*spanY+glide.dy,spanY)};
        if (Math.hypot((target.x-last.x)*spanX,(target.y-last.y)*spanY) >= 1) {
          keepPreview = true;
          controller.abort();
          settle(last,target,glide.durationMs);
          return;
        }
      }
      finishStill();
    };
    controller.signal.addEventListener("abort", () => {
      if (gesture.current === controller) gesture.current = null;
      if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
      setDragging(false);
      if (!keepPreview) setPreview(null);
    }, { once: true });
    window.addEventListener("pointermove", track, options);
    window.addEventListener("pointerup", track, options);
    window.addEventListener("pointercancel", track, options);
    window.addEventListener("blur", finishStill, { signal: controller.signal });
    try { button.setPointerCapture(pointerId); }
    catch { /* The window listeners still own this gesture. */ }
  }

  const position = preview ?? saved;
  const style: CSSProperties | undefined = position
    ? {
        right: "auto",
        bottom: "auto",
        left: `${position.x * 100}%`,
        top: `${position.y * 100}%`,
        transform: `translate(${-position.x * 100}%, ${-position.y * 100}%)`,
      }
    : undefined;

  return {
    area,
    dragging,
    settling,
    style,
    handlers: {
      onPointerDown,
      onClickCapture: (event: MouseEvent<HTMLButtonElement>) => {
        if (suppressClick.current && event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
        suppressClick.current = false;
      },
    },
  };
}
