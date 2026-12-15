// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { readGlowEffect } from "../../../shared/glow-effect";
import { useSettingsStore } from "../stores/settings-store";
import { ComposerGlow } from "./ComposerControls";
import { AppearanceTab } from "./settings/AppearanceTab";

it("preserves opt-outs and replaces all legacy animated presets with the brand highlight", () => {
  expect(readGlowEffect("off")).toBe("off");
  for (const old of ["orbit", "slide", "breathe", "dual-orbit", "aurora", "pulse-wave", "corners", "subtle", undefined, "invalid"]) {
    expect(readGlowEffect(old)).toBe("subtle");
  }
});

it("switches the composer highlight without writing colors or changing chat status motion", async () => {
  const original = useSettingsStore.getState();
  const set = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { settings: { set } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement("div", null,
      createElement(AppearanceTab), createElement(ComposerGlow, { active: true }))));
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector("canvas, input[type=color]")).toBeNull();
    expect(host.querySelector(".composer-glow")?.getAttribute("aria-hidden")).toBe("true");
    await act(async () => toggle.click());
    expect(host.querySelector(".composer-glow")).toBeNull();
    await act(async () => toggle.click());
    expect(host.querySelector(".composer-glow")).not.toBeNull();
    expect(set.mock.calls).toEqual([["glowEffect", "off"], ["glowEffect", "subtle"]]);
    expect(useSettingsStore.getState().statusTextStyle).toBe(original.statusTextStyle);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useSettingsStore.setState(original);
    vi.unstubAllGlobals();
  }
});
