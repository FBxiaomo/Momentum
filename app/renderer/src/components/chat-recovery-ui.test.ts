// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uiI18n } from "../lib/i18n";
import { TodoStrip } from "./TodoStrip";
import { ChatDelivery } from "./ChatDelivery";
import { retryStatusText } from "./chat-utils";

let host: HTMLElement, root: Root;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("freezes the progress strip, excludes idle time and does not restart it for an unrelated turn", () => {
  vi.useFakeTimers();
  let send!: Parameters<typeof window.electronAPI.agent.onTodos>[0];
  vi.stubGlobal("electronAPI", { agent: { onTodos: (fn: typeof send) => { send = fn; return () => {}; } } });
  const render = (running: boolean) => act(() => root.render(createElement(TodoStrip, { running, sessionId: "chat" })));
  const step = { content: "检查文件", status: "in_progress" as const, startedAt: Date.now() };
  const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  render(true);
  act(() => send({ sessionId: "other", todos: [step] }));
  expect(host.textContent).toBe("");
  act(() => send({ sessionId: "chat", todos: [step] }));
  tick(9000);
  expect(host.textContent).toContain("9s");
  render(false);
  tick(3600000);
  expect(host.textContent).toContain("已暂停");
  expect(host.textContent).toContain("9s");
  render(true);
  tick(5000);
  expect(host.textContent).toContain("已暂停");
  act(() => send({ sessionId: "chat", todos: [step] }));
  tick(3000);
  expect(host.textContent).toContain("12s");
  expect(host.textContent).not.toContain("已暂停");
  act(() => send({ sessionId: "chat", todos: [{ ...step, status: "completed" }] }));
  tick(5000);
  expect(host.textContent).toBe("");
});

it("offers a single continuation action only on the current empty reply", () => {
  const row = { receipt: "emptyReply" as const, paths: [] }, onContinue = vi.fn();
  expect(retryStatusText(1, 5, 0, "emptyReply")).toBe("未收到答复，正在重试…");
  act(() => root.render(createElement(ChatDelivery, { root: "", row, onContinue })));
  expect(host.querySelectorAll("button")).toHaveLength(1);
  host.querySelector("button")!.click();
  expect(onContinue).toHaveBeenCalledOnce();
  act(() => root.render(createElement(ChatDelivery, { root: "", row })));
  expect(host.textContent).toContain("未返回答复");
  expect(host.querySelector("button")).toBeNull();
});
