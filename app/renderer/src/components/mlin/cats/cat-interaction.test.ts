// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MlinLauncher } from "../../MlinLauncher";
import { CatStage } from "./CatStage";
import { CAT_IDS, CAT_GESTURES, CAT_GESTURE_DURATION, DOG_IDS, DOG_GESTURES, GESTURES, companionGestures } from "./cat-state";
import { CAT_ART } from "./art";
import { makeKitten } from "./art/kitten";
import { computeCatPose, neutralCatPose } from "./cat-pose";
import { createDogPainter } from "./dog-motion";
import dogs from "./art/dogs.json";
import { MAI_ART, MAI_OUTLINE } from "./art/mai";
import { createMaiPainter } from "./mai-motion";

it.each(CAT_IDS)("animates %s without replacing its eyes, mouth, or prop layers", id => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.innerHTML = CAT_ART[id];
  const index = CAT_IDS.indexOf(id);
  const paint = makeKitten(index, svg);
  const prop = svg.querySelector(".cat-prop")!;
  const eyes = svg.querySelectorAll(".cat-eye > path");
  const mouth = svg.querySelector(".cat-mouth > path");
  expect(eyes).toHaveLength(2);
  expect(mouth).toBeTruthy();
  expect(companionGestures(id)[0]).toBe("signature");
  expect(companionGestures("mai")).not.toContain("signature");
  const states = ["idle", "listening", "thinking", "replying", "done", "error", "stopped"] as const;
  for (const mode of [...states, ...CAT_GESTURES]) {
    for (const t of [0, .37, 1.68, 2.6]) {
      const pose = { ...neutralCatPose(), ...computeCatPose(index, t, t, mode, false, [.7, -.4]) };
      paint(pose, t, mode);
      if (mode === "signature" && t === 1.68) expect(Number(prop.getAttribute("opacity"))).toBeGreaterThan(.9);
    }
    expect(svg.innerHTML).not.toMatch(/NaN|Infinity|undefined/);
    expect(svg.querySelector(".cat-eye > path")).toBe(eyes[0]);
    expect(svg.querySelector(".cat-mouth > path")).toBe(mouth);
  }
  paint(neutralCatPose());
  expect(prop.getAttribute("opacity")).toBe("0");
});

it("keeps Mai's original single white smile stroke across activities and gestures", () => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.innerHTML = MAI_ART;
  const paint = createMaiPainter(svg);
  const mouth = svg.querySelector('[data-mai="mouth"]')!;
  const states = ["idle", "listening", "thinking", "replying", "done", "error", "stopped"] as const;
  for (const mode of [...states, ...GESTURES]) {
    const age = mode in CAT_GESTURE_DURATION ? CAT_GESTURE_DURATION[mode as keyof typeof CAT_GESTURE_DURATION] * .4 : .8;
    paint(mode, 1, age, 1 / 60, true, false, [.8, -.3]);
    expect(mouth.getAttribute("d")).toMatch(/^M[\d. ]+Q[\d. ]+$/);
    expect(mouth.getAttribute("stroke")).toBe("#fff");
    expect(mouth.getAttribute("fill")).toBe("none");
    expect(mouth.getAttribute("stroke-width")).toBe("7.5");
    expect(svg.innerHTML).not.toMatch(/NaN|undefined|Infinity/);
  }
  paint("idle", 0, 0, 0, true, true, [0, 0]);
  expect(mouth.getAttribute("d")).toBe("M123 148Q134 160 145 148");
});

it.each(DOG_IDS)("renders every gesture and chat state for %s", id => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.innerHTML = dogs[id];
  const paint = createDogPainter(svg, id);
  const states = ["idle", "listening", "thinking", "replying", "done", "error", "stopped"] as const;
  for (const mode of [...DOG_GESTURES, ...states]) {
    paint(mode, 0, 0, 0, true, true, [0, 0]);
    paint(mode, 1, 1, 1 / 60, false, false, [0.5, -0.5]);
    expect(svg.innerHTML).not.toMatch(/NaN|Infinity|undefined/);
  }
});

it("routes main-window activity to Mlin's private task window without duplicating it inside that window", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const openMlin = vi.fn(async (_showActivity?: boolean) => {});
  vi.stubGlobal("electronAPI", { window: { openMlin } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const stage = (popout: boolean) => createElement(CatStage, { sid: "main", busy: false, waiting: false, active: true, popout });
  try {
    await act(async () => root.render(stage(true)));
    const activity = host.querySelector<HTMLButtonElement>('.mlin-stage-tool:has([data-icon="activity"])');
    expect(activity?.getAttribute("aria-label")).toContain("Mlin");
    await act(async () => activity!.click());
    expect(openMlin).toHaveBeenCalledExactlyOnceWith(true);
    expect(host.querySelector(".project-activity-trigger")).toBeNull();
    await act(async () => root.render(stage(false)));
    expect(host.querySelector(".mlin-cat-stage-tools")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("reuses the current Mlin rig and its caption when activity reverses and the performance tier changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const stage = (waiting: boolean) => createElement(CatStage, { sid: "active", busy: true, waiting, active: true });
  const caption = () => host.querySelector<HTMLElement>('.mlin-cat-stage-caption [data-current="true"]');
  try {
    await act(async () => root.render(stage(false)));
    const rig = host.querySelector<SVGSVGElement>(".mlin-cat-stage-pet svg")!;
    const thinking = caption();
    expect(thinking).toBeTruthy();
    await act(async () => root.render(stage(true)));
    expect(caption()).not.toBe(thinking);
    expect(rig.dataset.activity).toBe("listening");
    document.documentElement.dataset.perfTier = "lite";
    await act(async () => root.render(stage(false)));
    await vi.waitFor(() => expect(rig.dataset.reduced).toBe("true"));
    expect(host.querySelector(".mlin-cat-stage-pet svg")).toBe(rig);
    expect(caption()).toBe(thinking);
    expect(rig.dataset.activity).toBe("thinking");
    delete document.documentElement.dataset.perfTier;
    await vi.waitFor(() => expect(rig.dataset.reduced).toBe("false"));
  } finally {
    await act(async () => root.unmount());
    delete document.documentElement.dataset.perfTier;
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps the floating companion context menu pet-only and toggles composer docking", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  localStorage.removeItem("momentum.mlin.launcher.dock-composer");
  localStorage.removeItem("momentum.mlin.launcher.hide-character");
  try {
    await act(async () => root.render(createElement(MlinLauncher, {
      name: "Mlin", active: false, unread: 0, onOpenInMainWindow: vi.fn(),
    })));
    const floating = document.querySelector<HTMLButtonElement>(".mlin-floating-companion")!;
    expect(floating.dataset.docked).toBe("true");
    await act(async () => floating.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    const labels = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(el => el.textContent);
    expect(labels()).toHaveLength(3);
    expect(labels().join(" ")).not.toMatch(/主窗口|独立窗口|新主会话/);
    await act(async () => document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[0]!.click());
    expect(localStorage.getItem("momentum.mlin.launcher.dock-composer")).toBe("false");
    expect(document.querySelector<HTMLButtonElement>(".mlin-floating-companion")!.dataset.docked).toBeUndefined();
    await act(async () => document.querySelector<HTMLButtonElement>(".mlin-floating-companion")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    await act(async () => document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[1]!.click());
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close"], [aria-label="关闭"]')?.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem("momentum.mlin.launcher.dock-composer");
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("restores a hidden pet from the visible sidebar button after remount, preserving its free position", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const open = vi.fn();
  const launcher = createElement(MlinLauncher, { name: "Mlin", active: false, unread: 2, onOpenInMainWindow: open });
  const pet = () => document.querySelector<HTMLButtonElement>(".mlin-floating-companion");
  const restore = () => host.querySelector<HTMLButtonElement>(".mlin-restore");
  const choose = async (index: number) => {
    await act(async () => { pet()!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
    await act(async () => document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[index]!.click());
  };
  const prefix = "momentum.mlin.launcher.";
  localStorage.setItem(prefix + "dock-composer", "false");
  localStorage.setItem(prefix + "position", JSON.stringify({ x: .25, y: .5 }));
  try {
    await act(async () => root.render(launcher));
    expect(restore()).toBeNull();
    await choose(2);
    expect(pet()).toBeNull();
    expect(restore()).toBeTruthy();
    await act(async () => root.render(null));
    await act(async () => root.render(launcher));
    await act(async () => restore()!.click());
    expect(open).not.toHaveBeenCalled();
    expect(restore()).toBeNull();
    expect(pet()?.style.left).toBe("25%");
    await choose(0);
    expect(pet()?.dataset.docked).toBe("true");
    await choose(0);
    expect(pet()?.style.top).toBe("50%");
  } finally {
    await act(async () => root.unmount());
    for (const key of ["position", "dock-composer", "hide-character"]) localStorage.removeItem(prefix + key);
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps Mai's sidebar outline independent of the selected companion and its gestures", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const open = vi.fn();
  const click = async (selector: string) => {
    const button = document.querySelector<HTMLButtonElement>(selector);
    expect(button).toBeTruthy();
    await act(async () => button!.click());
  };
  try {
    localStorage.removeItem("momentum.mlin.launcher.dock-composer");
    localStorage.setItem("momentum.mlin.launcher.dock-composer", "false");
    const launcher = createElement(MlinLauncher, {
      name: "Mlin", active: false, unread: 0, onOpenInMainWindow: open,
    });
    await act(async () => root.render(launcher));
    const icon = host.querySelector(".mlin-sidebar-pet svg")!;
    expect(icon.querySelector("path")?.getAttribute("d")).toBe(MAI_OUTLINE);
    expect(icon.getAttribute("stroke")).toBe("currentColor");
    await click(".mlin-sidebar-pet");
    expect(icon.querySelector(".mai-wink")).toBeTruthy();
    for (const gesture of GESTURES) {
      await click(".mlin-floating-companion");
      expect(document.querySelector(".mlin-floating-companion svg")?.getAttribute("data-gesture")).toBe(gesture);
    }
    expect(open).not.toHaveBeenCalled();
    await click(".mlin-sidebar-open");
    expect(open).toHaveBeenCalledOnce();
    await act(async () => root.render([createElement(MlinLauncher, { ...launcher.props, active: true, key: "launcher" }),
      createElement(CatStage, { key: "stage", sid: "test", busy: false, waiting: false, active: true, popout: true })]));
    const sidebar = () => host.querySelector(".mlin-sidebar-pet svg")?.outerHTML;
    const original = sidebar();
    expect(original).toContain(MAI_OUTLINE);
    expect(host.querySelector(".mlin-stage-popout")).not.toBeNull();
    expect(host.querySelector(".mlin-stage-handoff")).toBeNull();
    await click(".mlin-cat-stage-pet");
    expect(document.querySelectorAll(".mlin-picker-options:not(.mlin-bot-options) button")).toHaveLength(10);
    expect(document.querySelector(".mlin-bot-options [aria-pressed=true] [data-cat=mai]")).toBeTruthy();
    expect(document.querySelector(".mlin-bot-edit")).toBeNull();
    await click(".mlin-mai-preview");
    expect(document.querySelector(".mlin-mai-preview [data-gesture=wink]")).toBeTruthy();
    for (const id of DOG_IDS) {
      await click(".mlin-picker-options button:has([data-cat=" + id + "])");
      expect(host.querySelector(".mlin-cat-stage-pet .nose")).toBeTruthy();
      expect(sidebar()).toBe(original);
      expect(localStorage.getItem("momentum.mlin.launcher.style")).toBe(id);
    }
    await click(".mlin-bot-options button:has([data-cat=mai])");
    expect(host.querySelector("[data-cat=mai] [data-mai=face]")).toBeTruthy();
    for (const id of CAT_IDS) {
      await click(".mlin-picker-options button:has([data-cat=" + id + "])");
      await click(".mlin-kitten-preview");
      expect(document.querySelector(".mlin-kitten-preview svg")?.getAttribute("data-gesture")).toBe("signature");
      await click(".mlin-kitten-preview");
      expect(document.querySelector(".mlin-kitten-preview svg")?.getAttribute("data-gesture")).toBe("pet");
    }
    await click(".mlin-picker-options button:has([data-cat=ink])");
    expect(document.querySelector(".mlin-cat-stage-pet svg")?.getAttribute("data-cat")).toBe("ink");
    expect(sidebar()).toBe(original);
    await click(".mlin-picker-close");
    await click(".mlin-cat-nameplate");
    expect(document.querySelector('.mlin-picker-options [aria-pressed=true] svg')?.getAttribute("data-cat")).toBe("ink");
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem("momentum.mlin.launcher.style");
    localStorage.removeItem("momentum.mlin.launcher.dock-composer");
    host.remove();
    vi.unstubAllGlobals();
  }
});
