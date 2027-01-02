// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatQueueDraft } from "@shared/chat-message-queue";
import { useSettingsStore } from "../stores/settings-store";
import type { VoiceInputResult } from "@shared/voice-input";
import { ChatInput } from "./ChatInput";
import { uiText } from "../lib/i18n";
import * as voiceCapture from "../lib/voice-capture";

let host: HTMLDivElement;
let root: Root;
let oldApi: typeof window.electronAPI;
const onSend = vi.fn(async (_text: string, accept: () => void) => { accept(); });
const noop = () => {};
const drafts = new Map<string, string>();
const storage = {
  read: vi.fn(async (key: string) => drafts.get(key) ?? ""),
  save: vi.fn(async (key: string, text: string) => {
    if (text) drafts.set(key, text);
    else drafts.delete(key);
  }),
  move: vi.fn(async (from: string, to: string) => {
    if (!drafts.has(to) && drafts.has(from)) {
      drafts.set(to, drafts.get(from)!);
      drafts.delete(from);
    }
    return drafts.get(to) ?? "";
  }),
};

function render(draftKey: string, newConversationDraftKey = "project:one", props: Partial<ComponentProps<typeof ChatInput>> = {}) {
  return act(async () => root.render(createElement(ChatInput, {
    draftKey, newConversationDraftKey, projectPath: "", phase: "idle",
    attaches: [], setAttaches: noop, onSend, onStop: noop, onPaste: noop,
    imgInputRef: { current: null }, docInputRef: { current: null },
    onImgChange: noop, onDocChange: noop, permissionMode: "standard",
    onPermissionModeChange: noop, chatModel: "", onModelChange: noop,
    thinkingLevel: "medium", onThinkingLevelChange: noop, sessionId: draftKey,
    onStatsClick: noop, ...props,
  })));
}

const input = () => host.querySelector("textarea")!;
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input(), text);
  input().dispatchEvent(new Event("input", { bubbles: true }));
});
const enter = (options?: KeyboardEventInit) => act(async () => {
  input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options }));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  oldApi = window.electronAPI;
  Object.assign(window, {
    electronAPI: {
      composerDrafts: storage,
      provider: {},
      todos: { list: async () => ({ ok: true, data: { todos: [] } }), onChanged: () => noop },
    },
  });
  drafts.clear();
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Object.assign(window, { electronAPI: oldApi });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("moves the voice animation with the draft and appends the transcript without sending", async ({ onTestFinished }) => {
  let grant!: (capture: voiceCapture.VoiceCapture) => void;
  let finish!: (result: VoiceInputResult) => void;
  const transcribe = vi.fn(() => new Promise<VoiceInputResult>(resolve => { finish = resolve; }));
  Object.assign(window.electronAPI, { voiceInput: { configured: async () => true, onConfigured: () => noop, transcribe } });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  vi.spyOn(voiceCapture, "startVoiceCapture").mockReturnValueOnce(new Promise(resolve => { grant = resolve; }));
  await render("session:voice");
  const mic = host.querySelector<HTMLButtonElement>(".voice-input-trigger")!;
  const field = host.querySelector(".chat-input-field")!;
  const gap = host.querySelector(".inp-gap")!;
  Object.defineProperty(field, "clientWidth", { value: 580 });
  Object.defineProperty(gap, "clientWidth", { value: 122 });
  // happy-dom 未提供 SVG 的布局宽度，按波形所在容器模拟实际测量。
  if (!("clientWidth" in SVGSVGElement.prototype)) {
    Object.defineProperty(SVGSVGElement.prototype, "clientWidth", {
      configurable: true,
      get(this: SVGSVGElement) { return this.closest(".chat-input-field, .inp-gap")?.clientWidth ?? 18; },
    });
    onTestFinished(() => { Reflect.deleteProperty(SVGSVGElement.prototype, "clientWidth"); });
  }
  const initialPlaceholder = input().placeholder;
  function expectStatus(phase: "permission" | "recording" | "transcribing") {
    const label = uiText(`voiceInput.${phase}`);
    expect(input().placeholder).toBe(initialPlaceholder);
    expect(field.textContent).not.toContain(label);
    const status = document.getElementById(mic.getAttribute("aria-describedby")!);
    expect(status?.matches('.sr-only[role="status"]')).toBe(true);
    expect(status?.textContent).toContain(label);
  }
  function expectWave(target: Element, phase: "recording" | "transcribing") {
    expectStatus(phase);
    expect(host.querySelectorAll(".voice-waveform")).toHaveLength(1);
    const animation = phase === "recording" ? ".voice-live-wave" : ".voice-transcription";
    const svg = target.querySelector(`.voice-waveform[data-phase="${phase}"] ${animation}`);
    expect(Array.from(svg?.querySelectorAll("path") ?? []).some(path => path.getAttribute("d")?.startsWith("M"))).toBe(true);
  }
  expect(host.querySelector(".voice-input-settings")).toBeNull();
  await act(async () => mic.click());
  expectStatus("permission");
  expect(mic.querySelector(".voice-input-progress")).not.toBeNull();
  await act(async () => grant({ level: () => 0.6, stop: async () => new ArrayBuffer(64) }));
  expectWave(field, "recording");
  expect(field.querySelector(".voice-waveform time")).not.toBeNull();
  expect(host.querySelector(".input-top")?.childElementCount).toBe(1);
  await type("开始");
  expectWave(gap, "recording");
  await act(async () => mic.click());
  expectWave(gap, "transcribing");
  expect(transcribe).toHaveBeenCalledOnce();
  expect(input().value).toBe("开始");
  expect(host.querySelector(".chat-input-placeholder, .voice-input-status")).toBeNull();
  await type("");
  expectWave(field, "transcribing");
  await type("转写时修改的草稿");
  expectWave(gap, "transcribing");
  await act(async () => finish({ ok: true, text: "语音补充" }));
  expect(host.querySelector(".voice-waveform")).toBeNull();
  expect(mic.hasAttribute("aria-describedby")).toBe(false);
  expect(transcribe).toHaveBeenCalledOnce();
  expect(onSend).not.toHaveBeenCalled();
  expect(input().placeholder).toBe(initialPlaceholder);
  expect(input().value).toBe("转写时修改的草稿\n语音补充");
  expect(drafts.get("session:voice")).toBe(input().value);
  await enter({ ctrlKey: true, altKey: true });
  expect(onSend).not.toHaveBeenCalled();
  await enter();
  expect(onSend).toHaveBeenCalledExactlyOnceWith("转写时修改的草稿\n语音补充", expect.any(Function));
  expect(mic.closest(".composer-send-group")).not.toBeNull();
  expect(mic.compareDocumentPosition(host.querySelector(".send-btn")!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it("does not parse input history when typing or repainting; navigation loads it once and preserves the draft", async () => {
  const key = "momentum_input_history";
  const original = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify(["上一条"]));
  const arrow = (key: string) => act(async () => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  try {
    await render("session:perf");
    await type("草稿"); await type("草稿编辑");
    await render("session:perf", undefined, { phase: "running" });
    localStorage.setItem(key, JSON.stringify(["导航开始时的记录"]));
    await arrow("ArrowUp");
    expect(input().value).toBe("导航开始时的记录");
    localStorage.setItem(key, JSON.stringify(["另一个窗口写入"]));
    await arrow("ArrowDown");
    expect(input().value).toBe("草稿编辑");
    await arrow("ArrowUp");
    expect(input().value).toBe("导航开始时的记录");
  } finally {
    if (original === null) localStorage.removeItem(key); else localStorage.setItem(key, original);
  }
});

it("restores a remounted composer and isolates sibling or forked sessions and projects", async () => {
  await render("session:source");
  await type("原会话草稿");
  await render("session:fork");
  expect(input().value).toBe("");
  await type("分支草稿");
  await render("project:two", "project:two");
  expect(input().value).toBe("");
  await type("其他项目草稿");
  await act(async () => root.unmount());
  root = createRoot(host);
  await render("session:source");
  expect(input().value).toBe("原会话草稿");
  await render("session:fork");
  expect(input().value).toBe("分支草稿");
  await render("project:two", "project:two");
  expect(input().value).toBe("其他项目草稿");
  expect(storage.move).not.toHaveBeenCalled();
});

it("换行、选区与组词时保留原生光标，单行浏览多行历史后仍能返回草稿", async () => {
  const key = "momentum_input_history";
  const previous = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify(["记录一\n记录二"]));
  try {
    await render("session:edit");
    input().focus();
    await type("第一行\n第二行");
    await pressPredictionKey("ArrowUp");
    expect(input().value).toBe("第一行\n第二行");
    await type("单行草稿");
    input().setSelectionRange(1, 3);
    await pressPredictionKey("ArrowUp");
    expect(input().value).toBe("单行草稿");
    expect([input().selectionStart, input().selectionEnd]).toEqual([1, 3]);
    input().setSelectionRange(4, 4);
    await pressPredictionKey("ArrowUp", { isComposing: true });
    expect(input().value).toBe("单行草稿");
    await pressPredictionKey("ArrowUp");
    expect(input().value).toBe("记录一\n记录二");
    await pressPredictionKey("ArrowDown");
    expect(input().value).toBe("单行草稿");
    expect(document.activeElement).toBe(input());
  } finally {
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  }
});

it("增高、状态反转和删除前项保持输入焦点、选区和余下附件的原节点", async () => {
  const files = ["a", "b"].map(name => ({ name, path: "/files/" + name, kind: "doc" as const }));
  const setAttaches = vi.fn();
  const paint = (phase: "idle" | "running", attaches = files) =>
    render("session:attachments", "project:one", { phase, attaches, setAttaches });
  await paint("idle");
  const area = input();
  area.focus();
  const readHeight = vi.fn(() => 70);
  Object.defineProperty(area, "scrollHeight", { configurable: true, get: readHeight });
  await type("第一行\n第二行");
  expect(readHeight).not.toHaveBeenCalled();
  area.setSelectionRange(1, 3);
  const [first, second] = host.querySelectorAll<HTMLElement>(".composer-attachment");
  const send = host.querySelector(".send-btn");
  await paint("running");
  expect(host.querySelector(".composer-attachment")).toBe(first);
  await paint("idle");
  const remove = first!.querySelector("button")!;
  const down = new MouseEvent("mousedown", { cancelable: true, bubbles: true });
  remove.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  await act(async () => remove.click());
  const remaining = setAttaches.mock.calls[0]![0](files);
  expect(remaining).toEqual(files.slice(1));
  await paint("running", remaining);
  expect(host.querySelector(".composer-attachment")).toBe(second);
  expect(host.querySelector(".send-btn")).toBe(send);
  expect(input()).toBe(area);
  expect(document.activeElement).toBe(area);
  expect([area.selectionStart, area.selectionEnd]).toEqual([1, 3]);
});

it("clears accepted text for Enter and clicks, and preserves rejected text", async () => {
  await render("session:one");
  await type("第一条");
  onSend.mockImplementationOnce(async () => {});
  await enter();
  expect(input().value).toBe("第一条");
  expect(drafts.get("session:one")).toBe("第一条");

  await enter();
  expect(onSend).toHaveBeenLastCalledWith("第一条", expect.any(Function));
  expect(input().value).toBe("");
  expect(drafts.has("session:one")).toBe(false);

  await type("第二条");
  await act(async () => host.querySelector<HTMLButtonElement>(".send-btn")!.click());
  expect(onSend).toHaveBeenLastCalledWith("第二条", expect.any(Function));
  expect(input().value).toBe("");
  expect(drafts.has("session:one")).toBe(false);
});

it("keeps text typed during a pending send and moves it when the first session is bound", async () => {
  await render("project:one");
  await type("首条消息");
  let accept!: () => void;
  let finish!: () => void;
  onSend.mockImplementationOnce((_text, onAccepted) => new Promise<void>(resolve => {
    accept = onAccepted;
    finish = resolve;
  }));
  await enter();
  await type("还没发送的下一条");
  await act(async () => { accept(); finish(); });
  await render("session:one");
  expect(storage.move).toHaveBeenCalledWith("project:one", "session:one");
  expect(input().value).toBe("还没发送的下一条");
  expect(drafts.get("session:one")).toBe("还没发送的下一条");
  expect(drafts.has("project:one")).toBe(false);
});

it("ignores a late restore after the user starts typing", async () => {
  let restore!: (text: string) => void;
  storage.read.mockImplementationOnce(() => new Promise(resolve => { restore = resolve; }));
  await render("session:one");
  await type("正在输入");
  await act(async () => restore("磁盘上的旧文本"));
  expect(input().value).toBe("正在输入");
  expect(drafts.get("session:one")).toBe("正在输入");
});

it("keeps one button for sending, stopping and interrupting, and rests while awaiting an answer", async () => {
  const onStop = vi.fn();
  const update = (busy: boolean, waiting = false) => render("session:one", "project:one", { phase: busy ? "running" : "idle", waiting, onStop });
  await update(false);
  const button = host.querySelector<HTMLButtonElement>(".send-btn")!;
  const glyph = button.querySelector(".send-morph");
  expect(glyph).not.toBeNull();
  expect(button.disabled).toBe(true);
  await type("开始");
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  await update(true);
  expect(button.dataset.running).toBe("true");
  expect(button.title).toBe(uiText("ui.AgentBar.stop"));
  expect(button.dataset.stopHover).toBe("false");
  await act(async () => { button.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })); });
  expect(button.dataset.stopHover).toBe("true");
  await type("补充");
  expect(button.dataset.stopHover).toBe("false");
  expect(button.title).toBe(uiText("ui.ChatInput.queueSend"));
  expect(button.dataset.running).toBe("false");
  await type("");
  await update(true, true);
  expect(button.classList.contains("is-stop")).toBe(true);
  expect(button.dataset.running).toBe("false");
  await act(async () => button.click());
  expect(onStop).toHaveBeenCalledOnce();
  await update(false);
  expect(button.disabled).toBe(true);
  expect(host.querySelector(".send-morph")).toBe(glyph);
});

it("uses the same submission handler for Enter and the send button while busy", async () => {
  await render("session:one", "project:one", { phase: "running", hasMessages: true });
  expect(input().placeholder).toBe(uiText("ui.ChatInput.placeholderBusy"));

  await type("留到下一轮");
  onSend.mockImplementationOnce(async () => {});
  await enter();
  expect(onSend).toHaveBeenCalledExactlyOnceWith("留到下一轮", expect.any(Function));
  expect(input().value).toBe("留到下一轮");

  await enter();
  expect(onSend).toHaveBeenCalledTimes(2);
  expect(input().value).toBe("");

  await type("点击加入队列");
  await act(async () => host.querySelector<HTMLButtonElement>(".send-btn")!.click());
  expect(onSend).toHaveBeenLastCalledWith("点击加入队列", expect.any(Function));
  expect(onSend).toHaveBeenCalledTimes(3);
});

it("switches placeholder text by session state (new vs follow-up vs busy)", async () => {
  await render("session:empty", "project:one", { phase: "idle", hasMessages: false });
  expect(input().placeholder).toBe(uiText("ui.ChatInput.instructionPlaceholder"));

  await render("session:followup", "project:one", { phase: "idle", hasMessages: true });
  expect(input().placeholder).toBe(uiText("ui.ChatInput.placeholderFollowup"));
});

it("restores an edited queue entry and its attachments without overwriting the current draft", async () => {
  const attachment = { name: "notes.txt", path: "/files/notes.txt", kind: "doc" as const };
  const setAttaches = vi.fn();
  const restoreQueuedDraft: { current: ((draft: ChatQueueDraft) => void) | null } = { current: null };
  await render("session:one", "project:one", { restoreQueuedDraft, setAttaches });
  await type("保留当前草稿");
  await act(async () => restoreQueuedDraft.current?.({ text: "撤回的文字", attaches: [attachment] }));
  expect(input().value).toBe("保留当前草稿\n\n撤回的文字");
  expect(drafts.get("session:one")).toBe(input().value);
  expect(setAttaches.mock.calls[0]![0]([])).toEqual([attachment]);
});

const pressPredictionKey = (key: string, options: KeyboardEventInit = {}) => act(async () => {
  input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
});
const showPrediction = async () => {
  Object.assign(window.electronAPI, { predictNext: vi.fn(async () => "再检查一下"), cancelPrediction: vi.fn(async () => {}) });
  await render("session:one", "project:one", { predictionId: "turn" });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
};

it("prevents accepting hidden predictions while recording or transcribing and restores them on Escape", async () => {
  const cancel = vi.fn(async () => {});
  Object.assign(window.electronAPI, { voiceInput: {
    configured: async () => true, onConfigured: () => noop, cancel,
    transcribe: () => new Promise<VoiceInputResult>(() => {}),
  } });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  vi.spyOn(voiceCapture, "startVoiceCapture").mockResolvedValueOnce({ level: () => 0.3, stop: async () => new ArrayBuffer(64) });
  await showPrediction();
  const mic = host.querySelector<HTMLButtonElement>(".voice-input-trigger")!;
  expect(host.querySelector(".chat-prediction")).not.toBeNull();
  for (const phase of ["recording", "transcribing"]) {
    await act(async () => mic.click());
    expect(mic.dataset.phase).toBe(phase);
    expect(host.querySelector(".chat-prediction")).toBeNull();
    await pressPredictionKey("Tab");
    expect(input().value).toBe("");
  }
  await pressPredictionKey("Escape");
  expect(cancel).toHaveBeenCalledOnce();
  expect(host.querySelector(".chat-prediction")).not.toBeNull();
  await pressPredictionKey("Tab");
  expect(input().value).toBe("再检查一下");
  expect(onSend).not.toHaveBeenCalled();
});

it("keeps a suggestion out of drafts and Enter until accepted with Tab", async () => {
  await showPrediction();
  expect(host.querySelector(".chat-prediction")?.textContent).toContain("再检查一下");
  expect(input().value).toBe("");
  await enter();
  expect(onSend).not.toHaveBeenCalled();
  expect(storage.save).not.toHaveBeenCalled();
  await pressPredictionKey("Tab", { shiftKey: true });
  expect(input().value).toBe("");
  await pressPredictionKey("Tab");
  expect(input().value).toBe("再检查一下");
  expect(onSend).not.toHaveBeenCalled();
  await type("再检查一下测试");
  await enter();
  expect(onSend.mock.calls[0]?.[0]).toBe("再检查一下测试");
});

it("dismisses without taking over IME or resurrecting on empty input", async () => {
  await showPrediction();
  await pressPredictionKey("Tab", { isComposing: true });
  expect(input().value).toBe("");
  await pressPredictionKey("Escape");
  expect(host.querySelector(".chat-prediction")).toBeNull();
  await type("自己的内容");
  await type("");
  expect(host.querySelector(".chat-prediction")).toBeNull();
  expect(window.electronAPI.predictNext).toHaveBeenCalledOnce();
});

it("多行预测首次显示后切回不重播，Tab 直接复用原焦点和原生输入框", async () => {
  const suggestion = "核对输入高度\n并保留光标";
  const incoming: HTMLElement[] = [];
  vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".chat-prediction")) incoming.push(this);
    return new Animation();
  });
  Object.assign(window.electronAPI, { predictNext: vi.fn(async () => suggestion) });
  const paint = (active: boolean) => render("session:predict", "project:one", { predictionId: "turn", active });
  await paint(true);
  const area = input();
  expect(incoming).toHaveLength(1);
  await paint(false);
  await paint(true);
  expect(host.querySelector(".chat-prediction")?.textContent).toContain(suggestion);
  expect(incoming).toHaveLength(1);
  area.focus();
  await pressPredictionKey("Tab");
  expect(host.querySelector(".chat-prediction")).toBeNull();
  expect(area.value).toBe(suggestion);
  expect(document.activeElement).toBe(area);
  expect(onSend).not.toHaveBeenCalled();
});

it("切换标签和应用不中断在途预测，返回时才展示一次，忽略后不再出现", async () => {
  let finish!: (text: string) => void;
  const predictNext = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const cancelPrediction = vi.fn(async () => {});
  const predictionUi = vi.fn(async () => {});
  Object.assign(window.electronAPI, { predictNext, cancelPrediction, predictionUi });
  let hidden = false;
  const visibility = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const show = (active: boolean) => render("session:one", "project:one", { predictionId: "turn", active });
  try {
    await show(true);
    expect(predictNext).toHaveBeenCalledOnce();
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await show(false);
    await act(async () => finish("那接下来呢？"));
    await show(true);
    expect(host.querySelector(".chat-prediction")).toBeNull();
    expect(predictionUi).not.toHaveBeenCalled();
    await act(async () => {
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(host.querySelector(".chat-prediction")?.textContent).toContain("那接下来呢？");
    await show(false);
    expect(host.querySelector(".chat-prediction")).toBeNull();
    await show(true);
    expect(host.querySelector(".chat-prediction")).not.toBeNull();
    expect(predictionUi.mock.calls).toEqual([["session:one", "shown"]]);
    await pressPredictionKey("Escape");
    await show(false);
    await show(true);
    expect(host.querySelector(".chat-prediction")).toBeNull();
    expect(cancelPrediction).not.toHaveBeenCalled();
    expect(predictNext).toHaveBeenCalledOnce();
    expect(storage.save).not.toHaveBeenCalled();
  } finally {
    visibility.mockRestore();
  }
});

it("等待后台草稿读取完成，已有输入时不申请预测", async () => {
  let finish!: (text: string) => void;
  storage.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const predictNext = vi.fn(async () => "不应该出现");
  Object.assign(window.electronAPI, { predictNext });
  await render("session:one", "project:one", { predictionId: "turn", active: false });
  expect(predictNext).not.toHaveBeenCalled();
  await act(async () => finish("我在写"));
  await render("session:one", "project:one", { predictionId: "turn" });
  expect(input().value).toBe("我在写");
  expect(host.querySelector(".chat-prediction")).toBeNull();
  expect(predictNext).not.toHaveBeenCalled();
});

it("草稿读取失败时先跳过，之后本人输入并发送成功可正常预测下一轮", async () => {
  storage.read.mockRejectedValueOnce(new Error("读取失败"));
  const predictNext = vi.fn(async () => "那接下来呢？");
  Object.assign(window.electronAPI, { predictNext });
  await render("session:one", "project:one", { predictionId: "turn" });
  expect(predictNext).not.toHaveBeenCalled();
  await type("自己写");
  await enter();
  expect(input().value).toBe("");
  await render("session:one", "project:one", { predictionId: "next" });
  expect(predictNext).toHaveBeenCalledOnce();
  expect(host.querySelector(".chat-prediction")?.textContent).toContain("那接下来呢？");
});

it("cancels the pending request on input and ignores its late reply across sessions", async () => {
  let finish!: (text: string) => void;
  const predictNext = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const cancelPrediction = vi.fn(async () => {});
  Object.assign(window.electronAPI, { predictNext, cancelPrediction });
  await render("session:one", "project:one", { predictionId: "turn" });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
  await type("自己写");
  expect(cancelPrediction).toHaveBeenCalledOnce();
  await render("session:two");
  await act(async () => finish("旧会话"));
  expect(host.querySelector(".chat-prediction")).toBeNull();
  expect(input().value).toBe("");
});

it("模型切换后不再展示上一模型的候选，也不向新模型重发本轮预测", async () => {
  await showPrediction();
  expect(host.querySelector(".chat-prediction")).not.toBeNull();
  await render("session:one", "project:one", { predictionId: "turn", chatModel: "another" });
  expect(host.querySelector(".chat-prediction")).toBeNull();
  await render("session:one", "project:one", { predictionId: "turn" });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
  expect(host.querySelector(".chat-prediction")).toBeNull();
  expect(window.electronAPI.predictNext).toHaveBeenCalledOnce();
});

it("输入法组词开始时撤销建议，组词期间的回车不发送", async () => {
  await showPrediction();
  await act(async () => { input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
  expect(host.querySelector(".chat-prediction")).toBeNull();
  await type("中文");
  await enter();
  expect(onSend).not.toHaveBeenCalled();
  await act(async () => { input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })); });
  await enter();
  expect(onSend.mock.calls[0]?.[0]).toBe("中文");
});

it("切换独立预测服务商后清除旧候选，下一轮才按新配置请求", async () => {
  const previous = useSettingsStore.getState().composerPredictionModel;
  try {
    await showPrediction();
    expect(host.querySelector(".chat-prediction")).not.toBeNull();
    await act(async () => useSettingsStore.setState({ composerPredictionModel: {
      mode: "fixed", target: { provider: "another", model: "small" },
    } }));
    expect(host.querySelector(".chat-prediction")).toBeNull();
    await pressPredictionKey("Tab");
    expect(input().value).toBe("");
    await render("session:one", "project:one", { predictionId: "next" });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    expect(window.electronAPI.predictNext).toHaveBeenCalledTimes(2);
    expect(window.electronAPI.predictNext).toHaveBeenLastCalledWith(expect.objectContaining({
      modelKey: JSON.stringify(["another", "small"]), predictionId: "next",
    }));
  } finally {
    await act(async () => useSettingsStore.setState({ composerPredictionModel: previous }));
  }
});

it("带入单条待办会等待草稿恢复，保留原文和附件，运行中也不发送或加入队列", async () => {
  let restore!: (text: string) => void;
  storage.read.mockImplementationOnce(() => new Promise(resolve => { restore = resolve; }));
  const item = { id: 7, title: "改进搜索", note: "保留旧索引", status: "open", createdAt: 1, doneAt: null };
  const toggle = vi.fn();
  Object.assign(window.electronAPI.todos, { list: async () => ({ ok: true, data: { todos: [item, { ...item, id: 8, title: "其他项" }] } }), toggle });
  const setAttaches = vi.fn();
  await render("session:todo", "project:one", {
    projectPath: "/project", phase: "running", setAttaches,
    attaches: [{ name: "one.txt", path: "/one.txt", kind: "doc" }],
  });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="项目待办"]')!.click());
  const insert = () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="带入对话"]')!;
  expect(insert().textContent).toBe("");
  expect(insert().querySelector("svg")).not.toBeNull();
  expect(insert().disabled).toBe(true);
  await act(async () => insert().click());
  expect(storage.save).not.toHaveBeenCalled();
  await act(async () => restore("原有草稿 "));
  expect(input().value).toBe("原有草稿 ");
  vi.useFakeTimers();
  try {
    act(() => { insert().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("带入对话");
  } finally {
    vi.useRealTimers();
  }
  await act(async () => insert().click());
  expect(input().value).toBe("原有草稿 \n\n改进搜索\n\n保留旧索引");
  expect(drafts.get("session:todo")).toBe(input().value);
  expect(document.activeElement).toBe(input());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(setAttaches).not.toHaveBeenCalled();
  expect(toggle).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
});
