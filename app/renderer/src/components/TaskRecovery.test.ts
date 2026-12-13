// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TaskRecovery } from "./TaskRecovery";

it("opens a new Git project and sends a resume request only on a deliberate click", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = window.electronAPI;
  const resume = vi.fn(async () => {});
  const openProject = vi.fn(async () => {});
  const project = { hasGit: async () => true, worktree: vi.fn(async () => "independent"),
    interrupted: async () => [{ id: "checkpoint-id", title: "Original task", phase: "review" }] };
  Object.assign(window, { electronAPI: { project, window: { openProject } } });
  const target = document.createElement("div");
  const root = createRoot(target);
  try {
    await act(async () => root.render(createElement(TaskRecovery, { root: "/project", sid: "sid", projectId: "original", busy: false, resume })));
    expect(resume).not.toHaveBeenCalled();
    const buttons = target.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    await act(async () => buttons[0]!.click());
    expect(project.worktree).toHaveBeenCalledWith("original");
    expect(openProject).toHaveBeenCalledWith("independent");
    await act(async () => buttons[1]!.click());
    expect(resume).toHaveBeenCalledWith(expect.stringContaining("checkpoint-id"));
  } finally {
    await act(async () => root.unmount());
    Object.assign(window, { electronAPI: previous });
    vi.unstubAllGlobals();
  }
});
