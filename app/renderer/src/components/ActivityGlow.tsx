import { useSyncExternalStore, type CSSProperties } from "react";
import { useGlowCanvas } from "./useGlowCanvas";
import type { GlowPreset } from "./glow-draw";

const query = "(prefers-reduced-motion: reduce)";
function subscribe(notify: () => void) {
  const pref = window.matchMedia(query);
  pref.addEventListener("change", notify);
  document.addEventListener("visibilitychange", notify);
  return () => {
    pref.removeEventListener("change", notify);
    document.removeEventListener("visibilitychange", notify);
  };
}
function mayAnimate() { return !document.hidden && !window.matchMedia(query).matches; }
type Props = { preset: GlowPreset; colors: string[] };
function AnimatedGlow({ preset, colors }: Props) {
  const { canvasRef, outset } = useGlowCanvas(preset, colors);
  return <canvas aria-hidden="true" ref={canvasRef} className="glow-canvas" style={{ "--glow-outset": `${outset}px` } as CSSProperties} />;
}
export function ActivityGlow(props: Props) {
  const animate = useSyncExternalStore(subscribe, mayAnimate, () => false);
  if (animate) return <AnimatedGlow {...props} />;
  return <span aria-hidden="true" style={{ position: "absolute", inset: 0, borderRadius: "inherit", pointerEvents: "none", border: `1px solid ${props.colors[0] || "currentColor"}`, opacity: 0.65 }} />;
}
