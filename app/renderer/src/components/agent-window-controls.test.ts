// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uiI18n } from "../lib/i18n";
import { useDelegationStore } from "../stores/delegation-store";
import { AgentBar } from "./AgentBar";
import { WindowControls } from "./WindowControls";

vi.mock("./SubagentProcessView", () => ({
  SubagentProcessView: ({ title }: { title: string }) => createElement("article", null, title),
}));

let host: HTMLElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useDelegationStore.getState().reset();
  vi.unstubAllGlobals();
});

it("keeps restore in sync with the latest window event and dispatches each control once", async () => {
  let changed!: (max: boolean) => void;
  let resolve!: (max: boolean) => void;
  const snapshot = new Promise<boolean>(done => { resolve = done; });
  const unsubscribe = vi.fn();
  const win = {
    minimize: vi.fn(), maximize: vi.fn(), close: vi.fn(), isMaximized: () => snapshot,
    onMaximizedChanged: (fn: typeof changed) => { changed = fn; return unsubscribe; },
  };
  vi.stubGlobal("electronAPI", { platform: "win32", win });
  await act(async () => root.render(createElement(WindowControls)));
  const buttons = Array.from(host.querySelectorAll("button"));
  expect(buttons.map(button => button.title)).toEqual(["最小化", "最大化", "关闭"]);
  await act(async () => { changed(true); resolve(false); });
  expect(buttons[1]!.getAttribute("aria-label")).toBe("还原窗口");
  expect(buttons[1]!.querySelector("svg")?.dataset.maximized).toBe("true");
  await act(async () => { await uiI18n.changeLanguage("en"); });
  expect(buttons.map(button => button.title)).toEqual(["Minimize", "Restore window", "Close"]);
  buttons.forEach(button => button.click());
  for (const handler of [win.minimize, win.maximize, win.close]) expect(handler).toHaveBeenCalledOnce();
  await act(async () => root.render(null));
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("leaves native controls on other platforms", async () => {
  vi.stubGlobal("electronAPI", { platform: "darwin" });
  await act(async () => root.render(createElement(WindowControls)));
  expect(host.childElementCount).toBe(0);
});

it("scopes the activity count, stop and details to the current session and returns focus on Escape", async () => {
  const stopDelegation = vi.fn(async () => {});
  vi.stubGlobal("electronAPI", { agent: { stopDelegation } });
  const task = { sessionId: "a", delegationId: "batch", index: 2, title: "Review" };
  useDelegationStore.getState().setAgentTasks([task, { ...task, sessionId: "b", index: 3, title: "Other" }]);
  await act(async () => root.render(createElement(AgentBar, { sessionId: "a" })));
  const trigger = host.querySelector("button")!;
  expect(trigger.getAttribute("aria-label")).toBe("运行中的子 Agent（1）");
  await act(async () => trigger.click());
  const panel = () => document.getElementById(trigger.getAttribute("aria-controls")!);
  expect(panel()?.textContent).not.toContain("Other");
  await act(async () => panel()!.querySelector<HTMLButtonElement>(".subagent-stop")!.click());
  expect(stopDelegation).toHaveBeenCalledWith("batch", 2);
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector(".subagent-panel")).toBeNull();
  await act(async () => trigger.click());
  await act(async () => panel()!.querySelector<HTMLButtonElement>(".subagent-view")!.click());
  expect(host.querySelector("article")?.textContent).toBe("Review");
  expect(stopDelegation).toHaveBeenCalledOnce();
});
