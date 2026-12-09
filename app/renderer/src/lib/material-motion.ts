export function motionAllowed(element: HTMLElement): boolean {
  return typeof element.animate === "function" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

export function motionTiming(element: HTMLElement) {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim();
  // Production CSS can serialize millisecond tokens as seconds.
  const milliseconds = (name: string) => {
    const value = token(name);
    return parseFloat(value) * (value.endsWith("ms") ? 1 : 1000);
  };
  return {
    enter: { duration: milliseconds("--md-motion-duration-enter"), easing: token("--md-motion-ease-enter") },
    exit: { duration: milliseconds("--md-motion-duration-exit"), easing: token("--md-motion-ease-exit") },
    transformDuration: milliseconds("--md-motion-duration-transform"),
    distance: parseFloat(token("--md-motion-axis-distance")),
    spring: { duration: milliseconds("--md-spring-spatial-fast-dur"), easing: token("--md-spring-spatial-fast") },
  };
}

export function animateSharedAxis({
  viewport, outgoing, incoming, direction, axis = "x", onSettled,
}: {
  viewport: HTMLElement;
  outgoing?: HTMLElement;
  incoming: HTMLElement;
  direction: 1 | -1;
  axis?: "x" | "y";
  onSettled?: () => void;
}): (() => void) | undefined {
  if (!motionAllowed(incoming)) {
    onSettled?.();
    return;
  }
  const motion = motionTiming(incoming);
  const travel = direction * motion.distance;
  const translate = (distance: number) => axis === "x" ? `${distance}px 0px` : `0px ${distance}px`;
  const at = (distance: number, opacity: number): Keyframe => ({ translate: translate(distance), opacity });
  viewport.dataset.axisMoving = "";
  if (outgoing) outgoing.dataset.axisOutgoing = "";
  incoming.dataset.axisIncoming = "";
  const animations = [
    incoming.animate([at(travel, 0), at(0, 1)], { ...motion.enter, fill: "both" }),
  ];
  if (outgoing) animations.push(outgoing.animate([at(0, 1), at(-travel, 0)], { ...motion.exit, fill: "both" }));

  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    delete viewport.dataset.axisMoving;
    if (outgoing) delete outgoing.dataset.axisOutgoing;
    delete incoming.dataset.axisIncoming;
    animations.forEach(animation => animation.cancel());
    onSettled?.();
  };
  void Promise.allSettled(animations.map(animation => animation.finished)).then(settle);
  return settle;
}

