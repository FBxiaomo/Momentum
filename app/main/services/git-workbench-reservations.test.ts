import { describe, expect, it } from "vitest";
import path from "node:path";
import { assertGitWorkspaceAvailable, reserveGitWorkspace } from "./git-workbench-reservations";

describe("git workbench project reservation", () => {
  it("allows project execution during a selective commit but excludes other Git operations", () => {
    const root = path.resolve("fixture-project");
    const release = reserveGitWorkspace(root, "git-only");
    try {
      expect(() => assertGitWorkspaceAvailable(root)).not.toThrow();
      expect(() => reserveGitWorkspace(root)).toThrow("GIT_WORKSPACE_BUSY");
    } finally { release(); }
    reserveGitWorkspace(root)();
  });
  it("blocks overlapping scopes and permits independent sibling worktrees", () => {
    const root = path.resolve("fixture-project");
    const child = path.join(root, "subdir");
    const sibling = path.resolve("fixture-project-work-42");
    const release = reserveGitWorkspace(root);
    try {
      expect(() => assertGitWorkspaceAvailable(child)).toThrow("GIT_WORKSPACE_BUSY");
      expect(() => reserveGitWorkspace(path.dirname(root))).toThrow("GIT_WORKSPACE_BUSY");
      expect(() => assertGitWorkspaceAvailable(sibling)).not.toThrow();
      const other = reserveGitWorkspace(sibling);
      other();
    } finally { release(); }
    expect(() => assertGitWorkspaceAvailable(child)).not.toThrow();
  });
});