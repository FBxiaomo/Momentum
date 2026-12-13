import specs from "./specs.json";

export interface SpatialSpringSpec {
  readonly category: "spatial";
  readonly damping: number;
  readonly stiffness: number;
  readonly durationMs: number;
  readonly samples: number;
  readonly description: string;
}

export interface EffectsSpringSpec {
  readonly category: "effects";
  readonly damping: number;
  readonly stiffness: number;
  readonly durationMs: number;
  readonly bezier: string;
  readonly description: string;
}

export interface ExitMotionSpec {
  readonly durationMs: number;
  readonly bezier: string;
  readonly description: string;
}

/** 单位质量阻尼谐振子解析解：计算弹簧在时刻 tSec（秒）处的归一化位移 x(t) ∈ [0, ~1.1]。 */
export function solveSpring(damping: number, stiffness: number, tSec: number): number {
  if (tSec <= 0) return 0;
  const w0 = Math.sqrt(stiffness);
  if (damping < 1) {
    const wd = w0 * Math.sqrt(1 - damping * damping);
    const decay = Math.exp(-damping * w0 * tSec);
    return 1 - decay * (Math.cos(wd * tSec) + (damping / Math.sqrt(1 - damping * damping)) * Math.sin(wd * tSec));
  }
  if (damping === 1) {
    const decay = Math.exp(-w0 * tSec);
    return 1 - decay * (1 + w0 * tSec);
  }
  const s = Math.sqrt(damping * damping - 1);
  const r1 = -w0 * (damping - s);
  const r2 = -w0 * (damping + s);
  const c1 = r2 / (r2 - r1);
  const c2 = -r1 / (r2 - r1);
  return 1 - (c1 * Math.exp(r1 * tSec) + c2 * Math.exp(r2 * tSec));
}

/** 将弹簧物理参数采样为 Chromium 原生支持的 CSS linear(...) 缓动字符串。 */
export function springToCssLinear(spec: Pick<SpatialSpringSpec, "damping" | "stiffness" | "durationMs" | "samples">): string {
  const values: string[] = [];
  for (let i = 0; i <= spec.samples; i++) {
    if (i === 0) {
      values.push("0");
    } else if (i === spec.samples) {
      values.push("1");
    } else {
      const tSec = (i / spec.samples) * (spec.durationMs / 1000);
      const v = Number(solveSpring(spec.damping, spec.stiffness, tSec).toFixed(4));
      values.push(String(v));
    }
  }
  return `linear(${values.join(", ")})`;
}

export const M3_MOTION_SPECS = specs;

export const M3_SPRINGS = {
  spatialFast: {
    ...specs.springs.spatialFast,
    easing: springToCssLinear(specs.springs.spatialFast),
  },
  spatialTrack: {
    ...specs.springs.spatialTrack,
    easing: springToCssLinear(specs.springs.spatialTrack),
  },
  spatialDefault: {
    ...specs.springs.spatialDefault,
    easing: springToCssLinear(specs.springs.spatialDefault),
  },
  spatialSlow: {
    ...specs.springs.spatialSlow,
    easing: springToCssLinear(specs.springs.spatialSlow),
  },
  effectsFast: {
    ...specs.springs.effectsFast,
    easing: specs.springs.effectsFast.bezier,
  },
  effectsDefault: {
    ...specs.springs.effectsDefault,
    easing: specs.springs.effectsDefault.bezier,
  },
  effectsSlow: {
    ...specs.springs.effectsSlow,
    easing: specs.springs.effectsSlow.bezier,
  },
  exit: {
    ...specs.exit,
    easing: specs.exit.bezier,
  },
} as const;

export const M3_MOTION_GEOMETRY = specs.geometry;
