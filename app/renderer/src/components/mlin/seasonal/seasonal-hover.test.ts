// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MlinLauncher } from "../../MlinLauncher";
import { useSettingsStore } from "../../../stores/settings-store";
import { DEFAULT_SEASONAL_MOMENTS } from "@shared/seasonal-moments";

it("keeps the same snowfall particles running through pet hover and focus, and pauses explicitly without remounting", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const original = useSettingsStore.getState().labsSeasonalMoments;
  const originalDock = localStorage.getItem("momentum.mlin.launcher.dock-composer");
  const originalHidden = localStorage.getItem("momentum.mlin.launcher.hide-character");
  localStorage.setItem("momentum.mlin.launcher.dock-composer", "true");
  localStorage.setItem("momentum.mlin.launcher.hide-character", "false");
  const host = document.body.appendChild(document.createElement("div"));
  const composer = document.body.appendChild(document.createElement("div"));
  composer.className = "input-card";
  vi.spyOn(composer, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 500, 650, 100));
  const root = createRoot(host);
  try {
    useSettingsStore.setState({
      labsSeasonalMoments: {
        ...DEFAULT_SEASONAL_MOMENTS, enabled: true, mode: "pinned", pinnedSceneId: "season-winter",
        richness: "rich", firstEnabledDate: "2026-12-28",
      },
    });
    await act(async () => root.render(createElement(MlinLauncher, {
      name: "Mlin", active: false, unread: 0, onOpenInMainWindow: vi.fn(),
    })));
    const pet = document.querySelector<HTMLButtonElement>(".mlin-floating-companion")!;
    const stage = document.querySelector<HTMLElement>(".sm-dock-layer .sm-stage")!;
    const particles = () => Array.from(stage.querySelectorAll(".sm-particle-snow"));
    const originalParticles = particles();
    expect(originalParticles).toHaveLength(8);
    const expectSameParticles = () => {
      expect(particles()).toHaveLength(originalParticles.length);
      particles().forEach((particle, i) => expect(particle).toBe(originalParticles[i]));
    };
    await act(async () => pet.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    expect(stage.dataset.paused).toBeUndefined();
    expectSameParticles();
    await act(async () => pet.focus());
    expect(stage.dataset.paused).toBeUndefined();
    expectSameParticles();
    await act(async () => pet.dispatchEvent(new PointerEvent("pointerout", { bubbles: true })));
    expect(stage.dataset.paused).toBeUndefined();
    expectSameParticles();
    await act(async () => pet.blur());
    expect(stage.dataset.paused).toBeUndefined();
    expectSameParticles();
    await act(async () => pet.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    expect(stage.dataset.paused).toBe("true");
    expectSameParticles();
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(stage.dataset.paused).toBeUndefined();
    expectSameParticles();
    await act(async () => useSettingsStore.setState({
      labsSeasonalMoments: { ...useSettingsStore.getState().labsSeasonalMoments, reducedMotion: "reduce" },
    }));
    expect(stage.dataset.reduced).toBe("true");
    expect(particles()).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    useSettingsStore.setState({ labsSeasonalMoments: original });
    for (const [key, value] of [["dock-composer", originalDock], ["hide-character", originalHidden]] as const) {
      const fullKey = "momentum.mlin.launcher." + key;
      if (value === null) localStorage.removeItem(fullKey);
      else localStorage.setItem(fullKey, value);
    }
    composer.remove();
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
