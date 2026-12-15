// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatInput } from "./ChatInput";
import { uiText } from "../lib/i18n";
import { useDelegationStore } from "../stores/delegation-store";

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
    draftKey, newConversationDraftKey, projectPath: "", busy: false,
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
const enter = () => act(async () => {
  input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  oldApi = window.electronAPI;
  Object.assign(window, {
    electronAPI: {
      composerDrafts: storage,
      provider: {},
      todos: { list: async () => ({ ok: true, data: [] }), onChanged: () => noop },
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
});

it("shows the composer accent only for a foreground reply, independently of background tasks", async () => {
  const state = useDelegationStore.getState();
  state.setAgentTasks([{ delegationId: "d", index: 0, title: "Review", sessionId: "session:one" }]);
  try {
    await render("session:one");
    const glow = host.querySelector<HTMLElement>(".composer-glow")!;
    expect(host.querySelector(".subagent-trigger")).not.toBeNull();
    expect(glow.dataset.active).toBe("false");
    await render("session:one", undefined, { busy: true });
    expect(glow.dataset.active).toBe("true");
    await render("session:one", undefined, { busy: true, active: false });
    expect(glow.dataset.active).toBe("false");
  } finally {
    await act(async () => state.reset());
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
  const update = (busy: boolean, waiting = false) => render("session:one", "project:one", { busy, waiting, onStop });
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
  expect(button.title).toBe(uiText("ui.ChatInput.sendNow"));
  expect(button.dataset.running).toBe("false");
  await type("");
  await update(true, true);
  expect(button.classList.contains("is-stop")).toBe(true);
  expect(button.dataset.running).toBe("false");
  expect(host.querySelector<HTMLElement>(".composer-glow")?.dataset.active).toBe("false");
  await act(async () => button.click());
  expect(onStop).toHaveBeenCalledOnce();
  await update(false);
  expect(button.disabled).toBe(true);
  expect(host.querySelector(".send-morph")).toBe(glyph);
});

it("queues on Enter by default when busy and sends immediately only on manual send button click", async () => {
  const onQueue = vi.fn(async (_text: string, accept: () => void) => { accept(); });
  await render("session:one", "project:one", { busy: true, hasMessages: true, onQueue });
  expect(input().placeholder).toBe(uiText("ui.ChatInput.placeholderBusy"));
  expect(host.querySelector(".chat-queue-submit")).toBeNull();

  await type("留到下一轮");
  onQueue.mockImplementationOnce(async () => {});
  await enter();
  expect(onQueue).toHaveBeenCalledExactlyOnceWith("留到下一轮", expect.any(Function));
  expect(input().value).toBe("留到下一轮");

  await enter();
  expect(onQueue).toHaveBeenCalledTimes(2);
  expect(input().value).toBe("");
  expect(onSend).not.toHaveBeenCalled();

  await type("现在发送");
  await act(async () => host.querySelector<HTMLButtonElement>(".send-btn")!.click());
  expect(onSend).toHaveBeenCalledExactlyOnceWith("现在发送", expect.any(Function));
  expect(onQueue).toHaveBeenCalledTimes(2);
});

it("switches placeholder text by session state (new vs follow-up vs busy)", async () => {
  await render("session:empty", "project:one", { busy: false, hasMessages: false });
  expect(input().placeholder).toBe(uiText("ui.ChatInput.instructionPlaceholder"));

  await render("session:followup", "project:one", { busy: false, hasMessages: true });
  expect(input().placeholder).toBe(uiText("ui.ChatInput.placeholderFollowup"));
});

it("restores an edited queue entry and its attachments without overwriting the current draft", async () => {
  const attachment = { name: "notes.txt", path: "/files/notes.txt", kind: "doc" as const };
  const onQueueAction = vi.fn(async (_id, action) => action === "edit" ? { text: "撤回的文字", attaches: [attachment] } : true);
  const setAttaches = vi.fn();
  await render("session:one", "project:one", {
    queueItems: [{ id: "item-id", text: "撤回的文字", filenames: [attachment.name] }],
    onQueueAction, setAttaches,
  });
  await type("保留当前草稿");
  const action = (key: string) => act(async () => {
    Array.from(host.querySelectorAll<HTMLButtonElement>(".chat-queued-actions button"))
      .find(button => button.getAttribute("aria-label") === uiText(key))!.click();
  });
  await action("ui.ChatInput.queueEdit");
  expect(onQueueAction).toHaveBeenCalledWith("item-id", "edit");
  expect(input().value).toBe("保留当前草稿\n\n撤回的文字");
  expect(drafts.get("session:one")).toBe(input().value);
  expect(setAttaches.mock.calls[0]![0]([])).toEqual([attachment]);
  await action("ui.ChatInput.queueGuide");
  await action("ui.ChatInput.queueDelete");
  expect(onQueueAction.mock.calls).toEqual([["item-id", "edit"], ["item-id", "guide"], ["item-id", "delete"]]);
});
