// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uiText } from "../lib/i18n";
import { useSettingsStore } from "../stores/settings-store";
import { ConversationTab } from "./settings/ProvidersTab";
import * as confirmation from "./permission-confirmation";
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
  vi.restoreAllMocks();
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
  expect(options).toHaveLength(3);
  expect(document.querySelector(".permission-mode-option-description")).toBeNull();
  expect(options.map(option => option.querySelector(".permission-mode-option-title")?.textContent)).toEqual(["标准", "自动", "完全"]);
  expect(options.map(option => option.dataset.permissionMode)).toEqual(["standard", "auto-review", "full"]);
  expect(document.activeElement).toBe(options[0]);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();

  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  expect(document.activeElement).toBe(options[1]);
  const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]');
  expect(tooltip?.textContent).toBe(uiText("ui.ChatInput.autoReviewTip"));
  expect(options[1]?.getAttribute("aria-describedby")).toBe(tooltip?.id);

  await act(async () => options[1]!.click());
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
      options[1]!.dispatchEvent(new Event("pointerover", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(399); });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(document.querySelector<HTMLElement>('[role="tooltip"]')?.textContent)
      .toBe(uiText("ui.ChatInput.autoReviewTip"));

    await act(async () => {
      options[1]!.dispatchEvent(new Event("pointerout", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();

    await act(async () => {
      options[2]!.dispatchEvent(new Event("pointerover", { bubbles: true }));
    });
    await act(async () => { vi.advanceTimersByTime(399); });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(document.querySelector<HTMLElement>('[role="tooltip"]')?.textContent)
      .toBe(uiText("permission.fullTip"));
  } finally {
    vi.useRealTimers();
  }
});

it("keeps legacy read-only visible without selecting a replacement on open, focus or Escape", async () => {
  const { trigger, onChange } = await renderPicker("readonly");
  expect(trigger.textContent).toBe("只读（旧配置）");
  await act(async () => trigger.click());
  const menu = document.querySelector(".permission-mode-menu")!;
  expect(menu.querySelector('[role="note"]')?.textContent).toContain("无法从菜单切回只读");
  expect(menu.querySelectorAll("button")).toHaveLength(3);
  expect(menu.querySelector('[aria-checked="true"]')).toBeNull();
  expect(document.activeElement).toBe(menu.querySelector('[data-permission-mode="standard"]'));
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(onChange).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger);
  await act(async () => trigger.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-permission-mode="standard"]')!.click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith("standard");
});

it("keeps read-only defaults until explicitly changed, and still confirms full access in settings", async () => {
  const previous = useSettingsStore.getState().chatPermissionMode;
  const save = vi.fn();
  const confirm = vi.spyOn(confirmation, "confirmFullAccess").mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  vi.stubGlobal("electronAPI", { settings: { set: save } });
  useSettingsStore.setState({ chatPermissionMode: "readonly" });
  try {
    await act(async () => root.render(createElement(ConversationTab)));
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
    const open = () => act(async () => trigger.click());
    const choices = () => [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')];
    expect(trigger.textContent).toBe("只读（旧配置）");
    expect(host.textContent).toContain(uiText("permission.promptHint"));
    await open();
    expect(choices().map(choice => choice.textContent)).toEqual(["标准", "自动", "完全"]);
    expect(choices().some(choice => choice.getAttribute("aria-selected") === "true")).toBe(false);
    await act(async () => choices()[2]!.click());
    expect(confirm).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    await open();
    await act(async () => choices()[1]!.click());
    expect(save).toHaveBeenLastCalledWith("chatPermissionMode", "auto-review");
    expect(host.textContent).toContain(uiText("ui.ChatInput.autoReviewTip"));
    await open();
    await act(async () => choices()[2]!.click());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith("chatPermissionMode", "full");
  } finally {
    act(() => useSettingsStore.setState({ chatPermissionMode: previous }));
  }
});
