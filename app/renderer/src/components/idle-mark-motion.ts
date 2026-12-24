import { motionAllowed } from "../lib/material-motion";

const idleEffects = [
  { name: "breathe", duration: 3000, weight: 4 },
  { name: "greet", duration: 900, weight: 3 },
  { name: "lift", duration: 1200, weight: 3 },
  { name: "pulse", duration: 1500, weight: 2 },
  { name: "sheen", duration: 1200, weight: 1 },
] as const;
type IdleEffect = typeof idleEffects[number];
export type IdleMarkEffect = IdleEffect["name"];

/** Weighted selection, excluding the last spontaneous action. */
export function pickIdleMarkEffect(last?: IdleMarkEffect, random = Math.random): IdleEffect {
  const choices = idleEffects.filter(effect => effect.name !== last);
  let ticket = random() * choices.reduce((sum, effect) => sum + effect.weight, 0);
  return choices.find(effect => (ticket -= effect.weight) < 0) ?? choices[choices.length - 1]!;
}

/**
 * Only the visible, idle conversation identity owns this controller. CSS plays
 * finite choreography; the controller has at most one timeout, no frame loop,
 * no React updates and no persistent animation during the 4–9s rest.
 */
export function attachIdleMark(svg: SVGSVGElement): () => void {
  const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let intersecting = typeof IntersectionObserver === "undefined";
  let enabled = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: IdleMarkEffect | undefined;
  let last: IdleMarkEffect | undefined;
  let lastInteraction = -Infinity;

  const allowed = () => !disposed && svg.isConnected && intersecting && !document.hidden
    && svg.dataset.state === "idle" && motionAllowed(svg as unknown as HTMLElement);
  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const clearPose = () => {
    clearTimer();
    current = undefined;
    delete svg.dataset.idleMotion;
    svg.style.removeProperty("--mom-idle-duration");
  };
  const schedule = () => {
    clearTimer();
    if (!allowed()) return;
    timer = setTimeout(() => {
      timer = undefined;
      play(pickIdleMarkEffect(last));
    }, 4000 + Math.random() * 5000);
  };
  const play = (effect: IdleEffect) => {
    if (!allowed() || current) return;
    clearTimer();
    current = last = effect.name;
    svg.style.setProperty("--mom-idle-duration", effect.duration + "ms");
    svg.dataset.idleMotion = effect.name;
    timer = setTimeout(() => {
      clearPose();
      schedule();
    }, effect.duration + 35);
  };
  const refresh = () => {
    const next = allowed();
    if (next === enabled) return;
    enabled = next;
    if (enabled) schedule();
    else clearPose();
  };
  const respond = () => {
    const now = performance.now();
    if (current || !allowed() || now - lastInteraction < 2300) return;
    lastInteraction = now;
    play(idleEffects[1]);
  };

  const observer = typeof IntersectionObserver !== "undefined"
    ? new IntersectionObserver(entries => {
      if (disposed) return;
      intersecting = entries.some(entry => entry.target === svg && entry.isIntersecting);
      refresh();
    }) : undefined;
  observer?.observe(svg);
  // The performance tier is a live setting, not just a mount-time choice.
  const tierObserver = new MutationObserver(refresh);
  tierObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-perf-tier"] });
  document.addEventListener("visibilitychange", refresh);
  media?.addEventListener?.("change", refresh);
  svg.addEventListener("pointerenter", respond);
  svg.addEventListener("pointerdown", respond);
  refresh();

  return () => {
    disposed = true;
    clearPose();
    observer?.disconnect();
    tierObserver.disconnect();
    document.removeEventListener("visibilitychange", refresh);
    media?.removeEventListener?.("change", refresh);
    svg.removeEventListener("pointerenter", respond);
    svg.removeEventListener("pointerdown", respond);
  };
}
