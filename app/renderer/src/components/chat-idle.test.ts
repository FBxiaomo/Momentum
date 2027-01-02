// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceChatPanel } from "./ChatPanel";
import { useTabStore } from "../stores/tab-store";
import { useAskStore } from "../stores/ask-store";
import { useChatStore } from "../stores/chat-store";
import { useSettingsStore } from "../stores/settings-store";
import { EMPTY_REPLY_MESSAGE } from "@shared/empty-reply";
import { describeRequestFailure } from "@shared/api-errors";

const sessionId = "idle-session";
const row = { type: "user", uuid: "entry01", message: { content: "原始问题", timestamp: 1000 } };
const messages = vi.fn(async () => [row]);
const buffered = vi.fn(async () => []);
const saveUpload = vi.fn(async (name: string) => ({ path: "/fixture/" + name }));
const disconnect = vi.fn();
const noop = () => {};
let stream: (event: StreamEvent) => void;
let exit: (event: { runId: string; code: number }) => void;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const render = (active: boolean, onOpenInlineFile?: (path: string, name: string, line?: number) => void) => act(async () => {
  useTabStore.getState().setActiveTab(active ? "chat" : "other");
  root.render(createElement(WorkspaceChatPanel, {
    sessionId, tabId: "chat", projectPath: "/fixture", active, onOpenInlineFile, onOpenFile: onOpenInlineFile,
  }));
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
    onExit: (cb: typeof exit) => { exit = cb; return noop; },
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
    todos: { list: async () => ({ ok: true, data: { todos: [] } }), onChanged: () => noop },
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
  useSettingsStore.setState({ composerPredictions: false });
  useSettingsStore.getState().setPerformanceMode("auto");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each([true, false])("右键记为项目待办，确认前不写入，优先保留选区（选中=%s）", async selected => {
  const add = vi.fn().mockResolvedValue({ ok: true });
  Object.assign(window.electronAPI.todos, { add });
  await render(true);
  await type("textarea.chat-input", "当前会话的草稿");
  const bubble = host.querySelector<HTMLElement>(".msg-bubble-user")!;
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  if (selected) {
    const text = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(text, 2);
    range.setEnd(text, 4);
    selection.addRange(range);
  }
  await act(async () => {
    bubble.dispatchEvent(new MouseEvent("mousedown", { button: 2, bubbles: true }));
    bubble.dispatchEvent(new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }));
  });
  const item = [...host.querySelectorAll<HTMLButtonElement>('[data-context-menu] button')].find(el => el.textContent === "记为项目待办")!;
  await act(async () => item.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="项目待办"]')!;
  const input = dialog.querySelector<HTMLInputElement>('input[aria-label="待办标题"]')!;
  expect(input.value).toBe(selected ? "问题" : "原始问题");
  expect(add).not.toHaveBeenCalled();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "确认后的标题");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => [...dialog.querySelectorAll("button")].find(el => el.textContent === "添加")!.click());
  expect(add).toHaveBeenCalledExactlyOnceWith("/fixture", "确认后的标题", undefined);
  expect(host.querySelector<HTMLTextAreaElement>("textarea.chat-input")!.value).toBe("当前会话的草稿");
});

async function renderDeliveryAnswer(text: string) {
  Object.assign(window.electronAPI.conv, { messages: async () => [
    row, { type: "assistant", uuid: "answer01", message: { content: [{ type: "text", text }], stopReason: "stop" } },
  ] });
  const preview = vi.fn();
  const openChatFileLink = vi.fn().mockResolvedValue({ kind: "opened" });
  Object.assign(window.electronAPI.file, { openChatFileLink });
  await render(true, preview);
  const items = () => [...host.querySelectorAll<HTMLButtonElement>('[data-context-menu] [role="menuitem"]')];
  const rightClick = async (target: Element) => {
    await act(async () => {
      target.dispatchEvent(new MouseEvent("mousedown", { button: 2, bubbles: true }));
      const event = new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
    return items().map(button => button.textContent?.trim());
  };
  const choose = async (label: string) => {
    await act(async () => items().find(button => button.textContent?.trim() === label)!.click());
    expect(items()).toHaveLength(0);
  };
  return { preview, openChatFileLink, rightClick, choose };
}

it("恢复普通对话的 AI 回复后，带空格或行列号的文件链接仍能点击", async () => {
  const { openChatFileLink } = await renderDeliveryAnswer(
    "请看 [报告](docs/年度 报告.md) 和 [源码](/D:/项目/src/main.ts:12:3)。",
  );
  const files = [...host.querySelectorAll<HTMLAnchorElement>(".msg-conclusion a.chat-file-link")];
  expect(files.map(file => file.textContent)).toEqual(["报告", "源码"]);
  expect(files[1]!.dataset.chatFileLine).toBe("12");
  await act(async () => files[0]!.click());
  await act(async () => files[1]!.click());
  expect(openChatFileLink.mock.calls).toEqual([
    ["/fixture", "docs/年度 报告.md", sessionId],
    ["/fixture", "D:/项目/src/main.ts", sessionId],
  ]);
});

it("恢复普通对话的 AI 回复后，裸网址不吞中文正文，空标签链接显示网址", async () => {
  await renderDeliveryAnswer("详情 https://example.test/guide，备用 [](https://example.test/mirror)");
  const answer = host.querySelector(".msg-conclusion")!;
  const urls = [...answer.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')];
  expect(urls.map(a => [a.getAttribute("href"), a.textContent])).toEqual([
    ["https://example.test/guide", "https://example.test/guide"],
    ["https://example.test/mirror", "https://example.test/mirror"],
  ]);
  expect(answer.textContent).toContain("详情 https://example.test/guide，备用 https://example.test/mirror");
});

it("交付清单右键只操作选中的文件，保留行号，正文仍使用消息菜单", async () => {
  const { preview, openChatFileLink, rightClick, choose } = await renderDeliveryAnswer([
    "交付文件：", "",
    "- 首页 [index.html](index.html)",
    "- [**第二个页面**](dist/second%20page.HTM)",
    "- [源码](src/main.ts#L42)",
  ].join("\n"));
  const links = host.querySelectorAll(".msg-conclusion a.chat-file-link");
  expect(links).toHaveLength(3);
  await rightClick(links[0]!);
  const htmlMenu = await rightClick(links[1]!.querySelector("strong")!);
  expect(htmlMenu).toEqual(expect.arrayContaining(["打开文件", "打开所在文件夹", "在浏览器中打开"]));
  for (const label of ["全选", "钉住", "记为项目待办", "从此处创建分支"]) expect(htmlMenu).not.toContain(label);
  expect(openChatFileLink).not.toHaveBeenCalled();
  await choose("在浏览器中打开");
  expect(openChatFileLink).toHaveBeenCalledExactlyOnceWith("/fixture", "dist/second page.HTM", sessionId, "browser");
  await rightClick(links[0]!);
  openChatFileLink.mockResolvedValueOnce({ kind: "revealed" });
  await choose("打开所在文件夹");
  expect(openChatFileLink).toHaveBeenNthCalledWith(2, "/fixture", "index.html", sessionId, "reveal");
  expect(preview).not.toHaveBeenCalled();
  expect(await rightClick(links[2]!)).not.toContain("在浏览器中打开");
  openChatFileLink.mockResolvedValueOnce({ kind: "preview", path: "/fixture/src/main.ts", name: "main.ts" });
  await choose("打开文件");
  expect(openChatFileLink).toHaveBeenNthCalledWith(3, "/fixture", "src/main.ts", sessionId, "open");
  expect(preview).toHaveBeenCalledExactlyOnceWith("/fixture/src/main.ts", "main.ts", 42);
  const proseMenu = await rightClick(links[0]!.closest("li")!);
  expect(proseMenu).toEqual(expect.arrayContaining(["复制", "钉住", "记为项目待办"]));
  expect(proseMenu).not.toContain("打开文件");
  expect(openChatFileLink).toHaveBeenCalledTimes(3);
});

it("交付卡片右键菜单按当前文件的项目相对路径操作", async () => {
  const file = { path: "/fixture/dist/report.html", relative: "dist/report.html", name: "report.html", size: 234 };
  const chatDelivery = vi.fn().mockResolvedValue(file);
  Object.assign(window.electronAPI.file, { chatDelivery });
  const { rightClick, choose, openChatFileLink } = await renderDeliveryAnswer("交付文件：`dist/report.html`");
  const name = host.querySelector('[data-chat-delivery-card] [title="report.html"]')!;
  expect(await rightClick(name)).toContain("在浏览器中打开");
  expect(openChatFileLink).not.toHaveBeenCalled();
  await choose("在浏览器中打开");
  expect(openChatFileLink).toHaveBeenCalledExactlyOnceWith("/fixture", file.relative, sessionId, "browser");
  expect(chatDelivery).toHaveBeenCalledExactlyOnceWith("/fixture", file.relative, "inspect", sessionId);
});

it("空回复只显示一次，点击继续沿用会话，不重发用户原文", async () => {
  const sendMessage = vi.fn().mockResolvedValue({ sessionId, chatId: "resumed" });
  Object.assign(window.electronAPI.agent, { sendMessage });
  await render(true);
  const emit = (event: Partial<StreamEvent>) => stream({ sessionId, ...event } as StreamEvent);
  await act(async () => {
    emit({ type: "turn_start" });
    emit({ type: "message_start" });
    emit({ type: "message", blocks: [], stopReason: "error", partial: false, details: { emptyReply: true } });
    emit({ type: "error", message: EMPTY_REPLY_MESSAGE });
    emit({ type: "turn_end", outcome: "failed" });
  });
  expect(history()!.at(-1)).toMatchObject({ emptyReply: true, turnOutcome: "failed" });
  expect(host.textContent!.split(EMPTY_REPLY_MESSAGE)).toHaveLength(2);
  const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "继续");
  expect(button).toBeTruthy();
  await act(async () => button!.click());
  expect(sendMessage).toHaveBeenCalledOnce();
  expect(sendMessage).toHaveBeenCalledWith("/fixture", "", expect.objectContaining({ sessionId,
    systemPayload: expect.objectContaining({ customType: "momentum_continuation" }) }));
  expect(history()!.filter(m => m.role === "user")).toHaveLength(1);
});

async function completeInBackground() {
  useSettingsStore.setState({ composerPredictions: true });
  const predictNext = vi.fn(async () => "那测试结果怎么样？");
  const predictionUi = vi.fn(async () => {});
  Object.assign(window.electronAPI, { predictNext, predictionUi, cancelPrediction: vi.fn(async () => {}) });
  useTabStore.getState().openTab({ id: "chat", type: "chat", projectId: "project", title: "原会话", sessionId });
  await render(true);
  const runId = "run-prediction";
  const emit = (event: Partial<StreamEvent>) => stream({ sessionId, chatId: runId, ...event } as StreamEvent);
  await act(async () => emit({ type: "turn_start" }));
  await render(false);
  await act(async () => {
    emit({ type: "message_start" });
    emit({ type: "message", blocks: [{ type: "text", text: "修好了，还没测。" }], partial: false, stopReason: "stop" });
    emit({ type: "turn_end", outcome: "completed", details: { predictionId: "turn" } });
    exit({ runId, code: 0 });
  });
  expect(predictNext).toHaveBeenCalledWith(expect.objectContaining({ sessionId, predictionId: "turn" }));
  expect(host.querySelector(".chat-prediction")).toBeNull();
  expect(predictionUi).not.toHaveBeenCalledWith(sessionId, "shown");
  return { predictNext, predictionUi };
}

it("A 等预测期间在 B 输入，仅 B 的草稿发生变化，A 返回后仍可接受原建议", async () => {
  const other = "other-session";
  const exits = new Set<typeof exit>();
  Object.assign(window.electronAPI.agent, {
    onExit: (callback: typeof exit) => { exits.add(callback); return () => exits.delete(callback); },
  });
  let finish!: (text: string) => void;
  const predictNext = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const cancelPrediction = vi.fn(async () => {});
  Object.assign(window.electronAPI, { predictNext, cancelPrediction });
  const save = vi.spyOn(window.electronAPI.composerDrafts!, "save");
  useSettingsStore.setState({ composerPredictions: true });
  const switchTo = (selected: string) => act(async () => {
    useTabStore.getState().setActiveTab(selected);
    root.render([sessionId, other].map(id => createElement("div", { key: id, id },
      createElement(WorkspaceChatPanel, { tabId: id, sessionId: id, projectPath: "/fixture", active: selected === id }))));
  });
  const runId = "active-run";
  const emit = (event: Partial<StreamEvent>) => stream({ sessionId, chatId: runId, ...event } as StreamEvent);
  try {
    await switchTo(sessionId);
    await act(async () => {
      emit({ type: "turn_start" });
      emit({ type: "turn_end", outcome: "completed", details: { predictionId: "turn-a" } });
      for (const callback of exits) callback({ runId, code: 0 });
    });
    expect(predictNext).toHaveBeenCalledOnce();
    await switchTo(other);
    await type("#other-session textarea.chat-input", "B 的草稿");
    await act(async () => finish("A 的建议"));
    expect(host.querySelector(".chat-prediction")).toBeNull();
    expect(save).toHaveBeenCalledWith("session:other-session", "B 的草稿");
    await switchTo(sessionId);
    expect(host.querySelector("#idle-session .chat-prediction")?.textContent).toContain("A 的建议");
    expect(host.querySelector<HTMLTextAreaElement>("#other-session textarea.chat-input")?.value).toBe("B 的草稿");
    expect(save).toHaveBeenCalledOnce();
    expect(cancelPrediction).not.toHaveBeenCalled();
    expect(predictNext).toHaveBeenCalledOnce();
  } finally {
    await act(async () => useChatStore.getState().evictSession(other));
  }
});

it("在别的会话时完成预测，面板回收后切回仍显示同一条建议，不重复请求或写草稿", async () => {
  const { predictNext, predictionUi } = await completeInBackground();
  await act(async () => useTabStore.getState().switchProjectTabs("other"));
  expect(useTabStore.getState().tabs.map(tab => tab.id)).toEqual(["chat"]);
  await advance(30_000);
  expect(panel()).toBeNull();
  await act(async () => useTabStore.getState().switchProjectTabs("third"));
  expect(useTabStore.getState().tabs.map(tab => tab.id)).toEqual(["chat"]);
  await render(true);
  expect(host.querySelector(".chat-prediction")?.textContent).toContain("那测试结果怎么样？");
  expect(host.querySelector<HTMLTextAreaElement>("textarea.chat-input")?.value).toBe("");
  await render(false);
  await render(true);
  expect(host.querySelector(".chat-prediction")).toBeTruthy();
  expect(predictNext).toHaveBeenCalledOnce();
  expect(predictionUi.mock.calls).toEqual([[sessionId, "shown"]]);
});

it("切回会话先显示历史，慢速恢复的模型和草稿决定能否再展示建议", async () => {
  const { predictNext, predictionUi } = await completeInBackground();
  await advance(30_000);
  let restoreModel!: (value: null) => void;
  let restoreDraft!: (value: string) => void;
  vi.spyOn(window.electronAPI.sessionCache, "read").mockImplementationOnce(() => new Promise(resolve => { restoreModel = resolve; }));
  vi.spyOn(window.electronAPI.composerDrafts!, "read").mockImplementationOnce(() => new Promise<string>(resolve => { restoreDraft = resolve; }));
  await render(true);
  expect(host.textContent).toContain("原始问题");
  expect(host.querySelector(".chat-prediction")).toBeNull();
  await act(async () => restoreModel(null));
  expect(host.querySelector(".chat-prediction")).toBeNull();
  await act(async () => restoreDraft("另一边写好的草稿"));
  expect(host.querySelector<HTMLTextAreaElement>("textarea.chat-input")?.value).toBe("另一边写好的草稿");
  expect(host.querySelector(".chat-prediction")).toBeNull();
  expect(predictionUi).not.toHaveBeenCalledWith(sessionId, "shown");
  expect(predictNext).toHaveBeenCalledOnce();
});

it("回收后会话模型已更换，旧建议不会展示或重发", async () => {
  const { predictNext } = await completeInBackground();
  await advance(30_000);
  vi.spyOn(window.electronAPI.sessionCache, "read").mockResolvedValueOnce({
    model: "changed", provider: "other", permissionMode: "standard", updatedAt: Date.now(), contextUsage: null,
  });
  await render(true);
  expect(host.querySelector(".chat-prediction")).toBeNull();
  expect(predictNext).toHaveBeenCalledOnce();
});

it("面板回收时关闭再开启预测，不恢复旧建议", async () => {
  const { predictNext } = await completeInBackground();
  await advance(30_000);
  expect(panel()).toBeNull();
  await act(async () => {
    useSettingsStore.setState({ composerPredictions: false });
    useSettingsStore.setState({ composerPredictions: true });
  });
  await render(true);
  expect(host.querySelector(".chat-prediction")).toBeNull();
  expect(predictNext).toHaveBeenCalledOnce();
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

it("xMo 身份固定在会话底部，主助手消息不再带顶部身份行，滚动区按悬浮输入区留白", async () => {
  messages.mockResolvedValueOnce([
    row,
    { type: "assistant", uuid: "answer01", message: { model: "m", content: [{ type: "text", text: "回答内容" }], stopReason: "stop" } },
  ] as unknown as Array<typeof row>);
  await render(true);
  const identities = host.querySelectorAll(".msg-assistant-identity");
  expect(identities).toHaveLength(1);
  expect(identities[0]!.closest(".chat-live-identity")).toBeTruthy();
  expect(identities[0]!.textContent).toBe("");
  expect(host.querySelector(".chat-live-status")).toBeNull();
  expect(identities[0]!.classList.contains("mint-live")).toBe(false);
  const scroller = host.querySelector<HTMLElement>(".chat-messages")!;
  expect(scroller.style.paddingBottom).toBe("54px");
  expect(scroller.querySelector(".chat-composer-dock")).toBeNull();
  expect(host.querySelector(".chat-composer-dock .input-card")).toBeTruthy();
  const dock = host.querySelector<HTMLElement>(".chat-composer-dock")!;
  expect(dock.parentElement).toBe(scroller.parentElement);
  expect(scroller.nextElementSibling).toBe(dock);
  expect(scroller.classList.contains("min-h-0")).toBe(true);
});

it.each([false,true])("xMo 实时状态从工具流显示具体参数、并行回退、缺参及结束清理（保留开关 %s）", async enabled => {
  const settings = useSettingsStore.getState();
  const original = settings.labsNewUi;
  try {
    await act(async () => settings.setLabsNewUi(enabled));
    await render(true);
    const emit = (event: Partial<StreamEvent>) => act(async () => {
      stream({ sessionId, ...event } as StreamEvent);
    });
    const live = () => host.querySelector<HTMLElement>(".chat-live-status");
    const activeText = () => live()?.querySelector('[data-phase="idle"]')?.textContent;
    await emit({ type: "turn_start" });
    const command = "npm run build";
    await emit({ type: "tool_progress", toolCallId: "command", toolName: "powershell", toolArgs: { command } });
    expect(activeText()).toBe("正在运行命令 npm run build");
    expect(live()?.title).toBe("正在运行命令 npm run build");
    expect(host.querySelector(".chat-live-tail .statusbar")).toBeNull();
    // A progress frame without repeated parameters retains the observed invocation.
    await emit({ type: "tool_progress", toolCallId: "command", toolName: "powershell" });
    expect(activeText()).toBe("正在运行命令 npm run build");
    // 模拟尚未完成的 CSS 过渡，验证反向切回时沿用同一节点，旧回调不会将它卸载。
    const commandLayer = live()!.querySelector('[data-phase="idle"]')!;
    let settle!: () => void;
    const finished = new Promise<void>(resolve => { settle = resolve; });
    Object.defineProperty(commandLayer, "getAnimations", { value: () => [{ finished }] });
    await emit({ type: "tool_progress", toolCallId: "read", toolName: "read", toolArgs: { path: "src/ChatPanel.tsx" } });
    expect(activeText()).toBe("2 项并行 · 正在读取 ChatPanel.tsx");
    expect(live()?.title).toBe("2 项并行 · 正在读取 src/ChatPanel.tsx");
    expect(live()?.querySelector('[data-phase="exit"]')).toBe(commandLayer);
    await emit({ type: "tool_done", toolCallId: "read", toolName: "read" });
    await act(async () => settle());
    expect(live()?.querySelector('[data-phase="idle"]')).toBe(commandLayer);
    expect(activeText()).toBe("正在运行命令 npm run build");
    await emit({ type: "tool_done", toolCallId: "command", toolName: "powershell" });
    expect(activeText()).toBe("正在处理");
    await emit({ type: "tool_progress", toolCallId: "search", toolName: "web_search" });
    expect(activeText()).toBe("正在搜索网页");
    await emit({ type: "tool_progress", toolCallId: "search", toolName: "web_search", toolArgs: { query: "Electron 性能优化" } });
    expect(activeText()).toBe("正在搜索网页 Electron 性能优化");
    await emit({ type: "turn_end", outcome: "completed" });
    await advance(2000);
    expect(live()).toBeNull();
  } finally {
    await act(async () => settings.setLabsNewUi(original));
  }
});

it.each(["full", "lite", "reduce"] as const)("首段只在前台首次显现，追加与切回标签不会重播（%s）", async mode => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: mode === "reduce" && query.includes("reduced-motion") }));
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  useSettingsStore.getState().setPerformanceMode(mode === "lite" ? "lite" : "full");
  const animate = vi.spyOn(HTMLElement.prototype, "animate");
  const reveals = () => animate.mock.contexts.filter(node => node instanceof HTMLElement && node.classList.contains("chat-markdown-part"));
  await render(true);
  const emit = (event: Partial<StreamEvent>) => act(async () => stream({ sessionId, runId: "reveal", ...event } as StreamEvent));
  const prose = (text: string) => emit({ type: "message", partial: true, blocks: [{ type: "text", text }] });
  await emit({ type: "turn_start" });
  await emit({ type: "message_start" });
  await emit({ type: "message", partial: true, blocks: [{ type: "thinking", thinking: "检查源码" }] });
  expect(reveals()).toHaveLength(0);
  await prose("第一段");
  const expected = mode === "full" ? 1 : 0;
  expect(host.querySelector(".chat-markdown-part")?.textContent).toContain("第一段");
  expect(reveals()).toHaveLength(expected);
  await prose("第一段还有后续文字。");
  await prose("第一段还有后续文字。\n\n第二段。");
  await render(false);
  await render(true);
  await emit({ type: "message_start" });
  await prose("同一轮继续。");
  expect(reveals()).toHaveLength(expected);
});

it.each([false,true])("代码视图合并计时与执行过程，折叠时仅在头像旁显示当前命令（保留开关 %s）", async enabled => {
  const settings = useSettingsStore.getState();
  const original = settings.labsNewUi;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
  try {
    await act(async () => settings.setLabsNewUi(enabled));
    await render(true);
    const runId = "execution-summary-run";
    const emit = (event: Partial<StreamEvent>) => stream({ sessionId, runId, ...event } as StreamEvent);
    const command = "Get-ChildItem src";
    await act(async () => {
      emit({ type: "turn_start" });
      emit({ type: "message_start", blocks: [
        { type: "thinking", thinking: "检查源码目录" },
        { type: "tool_use", id: "list-src", name: "powershell", input: { command } },
      ] });
      emit({ type: "tool_progress", toolCallId: "list-src", toolName: "powershell", toolArgs: { command } });
    });
    const summary = host.querySelector<HTMLButtonElement>(".chat-live-tail .execution-turn-time")!;
    expect(summary.textContent).toMatch(/已执行.*2 步/);
    expect(host.querySelectorAll('[role="timer"]')).toHaveLength(1);
    expect(host.querySelector(".chat-live-tail .statusbar")).toBeNull();
    expect(host.textContent!.split(command)).toHaveLength(2);
    expect(host.querySelector(".chat-live-identity")?.textContent).toContain(command);

    const details = document.getElementById(summary.getAttribute("aria-controls")!)!;
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(details.hasAttribute("inert")).toBe(true);
    await act(async () => summary.click());
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    expect(details.hasAttribute("inert")).toBe(false);
    expect(details.textContent).toContain(command);
    await act(async () => summary.click());
    expect(details.hasAttribute("inert")).toBe(true);

    await act(async () => emit({ type: "retry_state", retryPhase: "start" }));
    expect(host.querySelector(".chat-live-tail .statusbar")?.textContent).toMatch(/重试|重连/);
    expect(summary.isConnected).toBe(true);
    await act(async () => emit({ type: "retry_state", retryPhase: "end", retrySuccess: true }));
    expect(host.querySelector(".chat-live-tail .statusbar")).toBeNull();

    await act(async () => {
      emit({ type: "tool_result", toolCallId: "list-src", toolName: "powershell", content: "完成" });
      emit({ type: "tool_done", toolCallId: "list-src", toolName: "powershell" });
      emit({ type: "message_start" });
      emit({ type: "message", partial: true, blocks: [{ type: "text", text: "接下来核对目录结构。" }] });
    });
    const inlineSummary = host.querySelector<HTMLButtonElement>('[data-process-summary="inline"]')!;
    expect(inlineSummary.textContent).toMatch(/执行过程.*2 步/);
    expect(inlineSummary.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".execution-process-group")).toBeNull();
    expect(host.textContent).toContain("接下来核对目录结构。");

    await act(async () => {
      emit({ type: "message", blocks: [{ type: "text", text: "已检查源码目录。" }], stopReason: "stop", durationMs: 1000 });
      emit({ type: "turn_end", outcome: "completed" });
      exit({ runId, code: 0 });
    });
    expect(host.querySelector(".chat-live-tail .execution-turn-time")).toBeNull();
    const completed = host.querySelector<HTMLButtonElement>(".completed-execution [data-compact='true']")!;
    expect(completed.textContent).toMatch(/用时.*2 步/);
    expect(host.textContent).toContain("已检查源码目录。");
    if (completed.getAttribute("aria-expanded") === "true") await act(async () => completed.click());
    await act(async () => completed.click());
    expect(host.querySelector(".execution-transcript")?.textContent).toContain(command);
    await act(async () => completed.click());
  } finally {
    await act(async () => settings.setLabsNewUi(original));
  }
});

it.each([
  ["断网", describeRequestFailure("ECONNRESET", {
    localEndpoint: false, httpStatus: 200, interrupted: true, foldedImages: 0, foldedToolResults: 0, toolBytesSaved: 0,
  }), /部分输出.*回复中断/],
  ["执行失败", "API 请求失败（可能额度用完或供应商不可用）", /请求失败/],
] as const)("%s后默认收起整轮工具，错误卡和重试留在外面", async (_case, message, feedback) => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
  await render(true);
  const runId = "failure-summary-run";
  const emit = (event: Partial<StreamEvent>) => stream({ sessionId, runId, ...event } as StreamEvent);
  await act(async () => {
    emit({ type: "turn_start" });
    emit({ type: "message", stopReason: "toolUse", blocks: [
      { type: "thinking", thinking: "检查目录" },
      { type: "tool_use", id: "first", name: "powershell", input: { command: "Get-ChildItem first" } },
    ] });
    emit({ type: "tool_result", toolCallId: "first", toolName: "powershell", content: "完成" });
    emit({ type: "message_start" });
    emit({ type: "message", partial: true, blocks: [
      { type: "tool_use", id: "second", name: "powershell", input: { command: "Get-ChildItem second" } },
      { type: "text", text: "已收到的回复" },
    ] });
  });
  // 模拟错误帧与结算帧分开到达。
  await act(async () => emit({ type: "error", message }));
  const disclosure = host.querySelector<HTMLButtonElement>(".completed-execution [aria-expanded]")!;
  expect(disclosure.textContent).toContain("失败");
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector(".execution-process-toggle")).toBeNull();
  const retry = [...host.querySelectorAll("button")].find(button => button.textContent === "重试")!;
  const errorCard = retry.parentElement!;
  expect(errorCard.textContent).toMatch(feedback);
  expect(host.textContent).toContain("已收到的回复");

  await act(async () => {
    emit({ type: "turn_end", outcome: "failed" });
    exit({ runId, code: 1 });
  });
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  await act(async () => disclosure.click());
  const transcript = host.querySelector(".execution-transcript")!;
  const group = [...transcript.querySelectorAll<HTMLButtonElement>("button.execution-process-toggle")]
    .find(button => button.textContent?.includes("运行命令 · 2"))!;
  expect(group.getAttribute("aria-expanded")).toBe("false");
  await act(async () => group.click());
  expect(transcript.textContent).toMatch(/Get-ChildItem first.*Get-ChildItem second/s);
  expect(transcript.contains(errorCard)).toBe(false);
  expect(transcript.textContent).not.toContain("已收到的回复");
  await act(async () => disclosure.click());
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector(".execution-transcript")).toBeNull();
  expect(retry.isConnected).toBe(true);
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
