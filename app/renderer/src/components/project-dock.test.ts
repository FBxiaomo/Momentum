// @vitest-environment happy-dom
import { act, createElement, createRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectDock, type ProjectDockHandle } from "./ProjectDock";
import { confirmDialog } from "./ui/ConfirmDialog";
import { useSettingsStore } from "../stores/settings-store";

vi.mock("./ui/ConfirmDialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("./EditorPanel", () => ({
  EditorPanel: ({ filePath, dock, revealLine }: { filePath: string; dock: { onDirty: (v: boolean) => void }; revealLine?: { line: number } }) =>
    createElement("button", { "data-model": filePath, "data-line": revealLine?.line, onClick: () => dock.onDirty(true) }, "edit"),
}));

afterEach(() => vi.unstubAllGlobals());

it("按档位与最近访问顺序回收，保留脏文件和当前文件，重开时沿用定位行", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { projectDeliveries: { list: async () => ({ items: [], nextOffset: null }) } });
  const ref = createRef<ProjectDockHandle>();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const { setPerformanceMode, performanceMode } = useSettingsStore.getState();
  const open = (name: string, line?: number) => act(async () => ref.current!.open("files", { name, path: name, line }));
  const model = (name: string) => host.querySelector<HTMLButtonElement>(`[data-model="${name}"]`);
  const count = () => host.querySelectorAll("[data-model]").length;
  try {
    setPerformanceMode("balanced");
    await act(async () => root.render(createElement(ProjectDock, {
      ref, project: "/demo", visible: true, onVisible: vi.fn(), onSession: vi.fn(),
    })));
    await open("a.ts");
    await open("b.ts", 42);
    const previous = model("b.ts");
    expect(previous).toBeTruthy();
    await open("c.ts");
    await open("a.ts");
    await open("d.ts");
    expect(count()).toBe(3);
    expect(model("b.ts")).toBeNull();
    expect(host.querySelectorAll(".dock-tab")).toHaveLength(4);
    await act(async () => model("d.ts")!.click());
    const dirty = model("d.ts");
    await act(async () => host.querySelector<HTMLButtonElement>('.dock-tab button[title="b.ts"]')!.click());
    expect(model("b.ts")).not.toBe(previous);
    expect(model("b.ts")?.dataset.line).toBe("42");
    await act(async () => setPerformanceMode("lite"));
    expect(count()).toBe(2);
    expect(model("d.ts")).toBe(dirty);
    expect(model("b.ts")).toBeTruthy();
    await act(async () => setPerformanceMode("full"));
    expect(count()).toBe(2);
    await open("a.ts");
    await open("c.ts");
    expect(count()).toBe(4);
  } finally {
    await act(async () => root.unmount());
    setPerformanceMode(performanceMode);
    host.remove();
  }
});

it("preserves the editor across tool changes, protects dirty files and isolates projects", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const ref = createRef<ProjectDockHandle>();
  const list = vi.fn(async () => ({ items: [{ kind: "file", name: "page.py", path: "/demo/page.py", sessionId: "s", sessionTitle: "Demo" }], nextOffset: null }));
  vi.stubGlobal("electronAPI", { projectDeliveries: { list }, file: { readTree: async () => ({ nodes: [], truncated: false }) } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  function View({ project }: { project: string }) {
    const [visible, setVisible] = useState(false);
    return createElement(ProjectDock, { ref, project, visible, onVisible: setVisible, onSession: () => {} });
  }
  const click = (selector: string) => act(async () => host.querySelector(selector)!.closest("button")!.click());
  try {
    await act(async () => root.render(createElement(View, { project: "/demo" })));
    expect(list).not.toHaveBeenCalled();
    await act(async () => ref.current!.open("deliveries"));
    expect(host.querySelector("aside")?.dataset.wide).toBe("false");
    await click(".dock-header [data-icon=maximize]");
    expect(host.querySelector("aside")?.dataset.wide).toBe("true");
    await click(".dock-header [data-icon=restore]");
    expect(host.querySelector("aside")?.dataset.wide).toBe("false");
    await click(".dock-result");
    const model = host.querySelector("[data-model]");
    expect(model?.getAttribute("data-model")).toBe("/demo/page.py");
    await click("[data-model]");
    await act(async () => ref.current!.open("files"));
    await act(async () => ref.current!.open("files", { path: "/demo/page.py", name: "page.py" }));
    expect(host.querySelectorAll(".dock-tab")).toHaveLength(1);
    expect(host.querySelector("[data-model]")).toBe(model);
    expect(host.querySelectorAll(".dock-header nav button")).toHaveLength(3);
    expect(host.querySelector(".dock-header nav + .dock-file-row .dock-back")).toBeTruthy();
    expect(host.querySelector(".dock-header .dock-tab")).toBeTruthy();
    expect(host.querySelector(".dock-header .dock-file-row [data-icon=external]")).toBeTruthy();
    expect(host.querySelector(".dock-header .dock-file-row [data-icon=retry]")).toBeTruthy();
    expect(host.querySelector(".dock-page .dock-file-row")).toBeNull();
    await click(".dock-back");
    expect(model?.closest("[hidden]")).toBeTruthy();
    await click(".dock-tab button:first-child");
    expect(model?.closest("[hidden]")).toBeNull();
    await click(".dock-header [data-icon=maximize]");
    await click(".dock-header > button:last-child");
    await act(async () => ref.current!.open("files"));
    expect(host.querySelector("aside")?.dataset.wide).toBe("false");
    expect(host.querySelector("[data-model]")).toBe(model);
    await click(".dock-header > button:last-child");
    expect(host.querySelector("aside")?.getAttribute("aria-hidden")).toBe("true");
    await act(async () => root.render(createElement(View, { project: "/other" })));
    await act(async () => ref.current!.open("files"));
    expect(host.querySelector(".dock-tab")).toBeNull();
    expect(model?.closest("[hidden]")).toBeTruthy();
    await act(async () => root.render(createElement(View, { project: "/demo" })));
    await act(async () => ref.current!.open("files"));
    expect(host.querySelector("[data-model]")).toBe(model);
    vi.mocked(confirmDialog).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await click(".dock-tab button:last-child");
    expect(host.querySelector("[data-model]")).toBe(model);
    await click(".dock-tab button:last-child");
    expect(host.querySelector("[data-model]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("restores the split width after closing and remounting, and resets on double click", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { projectDeliveries: { list: async () => ({ items: [], nextOffset: null }) } });
  const host = document.body.appendChild(document.createElement("div"));
  Object.defineProperty(host, "clientWidth", { value: 1100 });
  const root = createRoot(host);
  const render = (visible: boolean, key = 1) => act(async () => root.render(createElement(ProjectDock,
    { key, project: "/demo", visible, onVisible: vi.fn(), onSession: vi.fn() })));
  const separator = () => host.querySelector<HTMLElement>(".dock-resize")!;
  const width = () => host.querySelector("aside")!.style.getPropertyValue("--dock-size");
  try {
    await render(true);
    Object.defineProperty(host.querySelector("aside"), "clientWidth", { value: 550 });
    await act(async () => { separator().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowLeft" })); });
    expect(width()).toBe("574px");
    await render(false);
    await render(true);
    expect(width()).toBe("574px");
    await render(true, 2);
    expect(width()).toBe("574px");
    await act(async () => { separator().dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    await render(true, 3);
    expect(width()).toBe("");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.removeItem("momentum.projectDock.width");
  }
});
