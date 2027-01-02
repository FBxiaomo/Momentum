// @vitest-environment happy-dom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isInsideOverlay } from "../../lib/overlay-stack";
import { PermissionModePicker } from "../ComposerControls";
import { ContextMenu, type ContextMenuData } from "../ContextMenu";
import { Select } from "../Select";
import { confirmDialog, ConfirmHost } from "./ConfirmDialog";
import { hasOpenModal, Modal } from "./Modal";

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete document.documentElement.dataset.perfTier;
  vi.unstubAllGlobals();
});

// 在无渲染器的环境中显式控制真实 CSS 过渡的完成顺序。
function holdFade(layer: HTMLElement) {
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  Object.defineProperties(layer, {
    animate: { configurable: true, value: vi.fn() },
    getAnimations: { configurable: true, value: () => [{ transitionProperty: "opacity", finished }] },
  });
  return () => act(async () => { finish(); await finished; });
}

function pressEscape(composing = false) {
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: composing });
  act(() => { document.activeElement!.dispatchEvent(event); });
}

it("reverses a closing selector on its existing panel without letting the stale fade detach it", async () => {
  act(() => root.render(createElement(Select, {
    value: "A", options: [{ label: "First", value: "A" }], onChange: vi.fn(),
  })));
  const trigger = host.querySelector("button")!;
  act(() => trigger.click());
  const panel = document.querySelector<HTMLElement>('[role="listbox"]')!;
  const finish = holdFade(panel);
  expect(isInsideOverlay(panel)).toBe(true);
  pressEscape(true);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  pressEscape();
  expect(document.activeElement).toBe(trigger);
  expect(panel.isConnected).toBe(true);
  expect(panel.hasAttribute("inert")).toBe(true);
  expect(isInsideOverlay(panel)).toBe(false);
  act(() => trigger.click());
  await finish();
  expect(document.querySelector('[role="listbox"]')).toBe(panel);
  expect(panel.hasAttribute("inert")).toBe(false);
  expect(isInsideOverlay(panel)).toBe(true);
  const next = holdFade(panel);
  pressEscape();
  await next();
  expect(panel.isConnected).toBe(false);
});

it("releases a closing confirmation and restores focus before another one takes ownership", async () => {
  act(() => root.render(createElement(StrictMode, null, createElement("button"), createElement(ConfirmHost))));
  const trigger = host.querySelector("button")!;
  trigger.focus();
  let first!: Promise<boolean>;
  act(() => { first = confirmDialog({ title: "First", message: "A" }); });
  const layer = document.querySelector<HTMLElement>("[data-modal-overlay]")!;
  const finish = holdFade(layer);
  layer.querySelector("button")!.focus();
  pressEscape(true);
  expect(hasOpenModal()).toBe(true);
  pressEscape();
  expect(await first).toBe(false);
  expect(hasOpenModal()).toBe(false);
  expect(layer.isConnected).toBe(true);
  expect(document.activeElement).toBe(trigger);
  let second!: Promise<boolean>;
  act(() => { second = confirmDialog({ title: "Second", message: "B" }); });
  await finish();
  expect(document.querySelector("[data-modal-overlay]")).toBe(layer);
  expect(layer.textContent).toContain("Second");
  expect(hasOpenModal()).toBe(true);
  document.documentElement.dataset.perfTier = "lite";
  pressEscape();
  expect(await second).toBe(false);
  expect(layer.isConnected).toBe(false);
  expect(hasOpenModal()).toBe(false);
});

it("gives a nested context menu first use of Escape and returns focus to its own trigger", () => {
  const dismissDialog = vi.fn();
  const dismissMenu = vi.fn();
  const render = (menu: ContextMenuData | null) => act(() => root.render(createElement(Modal, {
    onClose: dismissDialog,
    children: createElement("section", null,
      createElement("button", { id: "more" }),
      createElement(ContextMenu, { menu, onClose: dismissMenu })),
  })));
  render(null);
  const trigger = document.getElementById("more")!;
  trigger.focus();
  render({ x: 0, y: 0, items: [{ label: "Edit", onClick: vi.fn() }] });
  pressEscape();
  expect(dismissDialog).not.toHaveBeenCalled();
  expect(dismissMenu).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(trigger);
});

it("does not reopen a permission menu after its chat returns from the background", () => {
  const onChange = vi.fn();
  const render = (disabled: boolean) => act(() => root.render(createElement(PermissionModePicker, {
    value: "standard", disabled, onChange,
  })));
  render(false);
  const trigger = host.querySelector("button")!;
  act(() => trigger.click());
  expect(document.querySelector(".permission-mode-menu")).not.toBeNull();
  render(true);
  render(false);
  expect(document.querySelector(".permission-mode-menu")).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(onChange).not.toHaveBeenCalled();
});
