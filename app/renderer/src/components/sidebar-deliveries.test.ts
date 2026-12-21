// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { uiI18n } from "../lib/i18n";
import { Sidebar } from "./Sidebar";

it("keeps project deliveries exclusively in the right panel", async () => {
  await uiI18n.changeLanguage("zh-CN");
  const markup = renderToStaticMarkup(createElement(Sidebar, {
    projectId: "workspace",
  }));

  const container = document.createElement("div");
  container.innerHTML = markup;
  const labels = Array.from(container.querySelectorAll("button.sb-action"), button => button.textContent);
  expect(labels).not.toContain("项目交付");
});

it("keeps project activity out of the sidebar and preserves its three footer controls", async () => {
  await uiI18n.changeLanguage("zh-CN");
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(createElement(Sidebar, { projectId: "workspace" }));
  expect(container.querySelector(".sb-seg-control, .sb-drawer")).toBeNull();
  expect(container.querySelector(".sb-foot")?.textContent).not.toMatch(/任务|运行|问题/);
  expect(container.querySelectorAll(".sb-foot-bottom .sb-foot-btn")).toHaveLength(3);
});

it("hides the retired Work / Code selector from the sidebar header", async () => {
  await uiI18n.changeLanguage("zh-CN");
  const node = document.createElement("div");
  node.innerHTML = renderToStaticMarkup(createElement(Sidebar, { projectId: "workspace" }));
  expect(node.querySelector(".sb-project-area [role='radiogroup']")).toBeNull();
  expect(node.querySelector(".chat-view-switch")).toBeNull();
  expect(node.textContent).not.toContain("Work");
});
