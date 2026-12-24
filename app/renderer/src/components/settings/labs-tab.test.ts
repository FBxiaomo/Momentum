/** 实验室设置页：功能尝鲜（新版页面）与趣味彩蛋（岁时彩蛋）分组与独立开关。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SEASONAL_MOMENTS } from "@shared/seasonal-moments";

const state = {
  labsNewUi: false,
  setLabsNewUi: vi.fn(),
  labsSeasonalMoments: { ...DEFAULT_SEASONAL_MOMENTS, categories: { ...DEFAULT_SEASONAL_MOMENTS.categories } },
  updateLabsSeasonalMoments: vi.fn(),
};

vi.mock("../../stores/settings-store", () => ({
  useSettingsStore: (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state),
}));

vi.mock("../../stores/mlin-launcher-layout", () => ({
  useMlinLauncherLayout: () => ({ size: 96, hidden: false, position: null, style: "mai", docked: true }),
  useCatId: () => "mai",
}));

const { LabsTab } = await import("./LabsTab");

describe("LabsTab 分组与独立开关", () => {
  it("默认均关闭，展示两组标题并保留预览全部场景入口", () => {
    state.labsNewUi = false;
    state.labsSeasonalMoments = { ...DEFAULT_SEASONAL_MOMENTS, categories: { ...DEFAULT_SEASONAL_MOMENTS.categories } };
    const html = renderToStaticMarkup(createElement(LabsTab));
    expect(html).toContain("功能尝鲜");
    expect(html).toContain("趣味彩蛋");
    expect(html).toContain("新版页面");
    expect(html).toContain("岁时彩蛋");
    expect(html).toContain("预览全部场景");
    expect(html).toContain("实验室功能");
    expect(html).not.toContain("自动主题范围");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).not.toContain("settings-row-control");
  });

  it("两个实验开关四种组合互相独立", () => {
    state.labsNewUi = true;
    state.labsSeasonalMoments = { ...DEFAULT_SEASONAL_MOMENTS, enabled: false, categories: { ...DEFAULT_SEASONAL_MOMENTS.categories } };
    const html1 = renderToStaticMarkup(createElement(LabsTab));
    expect(html1).toContain('aria-label="新版页面"');
    expect(html1).not.toContain("自动主题范围");

    state.labsNewUi = false;
    state.labsSeasonalMoments = { ...DEFAULT_SEASONAL_MOMENTS, enabled: true, categories: { ...DEFAULT_SEASONAL_MOMENTS.categories } };
    const html2 = renderToStaticMarkup(createElement(LabsTab));
    expect(html2).toContain("自动主题范围");
    expect(html2).toContain("当前场景");
    expect(html2).toContain("减少动态效果");
    expect(html2).toContain("选择主题");
    expect(html2).toContain("settings-segments");
    expect(html2).not.toContain("settings-row-control");
    expect(html2).not.toContain("<select");
  });
});
