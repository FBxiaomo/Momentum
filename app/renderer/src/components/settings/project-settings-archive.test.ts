// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmHost } from "../ui/ConfirmDialog";
import { uiText } from "../../lib/i18n";
import { ProjectSettingsTab } from "./ProjectSettingsTab";

let root: Root, screen: HTMLDivElement;

/** 归档列表行（skills/rules/plugins 折叠区之外的 ps-item-row） */
const archivedRows = () =>
  Array.from(screen.querySelectorAll<HTMLElement>(".ps-list-card .ps-item-row"))
    .filter((row) => !row.closest(".ps-accordion"));

/** 设置 → 项目管理 → 项目详情：已归档会话独立成区，可随时恢复 */
describe("project settings archived sessions section", () => {
  let unarchiveSession: ReturnType<typeof vi.fn>;
  const deleteCompletely = vi.fn(async () => {});
  const remove = vi.fn(async () => {});
  const onDeleted = vi.fn();
  const projectPath = "D:\\Workspaces\\Fixture project\\Full path";

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    unarchiveSession = vi.fn(async () => {});
    vi.stubGlobal("electronAPI", {
      project: { delete: remove, deleteCompletely },
      skill: { list: async () => [] },
      mcp: { list: async () => [] },
      piExtension: { list: async () => [] },
      file: { readContent: async () => ({ ok: false }) },
      memory: { readDocument: async () => null, onChanged: () => () => {} },
      conv: {
        list: async () => [
          { sessionId: "live", title: "Live conversation", createdAt: 1, updatedAt: 3 },
          { sessionId: "shelved", title: "Shelved conversation", createdAt: 1, updatedAt: 2, archivedAt: 9 },
        ],
        unarchiveSession,
      },
    });
    screen = document.createElement("div");
    document.body.append(screen);
    root = createRoot(screen);
    await act(async () => root.render(createElement(Fragment, null,
      createElement(ProjectSettingsTab, {
        projectId: "fixture-id",
        projectName: "Fixture project",
        projectPath,
        onDeleteProject: onDeleted,
      }),
      createElement(ConfirmHost),
    )));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    screen.remove();
    vi.unstubAllGlobals();
  });

  it("lists archived conversations with their archive date and restores them on demand", async () => {
    expect(archivedRows()).toHaveLength(1);
    expect(archivedRows()[0]!.textContent).toContain("Shelved conversation");
    // 活跃会话不属于归档区
    expect(screen.textContent).not.toContain("Live conversation");

    const restore = archivedRows()[0]!.querySelector<HTMLButtonElement>(".settings-action")!;
    await act(async () => restore.click());

    expect(unarchiveSession).toHaveBeenCalledWith("shelved");
    expect(archivedRows()).toHaveLength(0);
    expect(screen.querySelector(".ps-list-card .ps-list-empty")?.textContent?.trim()).not.toBe("");
  });

  it("shows the name and full path and requests trash only after confirmation", async () => {
    const [removeButton, trashButton] = Array.from(screen.querySelectorAll<HTMLButtonElement>(".ps-danger-btn"));
    expect(removeButton?.textContent).toBe(uiText("ui.ProjectTree.deleteProject"));
    expect(removeButton?.closest(".ps-danger-card")?.getAttribute("data-tone")).toBe("warning");
    expect(trashButton?.textContent).toBe(uiText("ui.ProjectSettings.deleteCompletely"));

    await act(async () => trashButton!.click());
    const dialog = document.querySelector("[role='alertdialog']")!;
    expect(dialog.textContent).toContain("Fixture project");
    expect(dialog.textContent).toContain(projectPath);
    expect(deleteCompletely).not.toHaveBeenCalled();
    await act(async () => dialog.querySelector<HTMLButtonElement>("button")!.click());
    expect(deleteCompletely).not.toHaveBeenCalled();

    await act(async () => trashButton!.click());
    const confirm = document.querySelector<HTMLButtonElement>("[role='alertdialog'] button:last-child")!;
    expect(confirm.classList.contains("bg-danger-soft")).toBe(true);
    await act(async () => confirm.click());
    expect(deleteCompletely).toHaveBeenCalledExactlyOnceWith("fixture-id", projectPath);
    expect(onDeleted).toHaveBeenCalledWith("fixture-id");
    expect(remove).not.toHaveBeenCalled();
  });
});
