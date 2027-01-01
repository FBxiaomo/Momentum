import { M3_MOTION_GEOMETRY, M3_SPRINGS } from "../motion/tokens";

export function motionAllowed(element: HTMLElement): boolean {
  if (typeof element.animate !== "function") return false;
  if (document.documentElement.dataset.perfTier === "lite") return false;
  return !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

export function motionTiming(element: HTMLElement) {
  const style = getComputedStyle(element);
  const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  // Production CSS can serialize millisecond tokens as seconds.
  const milliseconds = (name: string, fallbackMs: number) => {
    const value = style.getPropertyValue(name).trim();
    if (!value) return fallbackMs;
    const parsed = parseFloat(value);
    if (!Number.isFinite(parsed)) return fallbackMs;
    return parsed * (value.endsWith("ms") ? 1 : 1000);
  };
  const numberPx = (name: string, fallbackPx: number) => {
    const parsed = parseFloat(style.getPropertyValue(name).trim());
    return Number.isFinite(parsed) ? parsed : fallbackPx;
  };

  const spatialFast = {
    duration: milliseconds("--md-spring-spatial-fast-dur", M3_SPRINGS.spatialFast.durationMs),
    easing: token("--md-spring-spatial-fast", M3_SPRINGS.spatialFast.easing),
  };
  const spatialTrack = {
    duration: milliseconds("--md-spring-spatial-track-dur", M3_SPRINGS.spatialTrack.durationMs),
    easing: token("--md-spring-spatial-track", M3_SPRINGS.spatialTrack.easing),
  };
  const spatialDefault = {
    duration: milliseconds("--md-spring-spatial-default-dur", M3_SPRINGS.spatialDefault.durationMs),
    easing: token("--md-spring-spatial-default", M3_SPRINGS.spatialDefault.easing),
  };
  const spatialSlow = {
    duration: milliseconds("--md-spring-spatial-slow-dur", M3_SPRINGS.spatialSlow.durationMs),
    easing: token("--md-spring-spatial-slow", M3_SPRINGS.spatialSlow.easing),
  };
  const effectsFast = {
    duration: milliseconds("--md-spring-effects-fast-dur", M3_SPRINGS.effectsFast.durationMs),
    easing: token("--md-spring-effects-fast", M3_SPRINGS.effectsFast.easing),
  };
  const effectsDefault = {
    duration: milliseconds("--md-spring-effects-default-dur", M3_SPRINGS.effectsDefault.durationMs),
    easing: token("--md-spring-effects-default", M3_SPRINGS.effectsDefault.easing),
  };
  const effectsSlow = {
    duration: milliseconds("--md-spring-effects-slow-dur", M3_SPRINGS.effectsSlow.durationMs),
    easing: token("--md-spring-effects-slow", M3_SPRINGS.effectsSlow.easing),
  };
  const exit = {
    duration: milliseconds("--md-motion-duration-exit", M3_SPRINGS.exit.durationMs),
    easing: token("--md-motion-ease-exit", M3_SPRINGS.exit.easing),
  };

  // 向后兼容字段：enter → effectsDefault，spring → spatialFast，transformDuration → spatialDefault.duration
  const enter = {
    duration: milliseconds("--md-motion-duration-enter", effectsDefault.duration),
    easing: token("--md-motion-ease-enter", effectsDefault.easing),
  };
  return {
    spatialFast,
    spatialTrack,
    spatialDefault,
    spatialSlow,
    effectsFast,
    effectsDefault,
    effectsSlow,
    enter,
    exit,
    transformDuration: milliseconds("--md-motion-duration-transform", spatialDefault.duration),
    distance: numberPx("--md-motion-axis-distance", M3_MOTION_GEOMETRY.axisDistancePx),
    spring: spatialFast,
  };
}

// 反向时先读上一次动画的呈现值，再清理旧动画。只跟踪同一视口中的两层。
const activeAxes = new WeakMap<HTMLElement, {
  incoming: HTMLElement;
  outgoing?: HTMLElement;
  settle: () => void;
}>();

export function animateSharedAxis({
  viewport, outgoing, incoming, direction, axis = "x", crossfade = true, onSettled,
}: {
  viewport: HTMLElement;
  outgoing?: HTMLElement;
  incoming: HTMLElement;
  direction: 1 | -1;
  axis?: "x" | "y";
  /** 面板本身不透明时关掉交叉淡入：只做方向位移，避免双层内容半透明重叠产生重影 */
  crossfade?: boolean;
  onSettled?: () => void;
}): (() => void) | undefined {
  const previous = activeAxes.get(viewport);
  if (!motionAllowed(incoming)) {
    previous?.settle();
    onSettled?.();
    return;
  }
  const motion = motionTiming(incoming);
  const travel = direction * motion.distance * (crossfade ? 1 : 0.4);
  const translate = (distance: number) => axis === "x" ? `${distance}px 0px` : `0px ${distance}px`;
  const sample = (pane: HTMLElement | undefined) => {
    if (!pane || !previous || (pane !== previous.incoming && pane !== previous.outgoing)) return;
    const style = getComputedStyle(pane);
    return { translate: style.translate, opacity: style.opacity };
  };
  const from = sample(incoming);
  const leaving = sample(outgoing);
  previous?.settle();
  viewport.dataset.axisMoving = "";
  if (outgoing) outgoing.dataset.axisOutgoing = "";
  incoming.dataset.axisIncoming = "";

  // M3 Motion Physics：位移走 Default Spatial 弹簧；需要交叉时透明度走 Default Effects / Exit（严格零过冲）
  const animations = [
    incoming.animate([{ translate: from?.translate ?? translate(previous ? travel / 2 : travel) }, { translate: translate(0) }], { ...motion.spatialDefault, fill: "both" }),
  ];
  if (crossfade) {
    animations.push(
      incoming.animate([{ opacity: from?.opacity ?? 0 }, { opacity: 1 }], { ...motion.effectsDefault, fill: "both" }),
    );
  }
  if (outgoing) {
    animations.push(
      outgoing.animate([{ translate: leaving?.translate ?? translate(0) }, { translate: translate(-travel) }], { ...motion.spatialDefault, fill: "both" }),
    );
    if (crossfade) {
      animations.push(
        outgoing.animate([{ opacity: leaving?.opacity ?? 1 }, { opacity: 0 }], { ...motion.effectsFast, fill: "both" }),
      );
    }
  }

  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    activeAxes.delete(viewport);
    delete viewport.dataset.axisMoving;
    if (outgoing) delete outgoing.dataset.axisOutgoing;
    delete incoming.dataset.axisIncoming;
    animations.forEach(animation => animation.cancel());
    onSettled?.();
  };
  activeAxes.set(viewport, { incoming, outgoing, settle });
  void Promise.allSettled(animations.map(animation => animation.finished)).then(settle);
  return settle;
}
