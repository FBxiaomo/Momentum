// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProjectWorktreeAction } from "./TaskRecovery";

it("preserves the Git worktree action without a separate recovery button", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = window.electronAPI;
  const openProject = vi.fn(async () => {});
  const project = { hasGit: async () => true, worktree: vi.fn(async () => "independent"),
    interrupted: async () => [{ id: "checkpoint-id", title: "Original task", phase: "review" }] };
  Object.assign(window, { electronAPI: { project, window: { openProject } } });
  const target = document.createElement("div");
  const root = createRoot(target);
  try {
    await act(async () => root.render(createElement(ProjectWorktreeAction, { root: "/project", projectId: "original" })));
    const buttons = target.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    await act(async () => buttons[0]!.click());
    expect(project.worktree).toHaveBeenCalledWith("original");
    expect(openProject).toHaveBeenCalledWith("independent");
  } finally {
    await act(async () => root.unmount());
    Object.assign(window, { electronAPI: previous });
    vi.unstubAllGlobals();
  }
});
