import { describe, expect, it } from "vitest";
import { scanCssText, scanTsText } from "../../../../scripts/check-motion.mjs";

describe("check-motion CSS 规范守卫", () => {
  it("允许标准 M3 Spatial / Effects 变量写法与 0ms / none", () => {
    const css = `
      .card {
        background: linear-gradient(90deg, red, blue);
        transition:
          background-color var(--md-spring-effects-fast-dur) var(--md-spring-effects-fast),
          transform var(--md-spring-spatial-fast-dur) var(--md-spring-spatial-fast);
      }
      @media (prefers-reduced-motion: reduce) {
        .card { transition: none; animation-duration: 0ms; }
      }
    `;
    expect(scanCssText("demo.css", css)).toEqual([]);
  });

  it("拦截 transition: all 与废弃变量，且不受 motion-allow 豁免", () => {
    const css = `
      /* motion-allow: attempt bypass */
      .bad {
        transition: all var(--anim-fast) var(--ease-smooth);
      }
    `;
    const rules = scanCssText("bad.css", css).map((v) => v.rule);
    expect(rules).toContain("no-transition-all");
    expect(rules).toContain("deprecated-motion-var");
  });

  it("拦截多行 transition 中的硬编码时长与原生曲线", () => {
    const css = `
      .panel {
        transition:
          color var(--md-spring-effects-fast-dur) var(--md-spring-effects-fast),
          transform 200ms cubic-bezier(0.2, 0, 0, 1);
      }
    `;
    const violations = scanCssText("panel.css", css);
    expect(violations.map((v) => v.rule)).toEqual(["no-hardcoded-duration", "no-raw-easing"]);
    expect(violations[0]?.line).toBe(5);
  });

  it("拦截业务 CSS 中手写的 linear(...) 曲线", () => {
    const css = `.pill { transition: transform var(--md-spring-spatial-fast-dur) linear(0, 1.05, 1); }`;
    const rules = scanCssText("pill.css", css).map((v) => v.rule);
    expect(rules).toContain("no-raw-easing");
  });

  it("放行带 motion-allow 注释的连续循环动画", () => {
    const css = `
      /* motion-allow: continuous loop */
      .spinner { animation: spin 0.8s linear infinite; }
    `;
    expect(scanCssText("spinner.css", css)).toEqual([]);
  });
});

describe("check-motion TS/TSX 规范守卫", () => {
  it("允许标准 M3 Tailwind 语义类与带空间弹簧的 transition-transform", () => {
    const tsx = `
      export function Demo() {
        return (
          <button className="motion-surface transition-colors">
            <svg className="transition-transform duration-spatial-fast ease-spatial-fast" />
            <div className="motion-drawer-in duration-0" />
          </button>
        );
      }
    `;
    expect(scanTsText("Demo.tsx", tsx)).toEqual([]);
  });

  it("拦截 transition-all、字面量 duration-*、原生 ease-* 与 animate-[...]", () => {
    const tsx = `
      export function Bad() {
        return <div className="transition-all duration-200 ease-out animate-[fadeIn_150ms_ease-out]" />;
      }
    `;
    const rules = scanTsText("Bad.tsx", tsx).map((v) => v.rule);
    expect(rules).toEqual([
      "no-transition-all",
      "no-tailwind-raw-duration",
      "no-tailwind-raw-easing",
      "no-tailwind-raw-animate",
    ]);
  });

  it("拦截未配空间弹簧的裸 transition-transform", () => {
    const tsx = `<svg className="transition-transform rotate-90" />`;
    const rules = scanTsText("Chevron.tsx", tsx).map((v) => v.rule);
    expect(rules).toContain("spatial-transform-needs-spring");
  });

  it("拦截内联样式硬编码时长/曲线以及 WAAPI 原生 easing", () => {
    const tsx = `
      const s = { transitionDuration: "180ms", transitionTimingFunction: "ease-out" };
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
    `;
    const rules = scanTsText("Inline.tsx", tsx).map((v) => v.rule);
    expect(rules).toContain("no-inline-raw-motion");
    expect(rules).toContain("no-raw-waapi-easing");
  });

  it("放行带 motion-allow 注释的连续循环动画，但仍拦截注释外的违规", () => {
    const tsx = `
      // motion-allow: continuous loop
      const ok = <span className="animate-[shimmerSweep_1.4s_linear_infinite]" />;
      const bad = <span className="duration-150" />;
    `;
    const violations = scanTsText("Loop.tsx", tsx);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe("no-tailwind-raw-duration");
  });
});
