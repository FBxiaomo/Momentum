// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectTreePanel } from "./ProjectTreePanel";

let root: Root, screen: HTMLDivElement;

const projects = [
  { id: "flush-p1", path: "flush-1", name: "Project 1" },
  { id: "flush-p2", path: "flush-2", name: "Project 2" },
  { id: "flush-p3", path: "flush-3", name: "Project 3" },
  { id: "flush-p4", path: "flush-4", name: "Project 4" },
  { id: "flush-p5", path: "flush-5", name: "Project 5" },
];
const lazySessions = [
  { sessionId: "flush-s1", title: "Lazy conversation", createdAt: 1, updatedAt: 2 },
];
const noOp = () => {};

function group(projectId: string): HTMLElement {
  return screen.querySelector<HTMLElement>(`[data-project-id="${projectId}"]`)!;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resolveLazy!: (rows: typeof lazySessions) => void;
  const lazy = new Promise<typeof lazySessions>((resolve) => { resolveLazy = resolve; });
  const list = vi.fn(async (projectPath: string) => projectPath === "flush-5" ? lazy : []);
  vi.stubGlobal("electronAPI", { project: { list: async () => projects }, conv: { list } });
  screen = document.createElement("div");
  document.body.append(screen);
  root = createRoot(screen);
  await act(async () => root.render(createElement(ProjectTreePanel, {
    activeProjectId: "flush-p1", activeSessionId: undefined, searchQuery: "",
    onSelectProject: noOp, onSelectSession: noOp, onNewSessionInProject: noOp, onShowProjectFiles: noOp,
    onNewProject: noOp, onImportProject: noOp,
  })));
  // 初始项目列表、展开状态与会话加载是串联的异步链，等它全部落定再开始断言
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  (screen as HTMLDivElement & { resolveLazy?: typeof resolveLazy }).resolveLazy = resolveLazy;
  (screen as HTMLDivElement & { listMock?: typeof list }).listMock = list;
});

afterEach(async () => {
  await act(async () => root.unmount());
  screen.remove();
  vi.unstubAllGlobals();
});

describe("project tree session list loading", () => {
  it("后返回的旧列表和刷新失败都不撤销已显示的项目", async () => {
    let resolve!: (rows: typeof projects) => void;
    const slow = new Promise<typeof projects>(done => { resolve = done; });
    const next = { ...projects[0]!, name: "新名称" };
    const list = vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce([next])
      .mockRejectedValueOnce(new Error("不可用"));
    vi.stubGlobal("electronAPI", { project: { list }, conv: { list: async () => [] } });
    const focus = () => { window.dispatchEvent(new Event("focus")); };
    await act(async () => { focus(); focus(); });
    const row = group(next.id);
    expect(row.textContent).toContain(next.name);
    await act(async () => resolve(projects));
    expect(group(next.id)).toBe(row);
    expect(row.textContent).toContain(next.name);
    const warn = vi.spyOn(console, "warn").mockImplementation(noOp);
    try {
      await act(async () => focus());
      expect(warn).toHaveBeenCalledOnce();
      expect(group(next.id)).toBe(row);
    } finally { warn.mockRestore(); }
  });

  it("does not flash an empty state while a newly opened folder is still loading", async () => {
    const list = (screen as HTMLDivElement & { listMock: ReturnType<typeof vi.fn> }).listMock;
    const resolveLazy = (screen as HTMLDivElement & { resolveLazy: (rows: typeof lazySessions) => void }).resolveLazy;
    expect(group("flush-p5").querySelector(".pt-session-empty")).toBeNull();

    await act(async () => group("flush-p5").querySelector<HTMLButtonElement>(".pt-project-main")!.click());
    expect(list).toHaveBeenCalledWith("flush-5", { includePreview: false });
    const opened = group("flush-p5");
    expect(opened.querySelector(".pt-session-empty")).toBeNull();
    expect(opened.querySelectorAll(".pt-session-item")).toHaveLength(0);

    await act(async () => resolveLazy(lazySessions));
    expect(opened.querySelector(".pt-session-empty")).toBeNull();
    expect(opened.querySelector(".pt-session-item")?.textContent).toContain("Lazy conversation");

    const toggle = opened.querySelector<HTMLButtonElement>(".pt-project-main")!;
    list.mockClear();
    await act(async () => toggle.click());
    expect(list).not.toHaveBeenCalled();
    await act(async () => toggle.click());
    expect(list.mock.calls).toEqual([["flush-5", { includePreview: false }]]);
    expect(opened.querySelector(".pt-session-item")?.textContent).toContain("Lazy conversation");
  });

  it("shows the empty placeholder once a loaded project is confirmed empty", async () => {
    expect(group("flush-p1").querySelector(".pt-session-empty")).not.toBeNull();
  });
});
