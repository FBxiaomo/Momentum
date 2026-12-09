import { afterEach, expect, it, vi } from "vitest";
import { motionTiming } from "./material-motion";

afterEach(() => vi.unstubAllGlobals());

it("reads both authored and minified CSS durations in Web Animations milliseconds", () => {
  const tokens: Record<string, string> = {
    "--md-motion-duration-enter": " .26s ",
    "--md-motion-duration-exit": "180ms",
    "--md-motion-duration-transform": ".36s",
    "--md-motion-axis-distance": "30px",
    "--md-spring-spatial-fast-dur": ".34s",
  };
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (name: string) => tokens[name] ?? "" }));

  expect(motionTiming({} as HTMLElement)).toMatchObject({
    enter: { duration: 260 },
    exit: { duration: 180 },
    transformDuration: 360,
    distance: 30,
    spring: { duration: 340 },
  });
});
