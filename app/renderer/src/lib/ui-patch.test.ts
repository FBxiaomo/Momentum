// @vitest-environment happy-dom
import { StrictMode, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTabStore, type Tab } from "../stores/tab-store";
import { useDelegationStore } from "../stores/delegation-store";
import { useAskStore } from "../stores/ask-store";
import { AboutTab } from "../components/settings/AboutTab";
import { uiI18n } from "./i18n";
import { restoreUiPatchWorkspace, UiPatchBridge } from "./ui-patch";
import { useUiPatchBlocker, useUiPatchRevision } from "./ui-patch-state";

const tabs: Tab[] = [
  { id: "a", type: "chat", projectId: "p", title: "A", sessionId: "old" },
  { id: "b", type: "chat", projectId: "p", title: "B", sessionId: "current" },
  { id: "c", type: "file", title: "x.md", filePath: "D:/p/x.md", mdView: "source" },
];
let root: ReturnType<typeof createRoot>;
let prepare: () => Promise<boolean>;
const ready = vi.fn(async () => 7);
const off = vi.fn();
function Screen({ blocked, setup }: { blocked: boolean; setup: boolean }) {
  useUiPatchBlocker(blocked);
  return createElement(UiPatchBridge, { setupComplete: setup });
}
async function mount(blocked = false, setup = true) {
  await act(async () => root.render(createElement(StrictMode, null, createElement(Screen, { blocked, setup }))));
  vi.advanceTimersByTime(16_000);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "reload" } as PerformanceNavigationTiming]);
  window.electronAPI = { app: { support: { uiPatch: {
    ready, onPrepare(handler: typeof prepare) { prepare = handler; return off; },
  } } } } as unknown as typeof window.electronAPI;
  window.history.replaceState(null, "", "#/project/p?fresh=1&session=old");
  useTabStore.setState({ tabs, activeTabId: "b", runningSessions: new Set() });
  useUiPatchRevision.setState(0);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  sessionStorage.clear();
  useDelegationStore.getState().reset();
  useAskStore.setState({ asks: {} });
  Reflect.deleteProperty(window, "electronAPI");
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("首次有效挂载只确认一次，当前窗口标签不被其他窗口覆盖，能再回退一轮", async () => {
  await mount();
  expect(ready).toHaveBeenCalledOnce();
  expect(useUiPatchRevision.getState()).toBe(7);
  expect(await prepare()).toBe(true);
  for (const elapsed of [200, 20_000]) {
    vi.advanceTimersByTime(elapsed);
    useTabStore.setState({ tabs: [], activeTabId: null });
    expect(restoreUiPatchWorkspace()).toEqual({ about: false });
    expect(useTabStore.getState()).toMatchObject({ tabs, activeTabId: "b" });
    vi.mocked(performance.getEntriesByType).mockReturnValue([{ type: "navigate" } as PerformanceNavigationTiming]);
  }
  expect(restoreUiPatchWorkspace()).toBeUndefined();
});

it("多窗口准备被取消、路由不符或继续输入后不重用快照", async () => {
  await mount();
  expect(await prepare()).toBe(true);
  vi.advanceTimersByTime(7_000);
  expect(restoreUiPatchWorkspace()).toBeUndefined();
  expect(await prepare()).toBe(true);
  window.history.replaceState(null, "", "#/project/q");
  expect(restoreUiPatchWorkspace()).toBeUndefined();
  expect(await prepare()).toBe(true);
  window.dispatchEvent(new Event("input"));
  expect(await prepare()).toBe(false);
  expect(restoreUiPatchWorkspace()).toBeUndefined();
});

it("停在关于与更新时空闲后自动切换，恢复原标签及关于页，其他设置和叠加弹窗仍阻止刷新", async () => {
  await mount();
  const overlay = document.body.appendChild(document.createElement("div"));
  overlay.className = "settings-overlay-v3";
  overlay.dataset.modalOverlay = "";
  const panel = overlay.appendChild(document.createElement("div"));
  panel.className = "settings-panel-v3";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  expect(await prepare()).toBe(false);
  panel.dataset.uiPatchAbout = "true";
  panel.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(await prepare()).toBe(false);
  vi.advanceTimersByTime(16_000);
  const nested = document.body.appendChild(document.createElement("section"));
  nested.setAttribute("role", "dialog");
  expect(await prepare()).toBe(false);
  nested.setAttribute("role", "listbox");
  expect(await prepare()).toBe(false);
  nested.remove();
  useTabStore.getState().setDirty("c", true);
  expect(await prepare()).toBe(false);
  useTabStore.getState().setDirty("c", false);
  useTabStore.getState().setSessionRunning("old", true);
  expect(await prepare()).toBe(false);
  useTabStore.getState().setSessionRunning("old", false);
  await mount(true);
  expect(await prepare()).toBe(false);
  await mount();
  expect(await prepare()).toBe(true);
  useTabStore.setState({ tabs: [], activeTabId: null });
  expect(restoreUiPatchWorkspace()).toEqual({ about: true });
  expect(useTabStore.getState()).toMatchObject({ tabs, activeTabId: "b" });
  window.dispatchEvent(new Event("input"));
  expect(restoreUiPatchWorkspace()).toBeUndefined();
});

it("有本地未保存内容、后台会话、编辑器、弹窗或等待中的任务时延后", async () => {
  await mount(true);
  expect(await prepare()).toBe(false);
  await mount();
  const store = useTabStore.getState();
  store.setDirty("c", true);
  expect(await prepare()).toBe(false);
  store.setDirty("c", false);
  store.setSessionRunning("old", true);
  expect(await prepare()).toBe(false);
  store.setSessionRunning("old", false);
  const modal = document.body.appendChild(document.createElement("div"));
  modal.setAttribute("role", "dialog");
  expect(await prepare()).toBe(false);
  modal.remove();
  useDelegationStore.getState().setAgentTasks([{ delegationId: "x", title: "task", index: 1 }]);
  expect(await prepare()).toBe(false);
  useDelegationStore.getState().reset();
  useAskStore.getState().setAsk({ sessionId: "old", requestId: "q", questions: [], allowCustom: true });
  expect(await prepare()).toBe(false);
  useAskStore.getState().clearAsk("q");
  expect(await prepare()).toBe(true);
});

it("新手引导可以报就绪，但不可自动刷新", async () => {
  await mount(false, false);
  expect(ready).toHaveBeenCalledOnce();
  expect(await prepare()).toBe(false);
});

it("窗口存储不可用或输入框仍在使用时不刷新", async () => {
  await mount();
  const input = document.body.appendChild(document.createElement("textarea"));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  input.focus();
  expect(await prepare()).toBe(false);
  input.blur();
  const storage = sessionStorage;
  try {
    vi.stubGlobal("sessionStorage", { setItem: () => { throw new Error("quota"); } });
    expect(await prepare()).toBe(false);
  } finally {
    vi.stubGlobal("sessionStorage", storage);
  }
  expect(restoreUiPatchWorkspace()).toBeUndefined();
});

it("无项目首页或自动聚焦的空输入框在空闲后允许刷新", async () => {
  window.history.replaceState(null, "", "#/?fresh=1");
  useTabStore.setState({ tabs: [], activeTabId: null });
  await mount();
  expect(await prepare()).toBe(true);
  const composer = document.body.appendChild(document.createElement("textarea"));
  composer.className = "chat-input";
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  composer.focus();
  expect(await prepare()).toBe(true);
  composer.value = "未发送";
  expect(await prepare()).toBe(false);
  composer.value = "";
  composer.dispatchEvent(new Event("input", { bubbles: true }));
  expect(await prepare()).toBe(false);
  vi.advanceTimersByTime(16_000);
  expect(await prepare()).toBe(true);
  window.history.replaceState(null, "", "#/project/p");
  expect(await prepare()).toBe(false);
});

it("关于页的补丁标签只显示 patch 加编号，不随语言变化或附加悬停文案", async () => {
  Object.assign(window.electronAPI.app, { getVersion: async () => "1.10.0-rc.2" });
  Object.assign(window.electronAPI.app.support, {
    updatePreferences: async () => ({ channel: "stable", source: "auto" }),
    diagnostics: async () => ({ bytes: 0, until: 0 }),
  });
  await mount();
  await act(async () => root.render(createElement(AboutTab)));
  const labels = () => Array.from(document.querySelectorAll(".about-version-pill"), node => node.textContent);
  act(() => useUiPatchRevision.setState(1));
  expect(labels()).toEqual(["v1.10.0-rc.2", "patch1"]);
  act(() => useUiPatchRevision.setState(2));
  expect(labels()).toEqual(["v1.10.0-rc.2", "patch2"]);
  expect(document.querySelector(".about-channel-tag")?.textContent).toBe("内测版");
  expect(document.querySelector(".about-version-pill[title]")).toBeNull();
  await act(async () => { await uiI18n.changeLanguage("en"); });
  expect(labels()).toEqual(["v1.10.0-rc.2", "patch2"]);
  expect(document.querySelector(".about-version-pill[title]")).toBeNull();
  act(() => useUiPatchRevision.setState(0));
  expect(labels()).toEqual(["v1.10.0-rc.2"]);
  await act(async () => { await uiI18n.changeLanguage("zh-CN"); });
});

it("未提供协议的旧版本保持现状", async () => {
  Reflect.deleteProperty(window.electronAPI.app.support, "uiPatch");
  await mount();
  expect(ready).not.toHaveBeenCalled();
  expect(useUiPatchRevision.getState()).toBe(0);
});
