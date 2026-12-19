// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceChatPanel } from "./ChatPanel";
import { useTabStore } from "../stores/tab-store";
import { useAskStore } from "../stores/ask-store";
import { useChatStore } from "../stores/chat-store";
import { useSettingsStore } from "../stores/settings-store";

const sessionId = "idle-session";
const row = { type: "user", uuid: "entry01", message: { content: "原始问题", timestamp: 1000 } };
const messages = vi.fn(async () => [row]);
const buffered = vi.fn(async () => []);
const saveUpload = vi.fn(async (name: string) => ({ path: "/fixture/" + name }));
const disconnect = vi.fn();
const noop = () => {};
let stream: (event: StreamEvent) => void;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const render = (active: boolean) => act(async () => {
  useTabStore.getState().setActiveTab(active ? "chat" : "other");
  root.render(createElement(WorkspaceChatPanel, { sessionId, tabId: "chat", projectPath: "/fixture", active }));
});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const panel = () => host.querySelector(".chat-workspace");
const history = () => useChatStore.getState().messagesBySession[sessionId];
const type = (selector: string, value: string) => act(async () => {
  const input = host.querySelector<HTMLTextAreaElement>(selector)!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const agent = new Proxy({
    onStream: (cb: typeof stream) => { stream = cb; return disconnect; },
    busyState: async () => ({ busy: false, running: false, compacting: false, pendingAsks: [] }),
    getBufferedStream: buffered, getDelegations: async () => [], readChatQueue: async () => [],
    getThinkingLevels: async () => null, getModelThinkingSupport: async () => null, getModelInfo: async () => null,
    contextImageStats: async () => ({ ok: true, encodedBytes: 0 }),
  }, {
    get: (target, key: string) => Reflect.get(target, key) ?? (key.startsWith("on") ? () => noop : undefined),
  });
  vi.stubGlobal("electronAPI", {
    platform: "win32", agent, file: { saveUpload }, conv: { messages }, provider: {},
    project: { hasGit: async () => false, interrupted: async () => [] },
    sessionCache: { read: async () => null, write: async () => {} },
    composerDrafts: { read: async () => "", save: async () => {} },
    todos: { list: async () => ({ ok: true, data: [] }), onChanged: () => noop },
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("chat-messages") ? 800 : 100;
  });
  useSettingsStore.getState().setPerformanceMode("lite");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useAskStore.getState().clearForSession(sessionId);
  useTabStore.setState({ tabs: [], activeTabId: null, runningSessions: new Set() });
  useChatStore.getState().evictSession(sessionId);
  useSettingsStore.getState().setPerformanceMode("auto");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("后台冷恢复不请求历史，首次打开、回收、切回和跨端唤醒都读回记录", async () => {
  await render(false);
  expect(messages).not.toHaveBeenCalled();
  expect(buffered).not.toHaveBeenCalled();
  await render(true);
  expect(host.textContent).toContain("原始问题");
  await render(false);
  await advance(29_999);
  expect(panel()).toBeTruthy();
  await advance(1);
  expect(panel()).toBeNull();
  expect(history()).toBeUndefined();
  buffered.mockRejectedValueOnce(new Error("缓存不可用"));
  messages.mockRejectedValueOnce(new Error("短暂失败")).mockResolvedValueOnce([]);
  await render(true);
  await advance(1_200);
  expect(messages).toHaveBeenCalledTimes(4);
  expect(history()).toHaveLength(1);
  expect(host.textContent).toContain("原始问题");
  await render(false);
  await advance(30_000);
  expect(panel()).toBeNull();
  await act(async () => stream({ type: "turn_start", sessionId } as StreamEvent));
  expect(panel()).toBeTruthy();
  expect(messages).toHaveBeenCalledTimes(5);
});

it("运行结束后开始计时，切换档位按实际闲置时间重算，关闭回收后撤销旧计时", async () => {
  await render(true);
  await act(async () => useTabStore.getState().setSessionRunning(sessionId, true));
  await render(false);
  await advance(60_000);
  expect(panel()).toBeTruthy();
  await act(async () => useTabStore.getState().setSessionRunning(sessionId, false));
  await advance(20_000);
  await act(async () => useSettingsStore.getState().setPerformanceMode("balanced"));
  await advance(99_999);
  expect(panel()).toBeTruthy();
  await advance(1);
  expect(panel()).toBeNull();
  await render(true);
  await render(false);
  await advance(15_000);
  await act(async () => useSettingsStore.getState().setPerformanceMode("full"));
  await advance(180_000);
  expect(panel()).toBeTruthy();
  await act(async () => useSettingsStore.getState().setPerformanceMode("lite"));
  await advance(1);
  expect(panel()).toBeNull();
});

it("后台运行中的历史标签首次挂载即加载，空闲标签只响应本会话广播", async () => {
  await render(false);
  await act(async () => stream({ type: "turn_start", sessionId: "different" } as StreamEvent));
  expect(messages).not.toHaveBeenCalled();
  await act(async () => useTabStore.getState().setSessionRunning(sessionId, true));
  expect(messages).toHaveBeenCalledOnce();
  expect(panel()).toBeTruthy();
});

it("文件还在上传时跨项目切换和空闲超时均保留面板，完成后仍有附件", async () => {
  let complete!: (result: { path: string }) => void;
  saveUpload.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  useTabStore.getState().openTab({ id: "chat", type: "chat", projectId: "project", title: "原会话", sessionId });
  await render(true);
  const input = host.querySelector<HTMLInputElement>('input[type="file"][accept*=".txt"]')!;
  Object.defineProperty(input, "files", { value: [new File(["doc"], "paper.txt")] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(saveUpload).toHaveBeenCalledWith("paper.txt", expect.any(Uint8Array), false);
  await act(async () => useTabStore.getState().switchProjectTabs("other"));
  expect(useTabStore.getState().tabs.map(tab => tab.id)).toEqual(["chat"]);
  await render(false);
  await advance(120_000);
  expect(panel()).toBeTruthy();
  await act(async () => complete({ path: "/fixture/paper.txt" }));
  await advance(120_000);
  await render(true);
  expect(host.textContent).toContain("paper.txt");
  expect(messages).toHaveBeenCalledOnce();
});

it("后台预览自行关闭后继续回收，不遗留阻塞的计时器", async () => {
  await render(true);
  const video = host.querySelector(".chat-message-content")!.appendChild(document.createElement("video"));
  await render(false);
  await advance(80_000);
  expect(panel()).toBeTruthy();
  await act(async () => { video.remove(); await vi.advanceTimersByTimeAsync(5); });
  expect(panel()).toBeNull();
});

it.each(["附件", "编辑", "提问", "预览", "草稿"])("保护未完成的%s，切回时仍保留原面板和内容", async kind => {
  await render(true);
  const original = panel();
  expect(original).toBeTruthy();
  if (kind === "附件") {
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [new File(["a"], "a.png", { type: "image/png" }), new File(["b"], "b.txt")] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(saveUpload).toHaveBeenCalledTimes(2);
  } else if (kind === "编辑") {
    await act(async () => host.querySelector('[data-icon="edit"]')!.closest("button")!.click());
    await type(".message-edit-input", "未提交编辑");
  } else if (kind === "提问") {
    await act(async () => useAskStore.getState().setAsk({
      requestId: "question", sessionId, allowCustom: true, questions: [{ id: "q", question: "确认吗" }],
    }));
  } else if (kind === "预览") {
    host.querySelector(".chat-message-content")!.appendChild(document.createElement("video"));
  } else {
    await type("textarea.chat-input", "还在输入");
  }
  await render(false);
  await advance(180_000);
  expect(panel()).toBe(original);
  expect(history()).toHaveLength(1);
  await render(true);
  expect(messages).toHaveBeenCalledOnce();
  if (kind === "编辑") expect(host.querySelector<HTMLTextAreaElement>(".message-edit-input")?.value).toBe("未提交编辑");
  if (kind === "草稿") expect(host.querySelector<HTMLTextAreaElement>("textarea.chat-input")?.value).toBe("还在输入");
  if (kind === "提问") expect(host.textContent).toContain("确认吗");
  if (kind === "预览") expect(host.querySelector("video")).toBeTruthy();
  if (kind === "附件") expect(host.querySelector(".input-top-attaches")).toBeTruthy();
});

it("回收后的历史连续为空时显示重试入口，重试成功后正常展示", async () => {
  await render(true);
  await render(false);
  await advance(30_000);
  for (let i = 0; i < 4; i++) messages.mockResolvedValueOnce([]);
  await render(true);
  await advance(2_400);
  const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button');
  expect(retry).toBeTruthy();
  await act(async () => retry!.click());
  expect(host.textContent).toContain("原始问题");
  expect(messages).toHaveBeenCalledTimes(6);
});

it("关闭时清理重试计时与轻量订阅，迟到的请求不再写回", async () => {
  messages.mockResolvedValueOnce([]);
  await render(true);
  await act(async () => root.render(null));
  await advance(120_000);
  expect(messages).toHaveBeenCalledOnce();
  expect(history()).toBeUndefined();
  expect(disconnect).toHaveBeenCalledOnce();
});
