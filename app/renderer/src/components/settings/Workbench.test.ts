// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { defaults, type DeskAction } from "@shared/workbench";
import { Workbench } from "./Workbench";
import { uiI18n } from "../../lib/i18n";

it("loads project budgets and previews snapshots as inert text", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  const desk = vi.fn(async (input: DeskAction) => ({ budget: defaults, runs: [],
    files: [{ id: "a", name: "test.html", size: 20, at: 0, version: 1 }],
    preview: input.action === "preview" ? "<script>test()</script>" : undefined }));
  Object.assign(window, { electronAPI: { project: { desk } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const click = async (label: string) => act(async () => {
    const button = [...host.querySelectorAll("button")].find(b => b.textContent === label);
    expect(button).toBeDefined();
    button!.click();
  });
  try {
    await act(async () => root.render(createElement(Workbench, { page: "runs", key: "runs" })));
    await click("保存预算");
    expect(desk).toHaveBeenCalledWith({ action: "save", budget: defaults });
    await act(async () => root.render(createElement(Workbench, { page: "files", key: "files" })));
    await click("预览与对比");
    expect(host.querySelector("pre")?.textContent).toContain("<script>");
    expect(host.querySelector("script")).toBeNull();
    await click("导出");
    expect(desk).toHaveBeenCalledWith({ action: "export", id: "a" });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
