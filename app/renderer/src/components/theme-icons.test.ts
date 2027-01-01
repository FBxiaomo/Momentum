// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ThemeMode } from "../stores/theme-store";
import { Sidebar } from "./Sidebar";
import { AppearanceTab } from "./settings/AppearanceTab";

const theme = vi.hoisted(() => ({ mode: "auto" as ThemeMode }));
vi.mock("../stores/theme-store", () => ({
  useThemeStore: (select: (state: typeof theme) => unknown) => select(theme),
}));

it.each([["auto", "autoTheme"], ["light", "sun"], ["dark", "moon"]] as const)(
  "侧栏与外观设置共用 %s 主题图标，并保留文字、选中态和按钮名称", (mode, name) => {
  theme.mode = mode;
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(createElement(Sidebar, { projectId: "workspace" }))
    + renderToStaticMarkup(createElement(AppearanceTab));
  const buttons = [...container.querySelectorAll('[aria-labelledby="settings-theme"] button')];
  expect(buttons.map(b => b.querySelector("svg")?.getAttribute("data-icon"))).toEqual(["autoTheme", "sun", "moon"]);
  const selected = buttons.filter(b => b.getAttribute("aria-pressed") === "true");
  expect(selected).toHaveLength(1);
  expect(selected[0]?.querySelector("svg")?.getAttribute("data-icon")).toBe(name);
  const label = selected[0]!.textContent!.trim();
  expect(label).toBeTruthy();
  const icon = container.querySelector('.sb-foot-bottom svg[data-icon="' + name + '"]')!;
  expect(icon.getAttribute("aria-hidden")).toBe("true");
  expect(icon.closest("button")?.getAttribute("aria-label")).toContain(label);
});
