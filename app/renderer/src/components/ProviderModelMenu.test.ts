// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSettingsStore } from "../stores/settings-store";
import { ProviderModelMenu } from "./ProviderModelMenu";

const original = useSettingsStore.getState();
let host: HTMLDivElement;
let root: Root;
const choose = vi.fn();
const close = vi.fn();
const provider = (id: string, models: string[]) => ({
  id, name: id, presetId: "custom", model: models[0] ?? "", models, apiKey: "", createdAt: 1,
});
const click = async (selector: string) => {
  await act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useSettingsStore.setState({
    apiProviders: { current: "A", configs: {
      A: provider("A", ["shared", "a"]),
      B: { ...provider("B", ["shared", "b"]), extraModels: [{ id: "shared", name: "B alias" }] },
      C: provider("C", []),
    } },
    availableModels: ["shared", "a"], modelLabels: { shared: "A alias" },
  });
  act(() => root.render(createElement(ProviderModelMenu, {
    chatModel: "shared", onModelChange: choose, onReselect: close, children: createElement("footer"),
  })));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useSettingsStore.setState(original);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("only commits a provider when choosing a model, including a shared model id", async () => {
  expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe("A alias");
  await click(".provider-switch");
  expect(host.querySelectorAll(".provider-row")).toHaveLength(3);
  expect(host.querySelector('[role="option"]')).toBeNull();
  await click(".provider-row:nth-child(2)");
  expect(choose).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-selected="true"], footer')).toBeNull();
  expect(host.querySelector(".provider-hint")).toBeTruthy();
  expect(host.querySelector('[role="option"]')?.textContent).toBe("B alias");
  await click('[role="option"]');
  expect(choose).toHaveBeenCalledWith("shared", "B", "B alias");
  expect(close).not.toHaveBeenCalled();
});

it("allows returning from an empty provider without modifying the session", async () => {
  await click(".provider-switch");
  await click(".provider-row:last-child");
  expect(host.querySelector(".model-thinking-empty")).toBeTruthy();
  act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(host.querySelector("footer")).toBeTruthy();
  await click('[aria-selected="true"]');
  expect(close).toHaveBeenCalledOnce();
  expect(choose).not.toHaveBeenCalled();
});

it("keeps one list viewport across directory changes and leaves composition keys to the search input", async () => {
  act(() => {
    useSettingsStore.setState({ apiProviders: { current: "A", configs: {
      A: provider("A", Array.from({ length: 10 }, (_, i) => String(i))), B: provider("B", ["shared"]),
    } } });
  });
  const list = host.querySelector(".model-thinking-list");
  const search = host.querySelector("input")!;
  search.focus();
  const key = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
  Object.defineProperty(key, "keyCode", { value: 229 });
  act(() => { search.dispatchEvent(key); });
  expect(document.activeElement).toBe(search);
  expect(key.defaultPrevented).toBe(false);
  await click(".provider-switch");
  expect(host.querySelector('[role="group"]')).toBe(list);
  act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true })); });
  expect(host.querySelector('[role="group"]')).toBe(list);
  await click(".provider-switch");
  expect(host.querySelector('[role="listbox"]')).toBe(list);
  expect(choose).not.toHaveBeenCalled();
});

it("shows the session's own model names and selection without changing global settings", async () => {
  await act(async () => root.render(createElement(ProviderModelMenu, {
    chatModel: "shared", providerId: "B", onModelChange: choose, onReselect: close, children: createElement("footer"),
  })));
  expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe("B alias");
  expect(host.querySelector(".provider-hint")).toBeNull();
  await click(".provider-switch");
  expect(host.querySelector('[aria-current="true"]')?.textContent).toContain("B");
  await click(".provider-row:first-child");
  await click('[role="option"]');
  expect(choose).toHaveBeenCalledWith("shared", "A", "A alias");
  expect(useSettingsStore.getState().apiProviders?.current).toBe("A");
});

it("keeps menu boxes from flashing while a model switch is pending", async () => {
  let finish!: () => void;
  choose.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  await click(".provider-switch");
  await click(".provider-row:nth-child(2)");
  await click('[role="option"]');
  expect(host.querySelector(".model-thinking-section")?.getAttribute("aria-busy")).toBe("true");
  // 待切换期间不能把整列 md-menu-item 置为 disabled，否则 opacity .45 会瞬间闪一下
  expect(host.querySelectorAll(".md-menu-item:disabled")).toHaveLength(0);
  expect(host.querySelector('[role="option"]')?.getAttribute("aria-disabled")).toBe("true");
  await click('[role="option"]');
  expect(choose).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); await Promise.resolve(); });
  expect(host.querySelector('[role="option"]')?.getAttribute("aria-disabled")).toBeNull();
});
