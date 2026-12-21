/** 实验室设置页：新版页面开关的默认状态与开启状态。 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = { labsNewUi: false, setLabsNewUi: vi.fn() };
vi.mock("../../stores/settings-store", () => ({
  useSettingsStore: (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state),
}));

const { LabsTab } = await import("./LabsTab");

describe("LabsTab 新版页面", () => {
  it("默认关闭并展示开关与说明", () => {
    state.labsNewUi = false;
    const html = renderToStaticMarkup(createElement(LabsTab));
    expect(html).toContain("新版页面");
    expect(html).toContain("实验室功能");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
  });

  it("读取到已开启的设置时开关为选中", () => {
    state.labsNewUi = true;
    const html = renderToStaticMarkup(createElement(LabsTab));
    expect(html).toContain('aria-checked="true"');
  });
});
