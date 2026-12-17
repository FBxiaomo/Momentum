// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uiText } from "../lib/i18n";
import { ProjectTreePanel } from "./ProjectTreePanel";

let root: Root, screen: HTMLDivElement;
const fixture = { id: "p-archive", path: "fixture-project", name: "Fixture project" };
const sessions = [
  { sessionId: "live", title: "Live conversation", createdAt: 1, updatedAt: 3 },
  { sessionId: "shelved", title: "Shelved conversation", createdAt: 1, updatedAt: 2, archivedAt: 9 },
];
const noOp = () => {};

/** 归档会话只属于「设置 → 项目管理」，侧栏项目树的会话列表保持原样不展示 */
describe("project tree keeps archived sessions out of the sidebar", () => {
  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("electronAPI", { project: { list: async () => [fixture] }, conv: { list: async () => sessions } });
    screen = document.createElement("div");
    document.body.append(screen);
    root = createRoot(screen);
    await act(async () => root.render(createElement(ProjectTreePanel, {
      activeProjectId: fixture.id,
      searchQuery: "",
      onSelectProject: noOp,
      onSelectSession: noOp,
      onNewSessionInProject: noOp,
      onShowProjectFiles: noOp,
      onNewProject: noOp,
      onImportProject: noOp,
    })));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    screen.remove();
    vi.unstubAllGlobals();
  });

  it("lists only active sessions and offers no archive group", () => {
    const titles = Array.from(screen.querySelectorAll("button.pt-session-item")).map((el) => el.textContent ?? "");
    expect(titles).toEqual(["Live conversation"]);
    expect(screen.textContent).not.toContain("Shelved conversation");
  });

  it("keeps session actions available without a delete menu item", async () => {
    await act(async () => {
      screen.querySelector(".pt-session-item")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    const labels = Array.from(document.querySelectorAll("[data-pt-menu] [role='menuitem']"))
      .map(item => item.textContent?.trim());

    expect(labels).toEqual(expect.arrayContaining([
      uiText("ui.SessionHistory.pinned"),
      uiText("ui.SessionHistory.rename"),
      uiText("ui.SessionHistory.autoName"),
      uiText("ui.SessionHistory.archive"),
    ]));
    expect(labels).not.toContain(uiText("ui.AgentTemplateSettings.delete"));
  });
});
