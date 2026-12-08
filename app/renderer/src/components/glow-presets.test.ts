import { describe, it, expect } from "vitest";
import { activeGlowEffects, readGlowEffect } from "../../../shared/glow-effect";
import { drawGlow, type GlowCtx } from "./glow-draw";

const additions = ["dual-orbit", "aurora", "pulse-wave", "corners"] as const;
const size = { cssW: 504, cssH: 104, radius: 12, dpr: 1 };
function trace() {
  const ops: unknown[][] = [];
  const gradient = { addColorStop: (...args: unknown[]) => ops.push(["stop", ...args]) };
  const ctx = new Proxy({}, {
    get: (_, name: string) => (...args: unknown[]) => {
      ops.push([name, ...args]);
      return name === "createLinearGradient" ? gradient : undefined;
    },
    set: (_, name, value) => { ops.push([name, value]); return true; },
  }) as GlowCtx;
  return { ctx, ops };
}
describe("composer glow presets", () => {
  it("round-trips all choices, defaults invalid settings to Orbit", () => {
    for (const id of [...activeGlowEffects, "off"]) expect(readGlowEffect(id)).toBe(id);
    for (const id of [undefined, "typo", false]) expect(readGlowEffect(id)).toBe("orbit");
  });
  it.each(additions)("%s paints on the existing canvas and changes with time", (preset) => {
    const a = trace(), b = trace();
    drawGlow(a.ctx, preset, 450, size, ["#abcdef"]);
    drawGlow(b.ctx, preset, 1250, size, ["#abcdef"]);
    expect(a.ops.some(([k]) => k === "stroke")).toBe(true);
    expect(a.ops).not.toEqual(b.ops);
    expect(a.ops.at(-1)).toEqual(["restore"]);
  });
  it.each(additions)("%s skips drawing when the composer collapses", (preset) => {
    const a = trace();
    drawGlow(a.ctx, preset, 0, { ...size, cssW: 1 }, ["#112233"]);
    expect(a.ops).toEqual([["clearRect", 0, 0, 1, size.cssH]]);
  });
});

