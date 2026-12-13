#!/usr/bin/env node
/**
 * Material Design 3 Motion Physics Token 生成器：
 * 以 `app/renderer/src/motion/specs.json` 为唯一真相源，解析求解阻尼谐振子弹簧响应并生成
 * `app/renderer/src/motion/tokens.css`，避免 CSS 与 TS 两端手抄曲线造成参数漂移。
 *
 * 用法：
 *   node scripts/gen-motion-tokens.mjs           生成（内容未变则不覆写）
 *   node scripts/gen-motion-tokens.mjs --check   校验是否与 specs.json 同步（漂移则 exit 1）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SPECS_PATH = path.join(ROOT, "app", "renderer", "src", "motion", "specs.json");
const OUT_PATH = path.join(ROOT, "app", "renderer", "src", "motion", "tokens.css");

function solveSpring(damping, stiffness, tSec) {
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

function springToCssLinear(spec) {
  const values = [];
  for (let i = 0; i <= spec.samples; i++) {
    if (i === 0) values.push("0");
    else if (i === spec.samples) values.push("1");
    else {
      const tSec = (i / spec.samples) * (spec.durationMs / 1000);
      values.push(String(Number(solveSpring(spec.damping, spec.stiffness, tSec).toFixed(4))));
    }
  }
  return `linear(${values.join(", ")})`;
}

export function buildMotionTokensCss(specs) {
  const s = specs.springs;
  const g = specs.geometry;
  const sl = specs.stateLayers;
  const ex = specs.exit;

  const spatialFast = springToCssLinear(s.spatialFast);
  const spatialTrack = springToCssLinear(s.spatialTrack);
  const spatialDefault = springToCssLinear(s.spatialDefault);
  const spatialSlow = springToCssLinear(s.spatialSlow);

  return `/* GENERATED FILE — 请勿手改！修改参数请编辑 app/renderer/src/motion/specs.json 后运行 node scripts/gen-motion-tokens.mjs */
/* Material Design 3 Expressive Motion Physics (${specs.source})
   - Spatial springs（位移 / 尺寸 / 缩放 / 圆角）：欠阻尼物理弹簧，允许自然过冲并可随时打断重定位
   - Effects springs（颜色 / 透明度 / 阴影）：临界阻尼（damping = 1.0），严格零过冲 */

:root {
  /* Spatial Springs */
  /* ${s.spatialFast.description} (damping ${s.spatialFast.damping}, stiffness ${s.spatialFast.stiffness}) */
  --md-spring-spatial-fast: ${spatialFast};
  --md-spring-spatial-fast-dur: ${s.spatialFast.durationMs}ms;

  /* ${s.spatialTrack.description} (damping ${s.spatialTrack.damping}, stiffness ${s.spatialTrack.stiffness}) */
  --md-spring-spatial-track: ${spatialTrack};
  --md-spring-spatial-track-dur: ${s.spatialTrack.durationMs}ms;

  /* ${s.spatialDefault.description} (damping ${s.spatialDefault.damping}, stiffness ${s.spatialDefault.stiffness}) */
  --md-spring-spatial-default: ${spatialDefault};
  --md-spring-spatial-default-dur: ${s.spatialDefault.durationMs}ms;

  /* ${s.spatialSlow.description} (damping ${s.spatialSlow.damping}, stiffness ${s.spatialSlow.stiffness}) */
  --md-spring-spatial-slow: ${spatialSlow};
  --md-spring-spatial-slow-dur: ${s.spatialSlow.durationMs}ms;

  /* Effects Springs（临界阻尼，无弹跳） */
  /* ${s.effectsFast.description} */
  --md-spring-effects-fast: ${s.effectsFast.bezier};
  --md-spring-effects-fast-dur: ${s.effectsFast.durationMs}ms;

  /* ${s.effectsDefault.description} */
  --md-spring-effects-default: ${s.effectsDefault.bezier};
  --md-spring-effects-default-dur: ${s.effectsDefault.durationMs}ms;

  /* ${s.effectsSlow.description} */
  --md-spring-effects-slow: ${s.effectsSlow.bezier};
  --md-spring-effects-slow-dur: ${s.effectsSlow.durationMs}ms;

  /* 退场曲线与空间常量 */
  --md-motion-ease-exit: ${ex.bezier};
  --md-motion-duration-exit: ${ex.durationMs}ms;
  --md-motion-press-scale: ${g.pressScale};
  --md-motion-axis-distance: ${g.axisDistancePx}px;

  /* 语义别名（映射到 M3 Physics Token，确保 Web Animations 与存量样式同源） */
  --md-motion-ease-enter: var(--md-spring-effects-default);
  --md-motion-ease-standard: var(--md-spring-effects-fast);
  --md-motion-duration-state: var(--md-spring-effects-fast-dur);
  --md-motion-duration-enter: var(--md-spring-effects-default-dur);
  --md-motion-duration-transform: var(--md-spring-spatial-default-dur);

  /* M3 State Layer 透明度与前景锚点 */
  --md-color-on-surface: var(--color-text-primary);
  --md-color-on-primary: var(--color-text-inverse);
  --md-state-hover-opacity: ${sl.hoverOpacity};
  --md-state-focus-opacity: ${sl.focusOpacity};
  --md-state-pressed-opacity: ${sl.pressedOpacity};
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --md-motion-press-scale: 1;
    --md-spring-spatial-fast-dur: 0ms;
    --md-spring-spatial-track-dur: 0ms;
    --md-spring-spatial-default-dur: 0ms;
    --md-spring-spatial-slow-dur: 0ms;
    --md-spring-effects-fast-dur: 0ms;
    --md-spring-effects-default-dur: 0ms;
    --md-spring-effects-slow-dur: 0ms;
    --md-motion-duration-exit: 0ms;
    --animate-spin: none;
    --animate-pulse: none;
    --animate-bounce: none;
  }
}
`;
}

function main() {
  const check = process.argv.includes("--check");
  if (!fs.existsSync(SPECS_PATH)) {
    console.error(`[gen-motion] ✗ 找不到参数源：${path.relative(ROOT, SPECS_PATH)}`);
    process.exit(1);
  }
  const specs = JSON.parse(fs.readFileSync(SPECS_PATH, "utf8"));
  const expected = buildMotionTokensCss(specs);
  const current = fs.existsSync(OUT_PATH) ? fs.readFileSync(OUT_PATH, "utf8").replace(/\r\n/g, "\n") : null;

  if (check) {
    if (current !== expected) {
      console.error(`[gen-motion] ✗ ${path.relative(ROOT, OUT_PATH)} 与 specs.json 不同步`);
      console.error("    处置：运行 node scripts/gen-motion-tokens.mjs 重新生成");
      process.exit(1);
    }
    console.log("[gen-motion] ✓ Motion Physics tokens 与 specs.json 一致");
    return;
  }

  if (current === expected) {
    console.log("[gen-motion] 已是最新，无需写入");
    return;
  }
  fs.writeFileSync(OUT_PATH, expected, "utf8");
  console.log(`[gen-motion] 已生成 ${path.relative(ROOT, OUT_PATH)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
