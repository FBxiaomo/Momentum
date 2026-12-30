// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatPanel } from "./ChatPanel";
import { useChatStore } from "../stores/chat-store";
import { useSettingsStore } from "../stores/settings-store";
import { useTabStore } from "../stores/tab-store";

const commentary = JSON.stringify({ v: 1, phase: "commentary" });

it("keeps row spacing when a folded process row still carries a delivery card", async () => {
  const sessionId = "delivery-spacing-session", chatId = "delivery-spacing-chat";
  const noOp = () => {};
  const baseTime = Date.now();
  const agent = new Proxy({
    onExit: () => noOp, onStream: () => noOp, onChatQueue: () => noOp,
    busyState: async () => ({ busy: false, running: false, compacting: false, pendingAsks: [], chatId }),
    getBufferedStream: async () => [], getDelegations: async () => [],
    getThinkingLevels: async () => null, getModelThinkingSupport: async () => null, getModelInfo: async () => null,
    contextImageStats: async () => ({ ok: true, encodedBytes: 0 }), readChatQueue: async () => [],
  }, { get: (target, key: string) => Reflect.get(target, key) ?? (key.startsWith("on") ? () => noOp : undefined) });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const matchMedia = window.matchMedia.bind(window);
  const motion = vi.spyOn(window, "matchMedia").mockImplementation(query => {
    const media = matchMedia(query);
    if (query === "(prefers-reduced-motion: reduce)") Object.defineProperty(media, "matches", { value: true });
    return media;
  });
  // 中途追问打断工具轮：交付卡片挂在被折叠的末条 AI 行上，后面紧跟用户气泡。
  const history = [
    { type: "user", message: { content: "帮我做一个确认卡片的预览", timestamp: baseTime + 1 } },
    { type: "assistant", message: { model: "a", stopReason: "toolUse", content: [
      { type: "text", text: "我先查看配色和尺寸变量，再做一个静态预览。", textSignature: commentary },
      { type: "tool_use", id: "write1", name: "write", input: { path: "temp/drafts/approval-card-preview.html" } },
      { type: "tool_result", tool_use_id: "write1", content: "ok", is_error: false },
    ] } },
    { type: "assistant", message: { model: "a", stopReason: "toolUse", content: [
      { type: "tool_use", id: "bash1", name: "bash", input: { command: "npm run preview" } },
      { type: "tool_result", tool_use_id: "bash1", content: "failed", is_error: true },
    ] } },
    { type: "user", message: { content: "这些按钮的控件和圆角需要优化成和目前项目的风格一致。", timestamp: baseTime + 4 } },
  ];
  vi.stubGlobal("electronAPI", {
    platform: "win32", agent,
    project: { hasGit: async () => false, interrupted: async () => [] },
    provider: {},
    sessionCache: { read: async () => null, write: async () => {} },
    conv: { messages: async () => history },
    composerDrafts: { read: async () => "", save: async () => {} },
    todos: { list: async () => ({ ok: true, data: [] }), onChanged: () => noOp },
    file: { chatDelivery: async (_root: string, path: string) => ({
      path, name: "approval-card-preview.html", relative: "temp\\drafts\\approval-card-preview.html", size: 14336,
    }) },
  });
  const settings = useSettingsStore.getState();
  useSettingsStore.setState({
    model: "a", chatThinkingLevel: "medium", availableModels: ["a"], modelLabels: { a: "Model A" },
    apiProviders: { current: "provider", configs: { provider: { id: "provider", name: "Provider", presetId: "custom", model: "a", models: ["a"], apiKey: "", createdAt: 1 } } },
  });
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("chat-messages") ? 800 : 100;
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ChatPanel, {
      projectPath: "D:\\example", projectId: "example", sessionId, onOpenFile: () => {},
    })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const deliveryRow = host.querySelector<HTMLElement>('[data-index="2"]');
    expect(deliveryRow?.textContent).toContain("approval-card-preview.html");
    expect(deliveryRow?.classList.contains("chat-flow-row")).toBe(true);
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
