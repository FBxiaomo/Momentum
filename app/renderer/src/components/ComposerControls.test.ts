// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uiText } from "../lib/i18n";
import { PermissionModePicker, type PermissionMode } from "./ComposerControls";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function renderPicker(value: PermissionMode = "standard") {
  const onChange = vi.fn<(mode: PermissionMode) => void>();
  await act(async () => { root.render(createElement(PermissionModePicker, { value, onChange })); });
  const trigger = host.querySelector<HTMLButtonElement>(".permission-mode-trigger")!;
  return { trigger, onChange };
}

it("keeps descriptions out of the menu, hides them on mouse open and shows them for keyboard focus", async () => {
  const { trigger, onChange } = await renderPicker();
  expect(trigger.textContent).toBe(uiText("ui.ChatInput.standard"));

  await act(async () => trigger.click());
  const options = [...document.querySelectorAll<HTMLButtonElement>(".permission-mode-option")];
  expect(options).toHaveLength(4);
  expect(document.querySelector(".permission-mode-option-description")).toBeNull();
  expect(options.map(option => option.querySelector(".permission-mode-option-title")?.textContent)).toEqual([
    uiText("ui.ChatInput.readOnly"),
    uiText("ui.ChatInput.standard"),
    uiText("ui.ChatInput.autoReview"),
    uiText("ui.ChatInput.fullAccess"),
  ]);
  expect(document.activeElement).toBe(options[1]);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();

  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  expect(document.activeElement).toBe(options[2]);
  const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]');
  expect(tooltip?.textContent).toBe(uiText("ui.ChatInput.autoReviewTip"));
  expect(options[2]?.getAttribute("aria-describedby")).toBe(tooltip?.id);

  await act(async () => options[2]!.click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith("auto-review");
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

it("shows the description only after the pointer rests on an option", async () => {
  vi.useFakeTimers();
  try {
    const { trigger } = await renderPicker();
    await act(async () => trigger.click());
    const options = [...document.querySelectorAll<HTMLButtonElement>(".permission-mode-option")];
    expect(document.querySelector('[role="tooltip"]')).toBeNull();

    await act(async () => {
      options[2]!.dispatchEvent(new Event("pointerover", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(399); });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(document.querySelector<HTMLElement>('[role="tooltip"]')?.textContent)
      .toBe(uiText("ui.ChatInput.autoReviewTip"));

    await act(async () => {
      options[2]!.dispatchEvent(new Event("pointerout", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();

    await act(async () => {
      options[3]!.dispatchEvent(new Event("pointerover", { bubbles: true }));
    });
    await act(async () => { vi.advanceTimersByTime(399); });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(document.querySelector<HTMLElement>('[role="tooltip"]')?.textContent)
      .toBe(uiText("ui.ChatInput.fullAccessNoSandboxOrWorkspaceRestriction"));
  } finally {
    vi.useRealTimers();
  }
});
