import { afterEach, expect, it, vi } from "vitest";
import { animateSharedAxis, motionTiming } from "./material-motion";
import { M3_SPRINGS, solveSpring, springToCssLinear } from "../motion/tokens";

afterEach(() => vi.unstubAllGlobals());

it("反向切换按两层各自的呈现值接续，过期清理不能结束新一轮", async () => {
  const dataset = { perfTier: "full" };
  vi.stubGlobal("document", { documentElement: { dataset } });
  vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
  const animate = vi.fn((_keys: Keyframe[]) => ({
    cancel: vi.fn(), finished: new Promise<void>(() => {}),
  }));
  const pane = () => ({ animate, dataset: {} }) as unknown as HTMLElement;
  const viewport = pane(), a = pane(), b = pane();
  vi.stubGlobal("getComputedStyle", (element: HTMLElement) => ({
    translate: element === a ? "-8px" : "22px", opacity: element === a ? "0.6" : "0.4",
    getPropertyValue: () => "",
  }));
  const first = vi.fn(), second = vi.fn();
  const stop = animateSharedAxis({ viewport, incoming: b, outgoing: a, direction: 1, onSettled: first });
  animate.mockClear();
  animateSharedAxis({ viewport, incoming: a, outgoing: b, direction: -1, onSettled: second });
  expect(animate.mock.calls.map(([frames]) => frames[0])).toEqual([
    { translate: "-8px" }, { opacity: "0.6" }, { translate: "22px" }, { opacity: "0.4" },
  ]);
  stop?.();
  await Promise.resolve();
  expect(first).toHaveBeenCalledOnce();
  expect(second).not.toHaveBeenCalled();
  expect(a.dataset.axisIncoming).toBe("");
  expect(b.dataset.axisOutgoing).toBe("");
  dataset.perfTier = "lite";
  animateSharedAxis({ viewport, incoming: b, outgoing: a, direction: 1 });
  expect(second).toHaveBeenCalledOnce();
  expect(animate).toHaveBeenCalledTimes(4);
  expect([viewport.dataset, a.dataset, b.dataset]).toEqual([{}, {}, {}]);
});

it("reads both authored and minified CSS durations in Web Animations milliseconds", () => {
  const tokens: Record<string, string> = {
    "--md-motion-duration-enter": " .26s ",
    "--md-motion-duration-exit": "180ms",
    "--md-motion-duration-transform": ".36s",
    "--md-motion-axis-distance": "30px",
    "--md-spring-spatial-fast-dur": ".42s",
    "--md-spring-spatial-default-dur": ".46s",
    "--md-spring-effects-fast-dur": "150ms",
    "--md-spring-effects-default-dur": ".2s",
  };
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (name: string) => tokens[name] ?? "" }));

  expect(motionTiming({} as HTMLElement)).toMatchObject({
    enter: { duration: 260 },
    exit: { duration: 180 },
    transformDuration: 360,
    distance: 30,
    spring: { duration: 420 },
    spatialFast: { duration: 420 },
    spatialDefault: { duration: 460 },
    effectsFast: { duration: 150 },
    effectsDefault: { duration: 200 },
  });
});

it("falls back to canonical M3 Motion Physics specs when CSS custom properties are absent", () => {
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));

  const timing = motionTiming({} as HTMLElement);
  expect(timing.spatialFast).toEqual({
    duration: M3_SPRINGS.spatialFast.durationMs,
    easing: M3_SPRINGS.spatialFast.easing,
  });
  expect(timing.effectsFast).toEqual({
    duration: M3_SPRINGS.effectsFast.durationMs,
    easing: M3_SPRINGS.effectsFast.easing,
  });
});

it("solves underdamped M3 spatial springs with overshoot and critically damped effects without overshoot", () => {
  // Expressive Fast Spatial (ζ=0.6, k=800) 在首个波峰处存在明显正过冲 (~1.095)
  const fastPeak = solveSpring(0.6, 800, Math.PI / (Math.sqrt(800) * Math.sqrt(1 - 0.36)));
  expect(fastPeak).toBeGreaterThan(1.08);
  expect(fastPeak).toBeLessThan(1.11);

  // Effects (ζ=1.0) 在任意时刻严格无过冲
  for (const t of [0.02, 0.05, 0.1, 0.2]) {
    expect(solveSpring(1.0, 3800, t)).toBeLessThanOrEqual(1);
  }

  const curve = springToCssLinear(M3_SPRINGS.spatialFast);
  expect(curve.startsWith("linear(0, ")).toBe(true);
  expect(curve.endsWith(", 1)")).toBe(true);
});
