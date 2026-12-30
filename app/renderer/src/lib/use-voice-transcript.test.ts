// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect, useRef, useState, type ChangeEvent, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { VoiceWaveform } from "../components/VoiceWaveform";
import { useVoiceTranscript } from "./use-voice-transcript";

const prefix = "保留原草稿";
const transcript = "转写的第一句。还有下一句。";
const complete = prefix + "\n" + transcript;
let host: HTMLDivElement;
let root: Root;
let append: (text: string) => void;
const commits: string[] = [];
const animations: { target: HTMLElement; animation: Animation }[] = [];
const field = () => host.querySelector("textarea")!;
const overlay = () => host.querySelector(".chat-input-field > .voice-reveal");

type Wave = Omit<ComponentProps<typeof VoiceWaveform>, "target">;

function Draft({ owner, active, wave }: { owner: string; active: boolean; wave?: Wave }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState(wave ? "" : prefix);
  const prepare = useVoiceTranscript(input, value, owner, active);
  useLayoutEffect(() => { commits.push(value); }, [value]);
  useLayoutEffect(() => { append = text => setValue(prepare(text)); });
  return createElement("div", { className: "input-card" },
    createElement("div", { className: "chat-input-field", ref: target }, createElement("textarea", {
      ref: input, className: "chat-input", value,
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => setValue(event.currentTarget.value),
    })),
    wave && !value && createElement(VoiceWaveform, { ...wave, target }));
}

function render(owner = "one", active = true, wave?: Wave) {
  act(() => root.render(createElement(Draft, { owner, active, wave })));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(function (this: HTMLElement) {
    // 由测试显式结束动画，避免依赖真实帧率或动画时长。
    const animation = new Animation();
    animation.play();
    // happy-dom 在 play 时就创建 finished。中断播放会按规范以 AbortError 拒绝它。
    void animation.finished.catch(error => { if (error.name !== "AbortError") throw error; });
    animations.push({ target: this, animation });
    return animation;
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  commits.length = 0;
  animations.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function receive() {
  render();
  Object.defineProperty(field(), "clientWidth", { value: 420 });
  act(() => append(transcript));
  expect(field().value).toBe(complete);
  expect(commits).toEqual([prefix, complete]);
}

it("commits one complete draft immediately and animates only the new text in a temporary visual layer", async () => {
  receive();
  const reveal = overlay()!;
  expect(reveal.getAttribute("aria-hidden")).toBe("true");
  expect(reveal.textContent).toContain(prefix);
  const targets = [...new Set(animations.map(item => item.target))];
  expect(targets.every(target => reveal.contains(target))).toBe(true);
  expect(targets.map(target => target.textContent).join("").trim()).toBe(transcript);
  await act(async () => { animations.forEach(({ animation }) => animation.finish()); });
  expect(overlay()).toBeNull();
  expect(field().value).toBe(complete);
  expect(commits).toEqual([prefix, complete]);
});

it.each(["keydown", "beforeinput"])("clears the reveal on %s without swallowing the edit", type => {
  receive();
  expect(overlay()).not.toBeNull();
  const event = type === "keydown" ? new KeyboardEvent(type, { key: "x", bubbles: true, cancelable: true })
    : new InputEvent(type, { inputType: "insertText", data: "x", bubbles: true, cancelable: true });
  act(() => { field().dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(false);
  expect(overlay()).toBeNull();
  expect(animations.every(({ animation }) => animation.playState === "idle")).toBe(true);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), complete + "x");
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(field().value).toBe(complete + "x");
  expect(overlay()).toBeNull();
});

it.each([
  { owner: "two", active: true },
  { owner: "one", active: false },
])("clears the reveal when the composer changes to owner=$owner active=$active with identical text", ({ owner, active }) => {
  receive();
  expect(overlay()).not.toBeNull();
  render(owner, active);
  expect(overlay()).toBeNull();
  expect(field().value).toBe(complete);
});

it("commits text without an overlay when reduced motion is requested", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("prefers-reduced-motion") }));
  receive();
  expect(animations).toHaveLength(0);
  expect(overlay()).toBeNull();
});

it("keeps emoji clusters together and caps the work for long transcripts", () => {
  render();
  Object.defineProperty(field(), "clientWidth", { value: 400 });
  const family = "👨‍👩‍👧‍👦";
  const words = family.repeat(400);
  act(() => append(words));
  expect(field().value).toBe(prefix + "\n" + words);
  expect(animations.length).toBeGreaterThan(0);
  expect(animations.length).toBeLessThanOrEqual(36);
  for (const { target } of animations) expect(target.textContent?.trim().replaceAll(family, "")).toBe("");
});

it("restores native text if the platform cancels a running animation", async () => {
  receive();
  await act(async () => animations.at(-1)!.animation.cancel());
  expect(overlay()).toBeNull();
  expect(field().value).toBe(complete);
});

it.each(["text first", "wave first", "pointerdown"])("hands an early one-character result to the text reveal (%s)", async end => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(420);
  if (!("clientWidth" in SVGSVGElement.prototype)) {
    Object.defineProperty(SVGSVGElement.prototype, "clientWidth", { configurable: true, value: 360 });
    onTestFinished(() => { Reflect.deleteProperty(SVGSVGElement.prototype, "clientWidth"); });
  }
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  const shape = (wave: Element) => wave.querySelector(".voice-transcription path:last-child")?.getAttribute("d");
  const level = vi.fn(() => 0.65);
  const recording = { startedAt: performance.now(), level };
  render("one", true, recording);
  advance(240);
  expect(level).toHaveBeenCalled();
  level.mockClear();
  render("one", true, { ...recording, stoppingAt: performance.now() });
  advance(32);
  const transcribing = host.querySelector('.chat-input-field .voice-waveform[data-phase="transcribing"]')!;
  const lastFrame = shape(transcribing);
  expect(lastFrame).toContain("M");

  act(() => append("好"));
  expect(field().value).toBe("好");
  expect(overlay()?.textContent).toBe("好");
  expect(host.querySelector(".voice-waveform")).toBeNull();
  const handoff = host.querySelector(".chat-input-field .voice-handoff")!;
  expect(shape(handoff)).toBe(lastFrame);
  advance(96);
  expect(handoff.isConnected).toBe(true);
  expect(shape(handoff)).not.toBe(lastFrame);
  if (end === "pointerdown") {
    act(() => { field().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
  } else {
    const wave = animations.find(item => item.target === handoff)!.animation;
    const text = animations.find(item => overlay()?.contains(item.target))!.animation;
    if (end === "text first") {
      await act(async () => text.finish());
      const current = shape(handoff);
      advance(48);
      expect(handoff.isConnected).toBe(true);
      expect(shape(handoff)).not.toBe(current);
      await act(async () => wave.finish());
    } else {
      await act(async () => wave.finish());
      expect(handoff.isConnected).toBe(false);
      expect(overlay()?.textContent).toBe("好");
      await act(async () => text.finish());
    }
  }
  expect(host.querySelector(".voice-handoff, .voice-reveal")).toBeNull();
  const stopped = shape(handoff);
  advance(240);
  expect(shape(handoff)).toBe(stopped);
  expect(level).not.toHaveBeenCalled();
  expect(commits).toEqual(["", "好"]);
  expect(field().value).toBe("好");
});
