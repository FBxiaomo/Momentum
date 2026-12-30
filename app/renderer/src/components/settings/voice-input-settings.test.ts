// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uiText } from "../../lib/i18n";
import { VoiceInputSettingsSection } from "./VoiceInputSettings";

const saveKey = vi.fn(async (key: string) => !!key);
const useDeepSeekKey = vi.fn(async () => true);
const onSubmit = vi.fn();
const onKeyDown = vi.fn();
const dialog = () => document.querySelector<HTMLFormElement>('form[role="dialog"][aria-modal="true"]');
let host: HTMLDivElement, root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function openPanel(configured: boolean) {
  vi.stubGlobal("electronAPI", { voiceInput: {
    configured: async () => configured, onConfigured: () => () => {},
    saveKey, useDeepSeekKey, canReuseDeepSeekKey: async () => true,
  } });
  await act(async () => root.render(createElement("div", { onSubmit, onKeyDown },
    createElement(VoiceInputSettingsSection),
  )));
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  expect(trigger.getAttribute("aria-label")).toBe(uiText("voiceInput.settingsTitle"));
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
  expect(dialog()).toBeNull();
  await act(async () => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  return dialog()!;
}

it("opens from the settings entry and keeps Enter and submission inside the voice dialog", async () => {
  const panel = await openPanel(true);
  expect(panel.querySelector("h2")?.textContent).toBe(uiText("voiceInput.settingsTitle"));
  const input = panel.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "  test-key  ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    // happy-dom doesn't submit a password field implicitly on Enter.
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    if (input.dispatchEvent(enter)) panel.requestSubmit();
  });
  expect(onKeyDown).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
  expect(saveKey).toHaveBeenCalledWith("test-key");
  expect(saveKey).toHaveBeenCalledOnce();
  expect(dialog()).toBeNull();
});

it("requires confirmation to reuse a key and keeps the panel open if reuse fails", async () => {
  const panel = await openPanel(false);
  expect(useDeepSeekKey).not.toHaveBeenCalled();
  useDeepSeekKey.mockResolvedValueOnce(false);
  const reuse = [...panel.querySelectorAll("button")].find(button => button.textContent === uiText("voiceInput.reuseDeepSeekConfirm"))!;
  await act(async () => reuse.click());
  expect(useDeepSeekKey).toHaveBeenCalledOnce();
  expect(panel.querySelector('[role="alert"]')?.textContent).toBe(uiText("voiceInput.saveFailed"));
  expect(dialog()).toBe(panel);
  act(() => { panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(dialog()).toBeNull();
});

it("removes the voice key only when explicitly requested", async () => {
  const panel = await openPanel(true);
  await act(async () => panel.querySelector<HTMLButtonElement>('[data-tone="danger"]')!.click());
  expect(saveKey).toHaveBeenCalledWith("");
  expect(dialog()).toBeNull();
});

it("cancels without changing or reusing a key", async () => {
  const panel = await openPanel(false);
  await act(async () => panel.querySelector<HTMLButtonElement>('[data-tone="quiet"]')!.click());
  expect(saveKey).not.toHaveBeenCalled();
  expect(useDeepSeekKey).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
  expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
});
