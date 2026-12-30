// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ChatQueueSnapshot, ChatQueueSubmission } from "@shared/chat-message-queue";
import { uiText } from "../lib/i18n";
import { useChatStore } from "../stores/chat-store";
import { useSettingsStore } from "../stores/settings-store";
import { useTabStore } from "../stores/tab-store";
import { ChatPanel } from "./ChatPanel";
import { ToastHost } from "./ui/Toast";



it.each(["queue", "continue", "switch settled", "cross provider", "late run events", "resume tool", "resume in background", "stop before dispatch", "resume task", "new message", "switch tabs", "reload", "restart", "switch failure", "task checkpoint", "draft model switch", "mobile thinking", "mobile then desktop thinking", "mobile model receipt", "legacy readonly", "legacy restricted", "legacy sandbox", "read-only default Windows", "read-only default Linux"] as const)(
  "keeps the chat timeline consistent on %s", async scenario => {
  const sessionId = "queued-timeline-session";
  const chatId = "queued-timeline-chat";
  const baseTime = Date.now();
  const noOp = () => {};
  let exit!: (event: { runId: string; code: number }) => void;
  let stream!: (event: StreamEvent) => void;
  let queueSnapshot!: (snapshot: ChatQueueSnapshot) => void;
  let acceptQueue!: (accepted: boolean) => void;
  const queued: ChatQueueSnapshot["items"] = [];
  const queueMessage = vi.fn((_sessionId: string, draft: ChatQueueSubmission, id: string) => {
    queued.push({ id, text: draft.text, filenames: [] });
    return new Promise<boolean>(resolve => { acceptQueue = resolve; });
  });
  const steer = vi.fn();
  const sendMessage = vi.fn(async (..._args: unknown[]) => ({ chatId, sessionId }));
  let stopped!: () => void;
  const abort = vi.fn(() => new Promise(resolve => {
    stopped = () => resolve({ rewound: false, resumable: true });
  }));
  const setModel = vi.fn(async () => {});
  const checkpoint = "baadf00d-1234-1234-1234-aaaaaaaaaaaa";
  const oldPrompt = `请调用 task，参数 resumeId 为 ${checkpoint}，先核对已完成内容，继续未完成的阶段。`;
  const taskRecovery = scenario === "task checkpoint";
  let reloaded = false;
  const withSteps = scenario === "resume tool";
  const timelineChange = scenario === "continue" || withSteps ? {
    id: "resume-switch",
    from: { model: "a", name: "Model A", thinkingLevel: "medium" },
    to: { model: "b", name: "Model B", thinkingLevel: "high" },
  } : undefined;
  let checkpointAvailable = taskRecovery || scenario === "resume task";
  const crossProvider = scenario === "cross provider";
  const targetProvider = crossProvider ? "other" : "provider";
  const settled = scenario === "switch settled" || crossProvider || scenario === "late run events";
  const mobile = scenario.startsWith("mobile ");
  const legacyMode = scenario.startsWith("legacy ") ? scenario.slice(7) : undefined;
  const readOnlyDefault = scenario.startsWith("read-only default");
  const saveSetting = vi.fn();
  let restorePermission!: () => void;
  const reading = legacyMode ? new Promise(resolve => { restorePermission = () => resolve({ permissionMode: legacyMode }); }) : null;
  const initialSend = mobile || readOnlyDefault || !!legacyMode || scenario === "continue" || scenario === "restart" || scenario === "draft model switch" || settled;
  const initialEntry = { type: "user", uuid: "first", message: { content: "Initial prompt", timestamp: baseTime + 1 } };
  let restartHistory: Array<{ type: string; uuid?: string; message: unknown; hidden?: boolean }> | undefined;
  let modelChanged!: (event: { sessionId: string; provider: string; model: string }) => void;
  let levelChanged!: (event: { sessionId: string; level: string; available: string[] }) => void;
  let remoteChanged: ((event: { sessionId: string; thinkingLevel?: string; model?: string; provider?: string; revision: number }) => void) | undefined;
  const levels = ["low", "medium", "high"];
  let storedLevel = "low";
  const readCache = vi.fn(async () => mobile
    ? { permissionMode: "standard", thinkingLevel: storedLevel, updatedAt: baseTime + 5, contextUsage: null,
        ...(scenario === "mobile model receipt" && storedLevel === "high" ? { provider: "other", model: "b" } : {}) }
    : null);
  let usageChanged!: (event: { chatId: string; percentage: number; maxTokens: number }) => void;
  const writeCache = vi.fn(async (_sid: string, _data: unknown) => {});
  const agent = new Proxy({
    onModelChanged: (callback: typeof modelChanged) => { modelChanged = callback; return noOp; },
    onRemoteSettingsChanged: (callback: typeof remoteChanged) => { remoteChanged = callback; return noOp; },
    onThinkingLevelChanged: (callback: typeof levelChanged) => { levelChanged = callback; return noOp; },
    onContextUsage: (callback: typeof usageChanged) => { usageChanged = callback; return noOp; },
    onExit: (callback: typeof exit) => { exit = callback; return noOp; },
    onStream: (callback: typeof stream) => { stream = callback; return noOp; },
    onChatQueue: (callback: typeof queueSnapshot) => { queueSnapshot = callback; return noOp; },
    busyState: async () => ({ busy: !taskRecovery && !initialSend, running: !taskRecovery && !initialSend, compacting: false, pendingAsks: [], chatId }),
    getBufferedStream: async () => [],
    getDelegations: async () => [],
    getThinkingLevels: async () => null,
    getModelThinkingSupport: async () => mobile ? levels : null,
    getModelInfo: async () => null,
    contextImageStats: async () => ({ ok: true, encodedBytes: 0 }),
    readChatQueue: async () => [],
    queueMessage, steer, sendMessage, setModel, abort,
  }, {
    get: (target, key: string) => Reflect.get(target, key) ?? (key.startsWith("on") ? () => noOp : undefined),
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const matchMedia = window.matchMedia.bind(window);
  const motion = vi.spyOn(window, "matchMedia").mockImplementation(query => {
    const media = matchMedia(query);
    if (query === "(prefers-reduced-motion: reduce)") Object.defineProperty(media, "matches", { value: true });
    return media;
  });
  vi.stubGlobal("electronAPI", {
    platform: legacyMode === "restricted" || scenario === "read-only default Linux" ? "linux" : legacyMode === "sandbox" ? "darwin" : "win32", agent,
    settings: { set: saveSetting },
    project: { hasGit: async () => false, interrupted: async () => checkpointAvailable ? [{ id: checkpoint, updated: Date.now(), title: "Checkpoint task", phase: "build" }] : [] },
    provider: {},
    sessionCache: { read: legacyMode ? async () => reading : readCache, write: writeCache },
    conv: { messages: async () => restartHistory ?? (reloaded ? [
      { type: "user", message: { content: "Initial prompt", timestamp: baseTime + 1 } },
      { type: "assistant", uuid: "old", message: { model: "a", content: withSteps
        ? [{ type: "thinking", thinking: "Before stop" }, { type: "tool_use", id: "read1", name: "read", input: { path: "demo.ts" } }]
        : [{ type: "text", text: "我先检查" }], stopReason: "aborted" } },
      { type: "modelChange", message: { change: timelineChange, timestamp: baseTime + 3 } },
      { type: "user", message: { content: "hidden instruction", details: { synthetic: true } } },
      { type: "user", message: { content: oldPrompt, hidden: true } },
      ...(withSteps ? [{ type: "assistant", uuid: "tool", message: { model: "b", continuationOfTurnId: "old", stopReason: "toolUse",
        content: [{ type: "thinking", thinking: "After continue" }, { type: "tool_use", id: "todo2", name: "todo_write", input: {} }],
      } }] : []),
      { type: "assistant", uuid: "new", message: { model: "b", content: [{ type: "text", text: "一下结果。" }], continuationOfTurnId: withSteps ? undefined : "old", stopReason: "stop" } },
    ] : initialSend ? [] : [
      { type: "user", message: { content: "Initial prompt", timestamp: baseTime + 1 } },
      ...(taskRecovery ? [{ type: "user", message: { content: [{ type: "text", text: oldPrompt }], timestamp: baseTime + 2 } }] : []),
    ]) },
    composerDrafts: { read: async () => "", save: async () => {} },
    todos: { list: async () => ({ ok: true, data: [] }), onChanged: () => noOp },
  });
  const settings = useSettingsStore.getState();
  useSettingsStore.setState({
    model: "a", chatThinkingLevel: "medium",
    chatPermissionMode: readOnlyDefault ? "readonly" : "standard",
    availableModels: ["a", "b"],
    modelLabels: { a: "Model A", b: "Model B" },
    apiProviders: { current: "provider", configs: {
      other: { id: "other", name: "Other", presetId: "custom", model: "b", models: ["b"], apiKey: "", createdAt: 1 },
      provider: { id: "provider", name: "Provider", presetId: "custom", model: "a", models: ["a", "b"], apiKey: "", createdAt: 1 },
    } },
  });
  // Supply only the missing geometry. TanStack computes row keys, offsets and range.
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("chat-messages") ? 800 : 100;
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let sequence = 0;
  const emit = (event: Omit<StreamEvent, "sessionId" | "chatId" | "runId" | "seq">) =>
    stream({ ...event, sessionId, chatId, runId: chatId, seq: ++sequence });
  const message = (text: string, timestamp: number) => emit({ type: "message", timestamp: baseTime + timestamp, blocks: [{ type: "text", text }] });
  const bubble = (text: string) => [...host.querySelectorAll(".msg-bubble-user")].find(el => el.textContent === text);
  const status = (text: string) => bubble(text)?.parentElement?.querySelector('[role="status"]')?.textContent;
  const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
  const type = (text: string) => act(async () => {
    const input = host.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  try {
    await act(async () => root.render(createElement(Fragment, null,
      createElement(ChatPanel, { projectPath: "D:\\example", projectId: "example", sessionId }), createElement(ToastHost))));
    if (readOnlyDefault) {
      expect(host.querySelector(".permission-mode-trigger")?.textContent).toBe(uiText("permission.legacyReadOnly"));
      await click(".permission-mode-trigger");
      await click('[data-permission-mode="standard"]');
      expect(useSettingsStore.getState().chatPermissionMode).toBe("readonly");
      expect(saveSetting).not.toHaveBeenCalledWith("chatPermissionMode", expect.anything());
      expect(writeCache).toHaveBeenCalledWith(sessionId, { permissionMode: "standard" });
      await type("Explicitly switched this session");
      await click(".composer-send-group .send-btn");
      expect(sendMessage.mock.calls[0]?.[2]).toMatchObject({ permissionMode: "standard" });
      return;
    }
    if (legacyMode) {
      await type("Review this file");
      await click(".composer-send-group .send-btn");
      expect(sendMessage).not.toHaveBeenCalled();
      await act(async () => restorePermission());
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(sendMessage.mock.calls[0]?.[2]).toMatchObject({ permissionMode: "readonly" });
      expect(host.querySelector(".permission-mode-trigger")?.textContent).toBe(uiText("permission.legacyReadOnly"));
      expect(writeCache).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({ permissionMode: "standard" }));
      return;
    }
    if (mobile) {
      const receive = (sid: string) => remoteChanged?.({ sessionId: sid, thinkingLevel: "high", revision: baseTime + 5 });
      await click(".model-thinking-trigger");
      const slider = () => document.querySelector('[role="slider"]')!;
      expect(slider().getAttribute("aria-valuenow")).toBe("0");
      for (const key of ["ArrowRight", "Home"]) {
        await act(async () => { slider().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
      }
      expect(writeCache).toHaveBeenCalledWith(sessionId, { thinkingLevel: "low" });
      writeCache.mockClear();
      storedLevel = "high";
      await act(async () => receive("another-session"));
      expect(slider().getAttribute("aria-valuenow")).toBe("0");
      await act(async () => {
        levelChanged({ sessionId, level: "high", available: levels });
        if (scenario !== "mobile model receipt") receive(sessionId);
      });
      expect(slider().getAttribute("aria-valuenow")).toBe("2");
      expect(writeCache).not.toHaveBeenCalledWith(sessionId, { thinkingLevel: "high" });
      if (scenario === "mobile then desktop thinking") {
        let finish!: () => void;
        readCache.mockImplementationOnce(() => new Promise(resolve => {
          finish = () => resolve({ permissionMode: "standard", thinkingLevel: "high", updatedAt: baseTime + 5, contextUsage: null });
        }));
        await act(async () => receive(sessionId));
        await act(async () => { slider().dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })); });
        storedLevel = "low";
        expect(writeCache).toHaveBeenCalledWith(sessionId, { thinkingLevel: "low" });
        await act(async () => finish()); // 读取旧回执期间桌面又做了选择
        expect(slider().getAttribute("aria-valuenow")).toBe("0");
        await act(async () => receive(sessionId)); // 已被桌面新选择替代的旧回执
        expect(slider().getAttribute("aria-valuenow")).toBe("0");
      }
      await click(".model-thinking-trigger");
      await act(async () => {
        modelChanged({ sessionId, model: "b", provider: "other" });
        levelChanged({ sessionId, level: storedLevel, available: levels });
        if (scenario === "mobile model receipt") {
          // 上下文用量紧接着更新缓存，因此读取时 updatedAt 可晚于已确认的模型切换。
          remoteChanged?.({ sessionId, model: "b", provider: "other", revision: baseTime + 4 });
        }
      });
      await type("New prompt");
      await click(".composer-send-group .send-btn");
      expect(sendMessage.mock.calls[0]?.[2]).toMatchObject({ sessionId, model: "b", provider: "other", thinkingLevel: storedLevel });
      expect(useSettingsStore.getState().chatThinkingLevel).toBe("medium");
      return;
    }
    if (scenario === "draft model switch") {
      let confirm!: () => void;
      setModel.mockImplementationOnce(() => new Promise<void>(resolve => { confirm = resolve; }));
      await type("Send this draft");
      for (const model of ["Model A", "Model B"]) {
        await click(".model-thinking-trigger");
        await click(`[role="option"][title="${model}"]`);
        expect(document.activeElement).toBe(host.querySelector("textarea.chat-input"));
        expect(document.querySelector(".model-thinking-popover")).toBeNull();
      }
      await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      });
      expect(sendMessage).not.toHaveBeenCalled();
      await act(async () => confirm());
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(sendMessage.mock.calls[0]?.[1]).toBe("Send this draft");
      expect(sendMessage.mock.calls[0]?.[2]).toMatchObject({ model: "b", provider: "provider" });
      return;
    }
    if (initialSend) {
      await type("Initial prompt");
      await click(".composer-send-group .send-btn");
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(sendMessage.mock.calls[0]?.[1]).toBe("Initial prompt");
      sendMessage.mockClear();
    }
    if (scenario === "restart") {
      await act(async () => root.render(null));
      restartHistory = [
        initialEntry,
        { type: "assistant", message: { content: [{ type: "text", text: "Partial reply" }], stopReason: "aborted" } },
        initialEntry,
        initialEntry,
        { type: "user", hidden: true, message: { content: "Hidden replay" } },
        { type: "user", message: { content: "Synthetic replay", details: { synthetic: true } } },
      ];
      const store = useChatStore.getState();
      store.evictSession(sessionId);
      useTabStore.getState().setSessionRunning(sessionId, false);
      const renderSession = () => root.render(createElement(ChatPanel, { projectPath: "D:\\example", sessionId }));
      const userTexts = () => [...host.querySelectorAll(".msg-bubble-user")].map(element => element.textContent);

      await act(async () => renderSession());
      expect(userTexts()).toEqual(["Initial prompt"]);
      expect(sendMessage).not.toHaveBeenCalled();
      expect(steer).not.toHaveBeenCalled();
      expect(queueMessage).not.toHaveBeenCalled();

      // A re-created window can keep a store copy with a provisional row number.
      await act(async () => root.render(null));
      restartHistory = restartHistory.slice(0, 2);
      store.loadSession(sessionId, [{ id: 9, role: "user", entryId: initialEntry.uuid, text: "Initial prompt" }]);
      await act(async () => renderSession());
      expect(userTexts()).toEqual(["Initial prompt"]);

      // Distinct durable entries and a fresh explicit send all remain visible.
      await act(async () => root.render(null));
      store.evictSession(sessionId);
      restartHistory = [initialEntry, { ...initialEntry, uuid: "second" }];
      await act(async () => renderSession());
      expect(userTexts()).toEqual(["Initial prompt", "Initial prompt"]);
      await type("Initial prompt");
      await click(".composer-send-group .send-btn");
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(userTexts()).toEqual(["Initial prompt", "Initial prompt", "Initial prompt"]);
      return;
    }
    if (taskRecovery) {
      const mainButton = host.querySelector<HTMLButtonElement>(".composer-send-group .send-btn")!;
      expect(mainButton.title).toBe(uiText("environment.continue"));
      expect(mainButton.querySelector(".send-continue-icon")).toBeTruthy();
      expect(host.querySelectorAll(`button[title="${mainButton.title}"]`)).toHaveLength(1);
      expect(host.textContent).not.toContain("Checkpoint task");
      expect(host.textContent).not.toContain(oldPrompt);
      await click(".model-thinking-trigger");
      await click('[role="option"][title="Model B"]');
      await click(".composer-send-group .send-btn");
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(sendMessage.mock.calls[0]?.[1]).toBe("");
      expect(sendMessage.mock.calls[0]?.[2]).toMatchObject({
        sessionId, model: "b", provider: "provider",
        systemPayload: { display: false, details: { synthetic: true, taskCheckpointId: checkpoint } },
      });
      await act(async () => emit({ type: "user_message", text: oldPrompt, customType: "momentum_continuation" }));
      expect(host.querySelectorAll(".msg-bubble-user")).toHaveLength(1);
      expect(host.textContent).not.toContain(oldPrompt);
      return;
    }
    await act(async () => {
      emit({ type: "turn_start" });
      emit({ type: "retry_state", retryPhase: "start", retryAttempt: 1, retryMaxAttempts: 5 });
    });
    if (scenario !== "queue") {
      const button = () => host.querySelector<HTMLButtonElement>(".send-btn")!;
      const resumeLabel = uiText("environment.continue");
      const withTool = scenario === "resume tool" || scenario === "resume task" || crossProvider;
      const withQueue = scenario === "continue";
      if (withTool) {
        await act(async () => emit({ type: "message", timestamp: baseTime + 2, stopReason: "toolUse",
          blocks: [...(withSteps ? [{ type: "thinking", thinking: "Before stop" }] : []), { type: "tool_use", id: "read1", name: scenario === "resume task" ? "task" : "read", input: { path: "demo.ts" } }] }));
      } else await act(async () => message("我先", 2));
      if (withQueue) {
        await type("Queued before stop");
        await click(".send-btn");
        await act(async () => { queueSnapshot({ sessionId, items: [...queued] }); acceptQueue(true); });
        expect(bubble("Queued before stop")).toBeTruthy();
      }
      expect(button().title).toBe(uiText("ui.AgentBar.stop"));
      await click(".send-btn");
      expect(button().title).not.toBe(resumeLabel);
      await act(async () => {
        if (withQueue) {
          queueSnapshot({ sessionId, items: [] });
          emit({ type: "queue_dropped", queueDropped: ["Queued before stop"] });
        }
        if (withTool) emit({ type: "tool_result", toolCallId: "read1", toolName: "read", content: "result" });
        else message("我先检查", 2);
        emit({ type: "turn_end", outcome: "cancelled" });
      });
      expect(host.querySelector(".chat-live-identity .mint-live")).toBeNull();
      expect(button().title).not.toBe(resumeLabel);
      if (initialSend) await act(async () => exit({ runId: chatId, code: 0 }));
      await act(async () => stopped());
      expect(button().title).toBe(resumeLabel);
      if (!withTool) expect(host.textContent).toContain("我先检查");
      if (withQueue) expect(host.textContent).not.toContain(uiText("ui.DroppedSteerNotice.discarded"));
      const identity = host.querySelector(".chat-live-identity .msg-assistant-identity");
      expect(identity).toBeTruthy();
      const sameButton = button();
      await type("draft");
      expect(button()).toBe(sameButton);
      expect(button().title).toBe(uiText("ui.AskUserCard.send"));
      await type("");
      expect(button()).toBe(sameButton);
      expect(button().title).toBe(resumeLabel);
      expect(button().querySelector(".send-continue-icon")).toBeTruthy();
      if (scenario === "reload") {
        await act(async () => root.render(null));
        agent.busyState = async () => ({ busy: false, running: false, compacting: false, pendingAsks: [], chatId });
        await act(async () => root.render(createElement(ChatPanel, { projectPath: "D:\\example", sessionId })));
        expect(button().disabled).toBe(true);
        expect(button().title).not.toBe(resumeLabel);
        expect(sendMessage).not.toHaveBeenCalled();
        return;
      }
      if (scenario === "switch tabs") {
        for (const active of [false, true]) await act(async () => root.render(createElement(Fragment, null,
          createElement(ChatPanel, { projectPath: "D:\\example", sessionId, active }), createElement(ToastHost))));
        expect(button().disabled).toBe(true);
        expect(button().title).not.toBe(resumeLabel);
        return;
      }
      if (scenario === "new message") {
        await type("New task");
        expect(button().title).toBe(uiText("ui.AskUserCard.send"));
        await click(".send-btn");
        expect(sendMessage.mock.calls[0]?.[1]).toBe("New task");
        expect(sendMessage.mock.calls[0]?.[2]).toMatchObject({ systemPayload: undefined });
        expect(bubble("New task")).toBeTruthy();
        return;
      }
      let settle!: () => void;
      setModel.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
        settle = () => scenario === "switch failure" ? reject(Error("Unavailable")) : resolve();
      }));
      await click(".model-thinking-trigger");
      if (settled) {
        // Changing effort alone must keep A's interrupted turn available.
        const effort = document.querySelector('[role="slider"]')!;
        await act(async () => { effort.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })); });
        expect(writeCache).toHaveBeenCalledWith(sessionId, { thinkingLevel: "low" });
        expect(button().title).toBe(resumeLabel);
        expect(button().closest(".input-card")?.getAttribute("data-turn-phase")).toBe("interrupted");
      }
      if (crossProvider) {
        await click(".provider-switch");
        await click('.provider-row[title="Other"]');
      }
      await click(crossProvider ? '[role="option"][title="b"]' : '[role="option"][title="Model B"]');
      const stillInterrupted = () => {
        expect(button().closest(".input-card")?.getAttribute("data-turn-phase")).toBe("interrupted");
        expect(button().title).toBe(resumeLabel);
        expect(button().querySelector(".send-continue-icon")).toBeTruthy();
        expect(button().disabled).toBe(false);
        expect(sendMessage).not.toHaveBeenCalled();
      };
      stillInterrupted();
      if (settled) {
        expect(setModel).toHaveBeenCalledWith(sessionId, "b", targetProvider);
        await act(async () => {
          modelChanged({ sessionId, model: "b", provider: targetProvider });
          levelChanged({ sessionId, level: "medium", available: ["low", "medium", "high"] });
          usageChanged({ chatId, percentage: 20, maxTokens: 64000 });
          settle();
        });
        stillInterrupted();
      }
      if (!document.querySelector('[role="slider"]')) await click(".model-thinking-trigger");
      const slider = document.querySelector('[role="slider"]')!;
      for (const key of ["Home", "ArrowRight", "ArrowRight"]) {
        await act(async () => { slider.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
      }
      if (settled) {
        expect(writeCache).toHaveBeenCalledWith(sessionId, { thinkingLevel: "high" });
        await act(async () => levelChanged({ sessionId, level: "medium", available: ["low", "medium", "high"] }));
        expect(slider.getAttribute("aria-valuenow")).toBe("2");
        await click(".model-thinking-trigger");
        stillInterrupted();
        if (scenario === "late run events") {
          await act(async () => {
            emit({ type: "turn_start" });
            exit({ runId: chatId, code: 0 });
          });
          stillInterrupted();
        }
      }
      await act(async () => { button().click(); button().click(); });
      if (!settled) expect(sendMessage).not.toHaveBeenCalled();
      await act(async () => { button().dispatchEvent(new MouseEvent("click", { detail: 2, bubbles: true })); });
      expect(abort).toHaveBeenCalledOnce();
      if (scenario === "stop before dispatch") await click(".send-btn");
      if (!settled) await act(async () => settle());
      if (scenario === "switch failure" || scenario === "stop before dispatch") {
        expect(sendMessage).not.toHaveBeenCalled();
        expect(button().title).toBe(resumeLabel);
        return;
      }
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(sendMessage.mock.calls[0]?.[2]).toMatchObject({
        sessionId, model: "b", provider: targetProvider, thinkingLevel: "high", systemPayload: { customType: "momentum_continuation", display: false, details: { synthetic: true } },
      });
      expect(button().title).toBe(uiText("ui.AgentBar.stop"));
      expect(host.querySelectorAll(".msg-bubble-user")).toHaveLength(1);
      const oneReply = () => {
        expect(host.querySelectorAll(".chat-live-identity")).toHaveLength(1);
        expect(host.querySelector(".chat-live-identity .msg-assistant-identity")).toBe(identity);
        expect(host.querySelectorAll(".msg-bubble-user")).toHaveLength(1);
        expect(host.textContent).not.toContain(uiText("ui.DroppedSteerNotice.discarded"));
        expect(host.textContent).not.toContain("Queued before stop");
      };
      expect(host.querySelector("[data-model-switch-notice]")).toBeNull();
      oneReply();
      const { systemPayload } = sendMessage.mock.calls[0]![2] as { systemPayload: { details: Record<string, unknown> } };
      expect(systemPayload.details).toMatchObject({ hidden: true, synthetic: true, continuationOfTurnId: "2" });
      expect(systemPayload.details.taskCheckpointId).toBe(scenario === "resume task" ? checkpoint : undefined);
      await act(async () => {
        emit({ type: "user_message", text: "hidden instruction", details: { synthetic: true } });
        emit({ type: "custom_event", text: "internal", details: { hidden: true } });
        emit({ type: "turn_start", details: { continuationOfTurnId: systemPayload.details.continuationOfTurnId, continuationModelChange: timelineChange } });
      });
      if (scenario === "resume in background") {
        for (const active of [false, true]) await act(async () => root.render(createElement(Fragment, null,
          createElement(ChatPanel, { projectPath: "D:\\example", sessionId, active }), createElement(ToastHost))));
      }
      oneReply();
      expect(host.querySelectorAll('[role="timer"]')).toHaveLength(1);
      const modelStep = () => host.querySelector<HTMLElement>(".execution-model-change");
      const checkStep = () => {
        const step = modelStep()!;
        expect(host.querySelectorAll(".execution-model-change")).toHaveLength(1);
        expect(step.textContent).toBe("切换模型：Model A (中) → Model B (高)");
        expect(step.closest(".execution-process")).toBeTruthy();
        expect(step.querySelector("button, details")).toBeNull();
        expect(host.querySelector("[data-model-switch-notice]")).toBeNull();
        return step;
      };
      if (withSteps) {
        expect(modelStep()).toBeNull();
        await click('.execution-live-process button[aria-expanded="false"]');
        const beforeResponse = checkStep();
        expect(beforeResponse.closest(".execution-live-groups")).toBeTruthy();
        await act(async () => {
          emit({ type: "message", timestamp: baseTime + 3, stopReason: "toolUse",
            blocks: [{ type: "thinking", thinking: "After continue" }, { type: "tool_use", id: "todo2", name: "todo_write", input: {} }] });
          emit({ type: "tool_result", toolCallId: "todo2", toolName: "todo_write", content: "done" });
        });
        expect(checkStep()).toBe(beforeResponse);
        expect(beforeResponse.previousElementSibling?.textContent).toContain("demo.ts");
        expect(beforeResponse.nextElementSibling?.textContent).toBe(uiText("ui.ToolActivity.thinking"));
        expect(beforeResponse.nextElementSibling?.nextElementSibling?.textContent).toMatch(/todo_write/);
        await act(async () => emit({ type: "turn_start", details: { continuationModelChange: timelineChange } }));
        expect(checkStep()).toBe(beforeResponse);
      }
      await act(async () => emit({ type: "message_start", blocks: [], timestamp: baseTime + 4 }));
      oneReply();
      const respond = (text: string, partial: boolean) => emit({
        type: "message", model: "b", provider: targetProvider, partial, stopReason: partial ? undefined : "stop",
        blocks: [{ type: "text", text }], timestamp: baseTime + 4,
        details: { continuationOfTurnId: systemPayload.details.continuationOfTurnId, continuationModelChange: timelineChange },
      });
      await act(async () => respond("一下", true));
      oneReply();
      await act(async () => respond("一下结果", true));
      if (!withTool) expect(host.textContent).toContain("我先检查一下结果");
      await act(async () => {
        checkpointAvailable = false;
        respond("一下结果。", false);
        emit({ type: "turn_end", outcome: "completed" });
        exit({ runId: chatId, code: 0 });
      });
      oneReply();
      expect(button().disabled).toBe(true);
      expect(button().title).toBe(uiText("ui.AskUserCard.send"));
      expect(host.textContent).toContain(withTool ? "一下结果。" : "我先检查一下结果。");
      expect(host.querySelectorAll("[data-model-switch-notice]")).toHaveLength(0);
      const checkTimeline = async () => {
        if (!modelStep()) await click('.execution-turn-time[aria-expanded="false"]');
        const checkOrder = () => {
          const step = checkStep();
          if (!withSteps) return;
          expect(step.previousElementSibling?.textContent).toContain("demo.ts");
          expect(step.nextElementSibling?.textContent).toBe(uiText("ui.ToolActivity.thinking"));
          expect(step.nextElementSibling?.nextElementSibling?.textContent).toMatch(/todo_write/);
        };
        checkOrder();
        await click('.execution-turn-time[aria-expanded="true"]');
        expect(modelStep()).toBeNull();
        await click('.execution-turn-time[aria-expanded="false"]');
        checkOrder();
        await click('.execution-turn-time[aria-expanded="true"]');
      };
      if (timelineChange) await checkTimeline();
      if (withSteps) {
        for (const active of [false, true]) await act(async () => root.render(createElement(Fragment, null,
          createElement(ChatPanel, { projectPath: "D:\\example", sessionId, active }), createElement(ToastHost))));
        await checkTimeline();
      }
      if ((initialSend && !withTool) || withSteps) {
        await act(async () => root.render(null));
        useChatStore.getState().evictSession(sessionId);
        reloaded = true;
        agent.busyState = async () => ({ busy: false, running: false, compacting: false, pendingAsks: [], chatId });
        await act(async () => root.render(createElement(ChatPanel, { projectPath: "D:\\example", sessionId })));
        expect(host.querySelectorAll(".msg-assistant-identity")).toHaveLength(1);
        expect(host.querySelectorAll(".msg-bubble-user")).toHaveLength(1);
        expect(host.textContent).toContain(withSteps ? "一下结果。" : "我先检查一下结果。");
        expect(host.textContent).not.toContain("hidden instruction");
        expect(host.textContent).not.toContain(oldPrompt);
        expect(button().disabled).toBe(true);
        if (timelineChange) await checkTimeline();
      }
      return;
    }
    await type("Follow-up one");
    await click(".send-btn");
    const first = bubble("Follow-up one");
    expect(first).toBeTruthy();
    expect(status("Follow-up one")).toBe(uiText("ui.ChatInput.queueWaiting"));
    const before = (node: Element, next: Element) => Boolean(node.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING);
    const offset = (node: Element) => Number(node.closest<HTMLElement>("[data-index]")!.style.transform.match(/translateY\(([\d.]+)px\)/)?.[1]);
    expect(before(host.querySelector(".chat-live-identity")!, first!)).toBe(true);
    expect(offset(host.querySelector(".chat-live-tail")!)).toBeLessThan(offset(first!));
    expect(before(host.querySelector(".chat-live-tail")!, first!)).toBe(true);

    await act(async () => {
      emit({ type: "turn_start" });
      message("First reply", 2);
      queueSnapshot({ sessionId, items: [...queued] });
      acceptQueue(true);
    });
    expect(bubble("Follow-up one")).toBe(first);
    await type("Follow-up two");
    await act(async () => host.querySelector("textarea.chat-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const second = bubble("Follow-up two");
    expect(status("Follow-up two")).toBe(uiText("ui.ChatInput.queueWaiting"));
    await act(async () => message("First reply grows", 2));
    expect(before(host.querySelector(".chat-live-tail")!, first!)).toBe(true);
    expect(bubble("Follow-up one")).toBe(first);
    expect(bubble("Follow-up two")).toBe(second);
    expect(offset(host.querySelector(".chat-live-tail")!)).toBeLessThan(offset(first!));
    expect(offset(first!)).toBeLessThan(offset(second!));

    await act(async () => {
      queueSnapshot({ sessionId, items: [...queued] });
      acceptQueue(true);
      message("First reply complete", 2);
      emit({ type: "turn_end", outcome: "completed" });
      const delivered = queued.shift()!;
      emit({ type: "user_message", timestamp: baseTime + 3, text: delivered.text, details: { messageId: delivered.id, queuedDraft: { attaches: [] } } });
      queueSnapshot({ sessionId, items: [...queued] });
      emit({ type: "turn_start" });
      message("Second reply", 4);
    });
    expect(bubble("Follow-up one")).toBe(first);
    expect(status("Follow-up one")).toBe(uiText("ui.ChatInput.queueReceived"));
    expect(status("Follow-up two")).toBe(uiText("ui.ChatInput.queueWaiting"));
    expect(host.querySelector(".chat-messages")!.textContent).toMatch(/First reply complete.*Follow-up one.*Second reply.*Follow-up two/s);
    await act(async () => {
      message("Second reply complete", 4);
      emit({ type: "turn_end", outcome: "completed" });
      const delivered = queued.shift()!;
      emit({ type: "user_message", timestamp: baseTime + 5, text: delivered.text, details: { messageId: delivered.id, queuedDraft: { attaches: [] } } });
      queueSnapshot({ sessionId, items: [] });
      emit({ type: "turn_start" });
      message("Third reply", 6);
    });
    expect(bubble("Follow-up two")).toBe(second);
    expect(status("Follow-up two")).toBe(uiText("ui.ChatInput.queueReceived"));
    expect(host.querySelector(".chat-messages")!.textContent).toMatch(/Second reply complete.*Follow-up two.*Third reply/s);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2600)); });
    expect(status("Follow-up one")).toBeUndefined();
    expect(status("Follow-up two")).toBeUndefined();
    expect(bubble("Follow-up one")).toBe(first);
    expect(bubble("Follow-up two")).toBe(second);
    expect(steer).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();

    let confirmModel!: () => void;
    setModel.mockImplementationOnce(() => new Promise<void>(resolve => { confirmModel = resolve; }));
    const modelNotices = () => [...host.querySelectorAll(".chat-messages [data-model-switch-notice]")];
    await click(".model-thinking-trigger");
    await click('[role="option"][title="Model B"]');
    expect(modelNotices()).toHaveLength(0);
    expect(host.querySelector(".md-toast")).toBeNull();
    await act(async () => confirmModel());
    expect(modelNotices()).toHaveLength(0);
    const respond = (model: string, provider: string, stopReason?: string) => emit({
      type: "message", model, provider, stopReason, partial: !stopReason,
      blocks: [{ type: "text", text: "Response" }], timestamp: 7,
    });
    await act(async () => {
      respond("a", "provider");
      emit({ type: "turn_start" });
      respond("b", "other");
      respond("b", "provider", "error");
    });
    expect(modelNotices()).toHaveLength(0);
    await act(async () => {
      emit({ type: "turn_start" });
      respond("b", "provider");
      respond("b", "provider", "stop");
    });
    const switchText = uiText("ui.ChatPanel.modelSwitchSucceeded", { v0: "Model A (Provider)", v1: "Model B (Provider)" });
    expect(modelNotices().map(notice => notice.textContent)).toEqual([switchText]);
    expect(host.querySelector(".md-toast")).toBeNull();
    setModel.mockRejectedValueOnce(new Error("Unavailable"));
    await click('[role="option"][title="Model A"]');
    expect(modelNotices().map(notice => notice.textContent)).toEqual([
      uiText("ui.ChatPanel.modelSwitchFailed", { v0: "Model A (Provider)", v1: "Unavailable" }),
    ]);
    expect(modelNotices()[0]?.getAttribute("role")).toBe("alert");
    expect(modelNotices()).toHaveLength(1);
    expect(host.querySelector(".md-toast")).toBeNull();
    expect(host.querySelector(".model-thinking-trigger")?.textContent).toContain("Model B");

    // Returning to the effective model before A has replied is a no-op.
    await click('[role="option"][title="Model A"]');
    await click('[role="option"][title="Model B"]');
    await act(async () => respond("b", "provider"));
    expect(modelNotices()).toHaveLength(0);
    await click('[role="option"][title="Model A"]');
    expect(modelNotices()).toHaveLength(0);
    await act(async () => {
      emit({ type: "turn_start" });
      respond("a", "provider");
    });
    expect(modelNotices().map(notice => notice.textContent)).toEqual([
      uiText("ui.ChatPanel.modelSwitchSucceeded", { v0: "Model B (Provider)", v1: "Model A (Provider)" }),
    ]);
  } finally {
    await act(async () => root.unmount());
    useChatStore.getState().evictSession(sessionId);
    useTabStore.getState().setSessionRunning(sessionId, false);
    useSettingsStore.setState(settings);
    host.remove();
    height.mockRestore();
    motion.mockRestore();
    vi.unstubAllGlobals();
  }
});
