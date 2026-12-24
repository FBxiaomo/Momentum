// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { attachIdleMark, pickIdleMarkEffect, type IdleMarkEffect } from "./idle-mark-motion";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MintAvatar } from "./MintAvatar";

let notifyIntersection: (visible: boolean) => void;
let media: EventTarget & { matches: boolean };
let hidden = false;
let svg: SVGSVGElement;
let cleanup: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  hidden = false;
  media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => media);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      notifyIntersection = visible => this.callback(
        [{ target, isIntersecting: visible } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
    }
    disconnect() {}
  });
  svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.dataset.state = "idle";
  Object.defineProperty(svg, "animate", { value: vi.fn() });
  document.body.append(svg);
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  svg.remove();
  delete document.documentElement.dataset.perfTier;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("selects all five approved effects and excludes the last one", () => {
  const found = new Set<IdleMarkEffect>();
  for (let i = 0; i < 100; i++) found.add(pickIdleMarkEffect(undefined, () => i / 100).name);
  expect([...found]).toEqual(["breathe", "greet", "lift", "pulse", "sheen"]);
  for (const last of found) {
    for (let i = 0; i < 100; i++) expect(pickIdleMarkEffect(last, () => i / 100).name).not.toBe(last);
  }
});

it("only schedules a visible idle mark, leaves 4s rest, and avoids adjacent repeats", () => {
  cleanup = attachIdleMark(svg);
  expect(vi.getTimerCount()).toBe(0);
  notifyIntersection(true);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(3999);
  expect(svg.dataset.idleMotion).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(svg.dataset.idleMotion).toBe("breathe");
  expect(svg.style.getPropertyValue("--mom-idle-duration")).toBe("3000ms");
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(3035);
  expect(svg.dataset.idleMotion).toBeUndefined();
  expect(svg.style.getPropertyValue("--mom-idle-duration")).toBe("");
  vi.advanceTimersByTime(4000);
  expect(svg.dataset.idleMotion).toBe("greet");
  cleanup();
  expect(vi.getTimerCount()).toBe(0);
  expect(svg.dataset.idleMotion).toBeUndefined();
});

it("responds immediately on first pointer entry and does not stack motions", () => {
  cleanup = attachIdleMark(svg);
  notifyIntersection(true);
  svg.dispatchEvent(new Event("pointerenter"));
  expect(svg.dataset.idleMotion).toBe("greet");
  svg.dispatchEvent(new Event("pointerdown"));
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(935);
  expect(svg.dataset.idleMotion).toBeUndefined();
  expect(vi.getTimerCount()).toBe(1);
  notifyIntersection(false);
  expect(vi.getTimerCount()).toBe(0);
  svg.dispatchEvent(new Event("pointerenter"));
  expect(svg.dataset.idleMotion).toBeUndefined();
});

it("stops for hidden windows, offscreen identity, reduced motion and lite performance", async () => {
  cleanup = attachIdleMark(svg);
  notifyIntersection(true);
  vi.advanceTimersByTime(4000);
  expect(svg.dataset.idleMotion).toBe("breathe");
  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(svg.dataset.idleMotion).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(4000);
  expect(svg.dataset.idleMotion).toBe("greet");
  media.matches = true;
  media.dispatchEvent(new Event("change"));
  expect(svg.dataset.idleMotion).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
  media.matches = false;
  media.dispatchEvent(new Event("change"));
  document.documentElement.dataset.perfTier = "lite";
  await vi.advanceTimersByTimeAsync(10);
  expect(svg.dataset.idleMotion).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
  delete document.documentElement.dataset.perfTier;
  await vi.advanceTimersByTimeAsync(10);
  expect(vi.getTimerCount()).toBe(1);
  notifyIntersection(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("uses opt-in markup; the normal xMo mark and active tool keep their original state", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  media.matches = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MintAvatar, { size: 28 })));
    expect(host.querySelector(".mom-idle-pulse")).toBeNull();
    await act(async () => root.render(createElement(MintAvatar, { size: 28, idleMotion: true })));
    expect(host.querySelector(".mom-idle-pulse")).toBeTruthy();
    expect(host.querySelector("svg")?.dataset.state).toBe("idle");
    await act(async () => root.render(createElement(MintAvatar, { size: 28, idleMotion: true, motion: "read" })));
    expect(host.querySelector("svg")?.dataset.activity).toBe("read");
    expect(host.querySelector(".mom-idle-pulse")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

