/** 正式上下文指示器：四层堆叠切片与容量反馈。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ContextUsageIndicator, contextSheetStyles } from "./ContextUsageIndicator";

function render(props: Partial<Parameters<typeof ContextUsageIndicator>[0]> = {}): string {
  return renderToStaticMarkup(createElement(ContextUsageIndicator, {
    compacting: false,
    ctxPct: 46,
    label: "上下文窗口 200K · 已用 46%",
    onClick: () => {},
    ...props,
  }));
}

describe("ContextUsageIndicator", () => {
  it("默认四层切片，不再渲染圆环", () => {
    const html = render({ ctxPct: 50 });
    expect(html).toContain("ctx-stack-btn");
    expect(html).not.toContain("ctx-ring");
  });

  it("默认渲染四片菱形并透传无障碍属性与点击", () => {
    const onClick = vi.fn();
    const html = render({ onClick });
    expect(html).toContain('class="ctx-stack-btn"');
    expect(html).toContain('aria-label="上下文窗口 200K · 已用 46%"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html.match(/class="ctx-stack-sheet"/g)).toHaveLength(4);
    expect(html).not.toContain("ctx-ring");
  });

  it("每片代表 25%：46% 时底层满、第二层 84% 加深，第三四片保持浅色线框", () => {
    const sheets = contextSheetStyles(46, false);
    // i=0 是最底层，其正上方是 i=1
    expect(sheets.at(0)!.fill).toBe("color-mix(in srgb, var(--ctx-sheet-tone) 100%, transparent)");
    expect(sheets.at(1)!.fill).toBe(`color-mix(in srgb, var(--ctx-sheet-tone) ${9 + 91 * (46 / 25 - 1)}%, transparent)`);
    expect(sheets.at(2)!.fill).toContain("9%");
    expect(sheets.at(3)!.fill).toContain("9%");
    // 间距保持默认 3.2
    expect(sheets.map(s => s.transform)).toEqual([
      "translateY(11.2px)",
      "translateY(8px)",
      "translateY(4.8px)",
      "translateY(1.6px)",
    ]);
  });

  it("无用量数据时四片呈间隔淡显，压缩时四片收拢为统一填充", () => {
    const unknown = contextSheetStyles(null, false);
    expect(unknown.map(s => s.opacity)).toEqual([0.4, 0.85, 0.4, 0.85]);
    expect(unknown.every(s => s.stroke === "var(--color-text-muted)")).toBe(true);

    const compact = contextSheetStyles(30, true);
    expect(compact.at(0)!.transform).toBe("translateY(8.725px)");
    expect(compact.at(3)!.transform).toBe("translateY(4.075px)");
    expect(compact.every(s => s.fill.includes("38%"))).toBe(true);

    const html = render({ compacting: true });
    expect(html).toContain('data-compacting="true"');
    expect(html).toContain('aria-busy="true"');
  });

  it("高占用区间切换暖色与危险色阶", () => {
    expect(render({ ctxPct: 80 })).toContain('data-tone="warn"');
    expect(render({ ctxPct: 92 })).toContain('data-tone="danger"');
    expect(render({ ctxPct: 20 })).toContain('data-tone="accent"');
  });
});
