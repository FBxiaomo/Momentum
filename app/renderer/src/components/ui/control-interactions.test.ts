// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Select } from "../Select";
import { DiscreteSlider, ThinkingEffortSlider } from "./ThinkingEffortSlider";
import { Tooltip } from "./Tooltip";

const options = ["low", "medium", "high"].map(value => ({ value, label: value }));
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps a bottom-right listbox within the viewport and navigates from the selected option", () => {
  const onChange = vi.fn();
  act(() => root.render(createElement(Select, { options, value: "medium", onChange })));
  const trigger = host.querySelector("button")!;
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(window.innerWidth - 80, window.innerHeight - 32, 80, 32));
  act(() => trigger.click());
  const panel = document.querySelector<HTMLElement>('[role="listbox"]')!;
  Object.defineProperties(panel, { offsetWidth: { value: 180 }, scrollHeight: { value: 136 } });
  act(() => { window.dispatchEvent(new Event("resize")); });
  expect(panel.dataset.side).toBe("above");
  expect(panel.style.left).toBe((window.innerWidth - 188) + "px");
  expect(document.activeElement?.textContent).toBe("medium");
  const key = (key: string) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
  key("End");
  expect(document.activeElement?.textContent).toBe("high");
  key("ArrowDown");
  expect(document.activeElement?.textContent).toBe("low");
  key("Escape");
  expect(document.activeElement).toBe(trigger);
  expect(panel.isConnected).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  act(() => trigger.click());
  act(() => document.querySelector<HTMLButtonElement>('[role="option"]')!.click());
  expect(onChange).toHaveBeenCalledWith("low");
  expect(document.activeElement).toBe(trigger);
});

it("does not let an old hide timer remove a tooltip after re-entry", () => {
  vi.useFakeTimers();
  act(() => root.render(createElement(Tooltip, { tip: "Help", children: createElement("button") })));
  const button = host.querySelector("button")!;
  const hover = (type: string) => act(() => { button.dispatchEvent(new MouseEvent(type, { bubbles: true })); });
  hover("mouseover");
  act(() => { vi.advanceTimersByTime(200); });
  expect(document.querySelector('[role="tooltip"]')?.parentElement).toBe(document.body);
  hover("mouseout");
  act(() => { vi.advanceTimersByTime(100); });
  hover("mouseover");
  act(() => { vi.advanceTimersByTime(500); });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Help");
  act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

it("ignores unrelated pointers and does not commit a cancelled drag at the origin", () => {
  const onChange = vi.fn();
  act(() => root.render(createElement(ThinkingEffortSlider, { options, value: "medium", onChange, ariaLabel: "Level" })));
  const track = host.querySelector<HTMLElement>('[role="slider"]')!;
  const rail = host.querySelector<HTMLElement>(".effort-slider-track")!;
  const thumb = host.querySelector<HTMLElement>(".effort-slider-thumb")!;
  vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 220, 20));
  vi.spyOn(thumb, "getBoundingClientRect").mockReturnValue(new DOMRect(98, -2, 24, 24));
  const pointer = (type: string, pointerId: number, clientX: number) => act(() => {
    track.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, clientX, clientY: 10, button: 0 }));
  });
  pointer("pointerdown", 1, 110);
  expect(host.querySelector(".is-dragging")).not.toBeNull();
  pointer("pointermove", 2, 0);
  pointer("pointercancel", 1, 0);
  expect(host.querySelector(".is-dragging")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  pointer("pointerdown", 3, 110);
  pointer("pointerup", 3, 210);
  expect(onChange).toHaveBeenCalledExactlyOnceWith("high");
});

it("tracks the pointer between numeric stops, then snaps without effort-specific highlights", () => {
  const values = Array.from({ length: 9 }, (_, i) => String(90 + i * 5));
  const onChange = vi.fn();
  const render = (value: string) => act(() => root.render(createElement(DiscreteSlider, {
    options: values.map(v => ({ value: v, label: v + "%" })), value, onChange, numericValues: true, ariaLabel: "Scale",
  })));
  render("100");
  const slider = host.querySelector<HTMLElement>('[role="slider"]')!;
  const rail = host.querySelector<HTMLElement>(".effort-slider-track")!;
  const thumb = host.querySelector<HTMLElement>(".effort-slider-thumb")!;
  expect(host.querySelectorAll(".effort-slider-stop")).toHaveLength(9);
  vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 210, 10));
  vi.spyOn(thumb, "getBoundingClientRect").mockReturnValue(new DOMRect(52.5, -7, 5, 24));
  const pointer = (type: string, clientX: number) => act(() => {
    slider.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX, clientY: 5, button: 0 }));
  });
  pointer("pointerdown", 55);
  pointer("pointermove", 119);
  expect(onChange).toHaveBeenLastCalledWith("115");
  render("115");
  const between = thumb.style.left;
  expect(host.querySelector(".is-dragging")).not.toBeNull();
  pointer("pointerup", 119);
  expect(thumb.style.left).not.toBe(between);
  expect(slider.getAttribute("aria-valuetext")).toBe("115%");
  render("130");
  expect(host.querySelector(".is-max")).toBeNull();
  expect(slider.getAttribute("aria-valuemax")).toBe("130");
});
