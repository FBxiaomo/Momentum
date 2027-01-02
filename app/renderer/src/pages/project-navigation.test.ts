// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Sidebar } from "../components/Sidebar";
import { hasUiPatchBlockers } from "../lib/ui-patch-state";
import { useChatStore } from "../stores/chat-store";
import { useTabStore } from "../stores/tab-store";
import { ProjectPage } from "./ProjectPage";

vi.mock("../components/ProjectDock", () => ({ ProjectDock: () => null }));
vi.mock("../components/ActivityCenter", () => ({ ActivityCenter: () => null }));
vi.mock("../components/TabBar", () => ({ TabBar: () => null }));
vi.mock("../components/Sidebar", () => ({
  Sidebar: ({ onSelectProjectSession }: ComponentProps<typeof Sidebar>) =>
    ["a1", "a2", "a3", "b1", "b2"].map(id => createElement("button", {
      key: id, id, onClick: () => onSelectProjectSession?.(id[0]!, "/" + id[0], id),
    }, id)),
}));

const noop = () => {};
const project = (id: string) => ({ id, path: "/" + id, name: id, exists: true });
type Project = ReturnType<typeof project>;
const get = vi.fn(async (id: string): Promise<Project | null> => project(id));
let root: Root, host: HTMLDivElement;
const click = (id: string) => act(async () => host.querySelector<HTMLButtonElement>("#" + id)!.click());
const selected = () => {
  const { tabs, activeTabId } = useTabStore.getState();
  return tabs.find(tab => tab.id === activeTabId)?.sessionId;
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const agent = new Proxy({
    busyState: async () => ({ busy: false, running: false, compacting: false, pendingAsks: [] }),
    getBufferedStream: async () => [], getDelegations: async () => [], readChatQueue: async () => [],
    getThinkingLevels: async () => null, getModelThinkingSupport: async () => null, getModelInfo: async () => null,
  }, { get: (target, key: string) => Reflect.get(target, key) ?? (key.startsWith("on") ? () => noop : undefined) });
  vi.stubGlobal("electronAPI", {
    agent, platform: "win32", provider: {},
    conv: { get: async (id: string) => ({ title: id }), messages: async () => [
      { type: "user", uuid: "message", message: { content: "已发送", timestamp: 1000 } },
    ] },
    project: { get, reportActiveChat: noop, hasGit: async () => false, interrupted: async () => [] },
    editor: { onOpenPrototype: () => noop }, settings: { setLastProject: noop },
    sessionCache: { read: async () => null, write: async () => {} },
    composerDrafts: { read: async () => "", save: async () => {} },
    file: { saveUpload: async (name: string) => ({ path: "/fixture/" + name }) },
    todos: { list: async () => ({ ok: true, data: [] }), onChanged: () => noop },
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ["/project/a?session=a1"] },
    createElement(Routes, null, createElement(Route, { path: "/project/:projectId", element: createElement(ProjectPage) })),
  )));
  expect(selected()).toBe("a1");
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  for (const tab of useTabStore.getState().tabs) {
    if (tab.sessionId) useChatStore.getState().evictSession(tab.sessionId);
  }
  useTabStore.setState({ tabs: [], activeTabId: null, runningSessions: new Set() });
  get.mockReset();
  vi.unstubAllGlobals();
});

it("跨项目折返时，两个仍在途的项目读取都不能抢回用户最后点选的会话", async () => {
  let finishA!: (p: Project) => void, finishB!: (p: Project) => void;
  get.mockImplementationOnce(() => new Promise(resolve => { finishB = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishA = resolve; }));
  await click("b1");
  expect(selected()).toBe("a1");
  await click("a2");
  await click("a3");
  expect(get.mock.calls.map(([id]) => id)).toEqual(["a", "b", "a"]);
  expect(selected()).toBe("a3");
  await act(async () => finishB(project("b")));
  expect(selected()).toBe("a3");
  await act(async () => finishA(project("a")));
  expect(selected()).toBe("a3");
});

it("项目切换加载期间再切同项目会话时，不作废在途 project.get 且就绪后打开最新会话", async () => {
  let finishB!: (p: Project) => void;
  get.mockImplementationOnce(() => new Promise(resolve => { finishB = resolve; }));
  await click("b1");
  // switchingProject 期间点击同项目另一会话，复用同一条在途 project.get
  await click("b2");
  expect(get.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
  await act(async () => finishB(project("b")));
  expect(selected()).toBe("b2");
});

it.each(["拒绝", "空结果", "目录缺失"])("项目读取%s时保留原草稿、附件和热更新保护", async reason => {
  const input = host.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
  const files = host.querySelector<HTMLInputElement>('input[type="file"][accept*=".txt"]')!;
  expect(hasUiPatchBlockers()).toBe(false);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "草稿");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    Object.defineProperty(files, "files", { value: [new File(["doc"], "未发送.txt")] });
    files.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const attachment = host.querySelector(".composer-attachment");
  expect(attachment?.textContent).toContain("未发送.txt");
  if (reason === "拒绝") get.mockRejectedValueOnce(new Error("读取失败"));
  else get.mockResolvedValueOnce(reason === "空结果" ? null : { ...project("b"), exists: false });
  await click("b1");
  const background = host.querySelector<HTMLElement>(".project-split[inert]")!;
  expect(background.style.visibility).toBe("hidden");
  expect(background.style.display).not.toBe("none");
  expect(input.isConnected).toBe(true);
  expect(hasUiPatchBlockers()).toBe(true);
  await click("a1");
  expect(selected()).toBe("a1");
  expect(host.querySelector("textarea.chat-input")).toBe(input);
  expect(input.value).toBe("草稿");
  expect(host.querySelector(".composer-attachment")).toBe(attachment);
  expect(hasUiPatchBlockers()).toBe(true);
});
