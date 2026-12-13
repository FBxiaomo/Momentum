// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { uiI18n } from "../lib/i18n";
import { Sidebar } from "./Sidebar";

it("renders the deliveries button for a workspace with deliveries enabled", async () => {
  await uiI18n.changeLanguage("zh-CN");
  const markup = renderToStaticMarkup(createElement(Sidebar, {
    projectPath: "/workspace",
    projectId: "workspace",
    onOpenDeliveries: () => {},
  }));

  const container = document.createElement("div");
  container.innerHTML = markup;
  const labels = Array.from(container.querySelectorAll("button.sb-action"), button => button.textContent);
  expect(labels).toContain("项目交付");
});

it("places a keyboard-accessible Work / Code selector in the sidebar header", async () => {
  await uiI18n.changeLanguage("zh-CN");
  const node = document.createElement("div");
  node.innerHTML = renderToStaticMarkup(createElement(Sidebar, { projectPath: "/workspace", projectId: "workspace" }));
  const selector = node.querySelector(".sb-project-area [role='radiogroup']");
  expect(selector?.getAttribute("aria-label")).toBe("聊天显示模式");
  const radios = [...(selector?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? [])];
  expect(radios.map(radio => radio.value)).toEqual(["work", "code"]);
  expect(radios.map(radio => radio.checked)).toEqual([false, true]);
  expect(radios[0]?.name).toBe(radios[1]?.name);
});
