// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageEditComposer } from "./MessageEditComposer";

let container: HTMLDivElement;
let root: Root;
const onSubmit = vi.fn();
const onCancel = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onSubmit.mockClear();
  onCancel.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(draft: string, disabledReason?: string) {
  await act(async () => root.render(createElement(MessageEditComposer, {
    draft, onDraftChange: () => {}, onSubmit, onCancel, disabledReason,
  })));
  return {
    input: container.querySelector("textarea")!,
    send: container.querySelector<HTMLButtonElement>("button[type=submit]")!,
    cancel: container.querySelector<HTMLButtonElement>("button[type=button]")!,
  };
}

async function press(input: HTMLElement, key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => input.dispatchEvent(event));
  return event.defaultPrevented;
}

it("retains the draft when focus moves to the buttons and submits with a regular click", async () => {
  const { input, send } = await render("  updated message  ");
  expect(document.activeElement).toBe(input);
  await act(async () => send.focus());
  expect(onCancel).not.toHaveBeenCalled();
  expect(input.value).toBe("  updated message  ");
  await act(async () => send.click());
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("updated message");
});

it("keeps IME and Shift+Enter available, and handles Enter and Escape", async () => {
  const { input } = await render("edited");
  expect(await press(input, "Enter", { shiftKey: true })).toBe(false);
  expect(await press(input, "Enter", { isComposing: true })).toBe(false);
  expect(await press(input, "Escape", { isComposing: true })).toBe(false);
  expect(onSubmit).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  expect(await press(input, "Enter")).toBe(true);
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("edited");
  expect(await press(input, "Escape")).toBe(true);
  expect(onCancel).toHaveBeenCalledOnce();
});

it("blocks empty or unavailable submissions while allowing cancellation", async () => {
  const empty = await render(" ");
  expect(empty.send.disabled).toBe(true);
  await press(empty.input, "Enter");
  const blocked = await render("edited", "Waiting for the current response");
  expect(blocked.send.disabled).toBe(true);
  await press(blocked.input, "Enter");
  await act(async () => blocked.cancel.click());
  expect(onSubmit).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalledOnce();
});
