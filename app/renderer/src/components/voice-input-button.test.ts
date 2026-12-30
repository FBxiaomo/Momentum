// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VoiceInputApi, VoiceInputResult } from "@shared/voice-input";
import { uiText } from "../lib/i18n";
import { startVoiceCapture, type VoiceCapture } from "../lib/voice-capture";
import { VoiceInputButton } from "./VoiceInputButton";
import { toastError } from "./ui/Toast";

vi.mock("../lib/voice-capture", () => ({ startVoiceCapture: vi.fn() }));
vi.mock("./ui/Toast", () => ({ toastError: vi.fn() }));

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

let host: HTMLDivElement, root: Root, input: HTMLTextAreaElement;
const start = vi.mocked(startVoiceCapture);
const stop = vi.fn<VoiceCapture["stop"]>();
const transcribe = vi.fn<VoiceInputApi["transcribe"]>();
const cancel = vi.fn(async () => {});
const onText = vi.fn();
const mic = () => host.querySelector<HTMLButtonElement>(".voice-input-trigger")!;
const status = () => host.querySelector('[role="status"]')?.textContent;
const error = () => vi.mocked(toastError).mock.lastCall?.[0];
const render = (owner = "test", active = true, callback = onText) =>
  act(async () => root.render(createElement(VoiceInputButton, { active, owner, onText: callback })));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  vi.stubGlobal("electronAPI", { voiceInput: {
    configured: async () => true, onConfigured: () => () => {}, transcribe, cancel,
  } });
  stop.mockResolvedValue(new ArrayBuffer(64));
  start.mockResolvedValue({ level: () => 0, stop });
  transcribe.mockResolvedValue({ ok: true, text: "转写内容" });
  host = document.body.appendChild(document.createElement("div"));
  host.className = "input-card";
  input = host.appendChild(document.createElement("textarea"));
  input.className = "chat-input";
  input.focus();
  root = createRoot(host.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function key(type: "keydown" | "keyup", key: string, options: KeyboardEventInit = {}, altGraph = false) {
  const event = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...options });
  // happy-dom 把所有 Alt 都报告成 AltGraph，显式区分这两种按键。
  const modifier = event.getModifierState.bind(event);
  event.getModifierState = name => name === "AltGraph" ? altGraph : modifier(name);
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
}

const chord = { ctrlKey: true, altKey: true };
const waitForHold = () => act(async () => { await vi.advanceTimersByTimeAsync(250); });
async function hold(second = "Alt") {
  key("keydown", second === "Alt" ? "Control" : "Alt", { ctrlKey: second === "Alt", altKey: second !== "Alt" });
  key("keydown", second, chord);
  await waitForHold();
}

it("matches the voice icon to the available action and ignores transcription after cancellation", async () => {
  const capture = pending<VoiceCapture>();
  const transcript = pending<VoiceInputResult>();
  start.mockReturnValueOnce(capture.promise);
  transcribe.mockReturnValueOnce(transcript.promise);
  await render();
  const icon = () => mic().querySelector("[data-icon]")?.getAttribute("data-icon");
  expect(icon()).toBe("microphone");
  await act(async () => mic().click());
  expect(icon()).toBe("cancel");
  expect(status()).toContain(uiText("voiceInput.permission"));
  const level = vi.fn(() => 0.4);
  await act(async () => capture.resolve({ level, stop }));
  expect(icon()).toBe("stop");
  expect(mic().querySelector(".voice-waveform")).not.toBeNull();
  expect(host.querySelector(".voice-input-status")).toBeNull();
  await hold();
  act(() => { key("keyup", "Control"); });
  expect(start).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  await act(async () => mic().click());
  expect(icon()).toBe("cancel");
  expect(mic().querySelector('.voice-waveform[data-phase="transcribing"] .voice-transcription')).not.toBeNull();
  expect(mic().querySelector(".voice-input-progress")).toBeNull();
  const writing = mic().querySelector(".voice-transcription path:last-child")!;
  const before = writing.getAttribute("d");
  expect(before).toMatch(/^M/);
  level.mockClear();
  await act(async () => { await vi.advanceTimersByTimeAsync(220); });
  expect(writing.getAttribute("d")).not.toBe(before);
  expect(level).not.toHaveBeenCalled();
  await act(async () => mic().click());
  expect(cancel).toHaveBeenCalledOnce();
  const stopped = writing.getAttribute("d");
  await act(async () => { await vi.advanceTimersByTimeAsync(220); });
  expect(writing.getAttribute("d")).toBe(stopped);
  expect(mic().querySelector(".voice-waveform")).toBeNull();
  expect(icon()).toBe("microphone");
  await act(async () => transcript.resolve({ ok: true, text: "cancelled result" }));
  expect(onText).not.toHaveBeenCalled();
});

it.each(["Control", "Alt"])("finishes once when %s is released, regardless of modifier order or repeats", async released => {
  const transcript = pending<VoiceInputResult>();
  transcribe.mockReturnValueOnce(transcript.promise);
  await render();
  await hold(released);
  expect(status()).toContain(uiText("voiceInput.recording"));
  expect(status()).toContain("Esc");
  expect(host.querySelectorAll("button")).toHaveLength(1);
  expect(host.querySelector('[role="status"]')?.classList.contains("sr-only")).toBe(true);
  key("keydown", released, { ...chord, repeat: true });
  key("keydown", released, chord);
  await waitForHold();
  expect(start).toHaveBeenCalledOnce();
  await act(async () => {
    key("keyup", released, { ctrlKey: released === "Alt", altKey: released === "Control" });
    key("keyup", released === "Alt" ? "Control" : "Alt");
  });
  expect(stop).toHaveBeenCalledOnce();
  expect(transcribe).toHaveBeenCalledOnce();
  expect(status()).toContain(uiText("voiceInput.transcribing"));
  const latest = vi.fn();
  await render("test", true, latest);
  await act(async () => transcript.resolve({ ok: true, text: "追加到草稿" }));
  expect(latest).toHaveBeenCalledExactlyOnceWith("追加到草稿");
  expect(onText).not.toHaveBeenCalled();
  expect(status()).toBeUndefined();
  expect(document.activeElement).toBe(input);
});

it("discards a quick tap and a late microphone grant after release", async () => {
  await render();
  key("keydown", "Alt", chord);
  key("keyup", "Alt");
  await waitForHold();
  expect(start).not.toHaveBeenCalled();
  const capture = pending<VoiceCapture>();
  start.mockReturnValueOnce(capture.promise);
  await hold();
  expect(status()).toContain(uiText("voiceInput.permission"));
  act(() => { key("keyup", "Control"); });
  expect(start.mock.calls[0]![0].aborted).toBe(true);
  await act(async () => capture.resolve({ level: () => 0, stop }));
  expect(status()).toBeUndefined();
  expect(transcribe).not.toHaveBeenCalled();
});

it("leaves other shortcuts, AltGr, IME, repeats and normal typing alone", async () => {
  await render();
  for (const options of [{ repeat: true }, { isComposing: true }, { shiftKey: true }, { metaKey: true }]) {
    key("keydown", "Alt", { ...chord, ...options });
    await waitForHold();
  }
  key("keydown", "Alt", chord, true);
  await waitForHold();
  key("keydown", "m", { ctrlKey: true, shiftKey: true, code: "KeyM" });
  key("keydown", "Alt", chord);
  const third = key("keydown", "k", chord);
  expect(third.defaultPrevented).toBe(false);
  await waitForHold();
  expect(start).not.toHaveBeenCalled();
  await hold();
  act(() => { expect(key("keydown", "k", chord).defaultPrevented).toBe(false); });
  key("keyup", "Alt");
  expect(start.mock.calls[0]![0].aborted).toBe(true);
  expect(transcribe).not.toHaveBeenCalled();
  expect(key("keydown", "Escape").defaultPrevented).toBe(false);
});

it("cancels with Escape during recording and rejects a late result after cancellation", async () => {
  await render();
  await hold();
  act(() => { expect(key("keydown", "Escape", chord).defaultPrevented).toBe(true); });
  key("keyup", "Alt");
  expect(stop).not.toHaveBeenCalled();
  const transcript = pending<VoiceInputResult>();
  transcribe.mockReturnValueOnce(transcript.promise);
  await hold();
  await act(async () => { key("keyup", "Alt"); });
  act(() => { key("keydown", "Escape"); });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(transcribe.mock.calls[0]![0]);
  await act(async () => transcript.resolve({ ok: true, text: "已取消" }));
  expect(onText).not.toHaveBeenCalled();
  expect(status()).toBeUndefined();
});

it("yields to open menus, settings and already handled keys, including keys claimed during bubbling", async () => {
  await render();
  const overlay = host.appendChild(document.createElement("div"));
  for (const name of ["composer-popover", "settings-overlay-v3 open"]) {
    overlay.className = name;
    await hold();
  }
  overlay.remove();
  input.addEventListener("keydown", event => event.preventDefault(), { once: true });
  key("keydown", "Alt", chord);
  await waitForHold();
  expect(start).not.toHaveBeenCalled();
  mic().focus();
  expect(key("keydown", "Enter", { repeat: true }).defaultPrevented).toBe(true);
  expect(key("keydown", "Enter", chord).defaultPrevented).toBe(true);
  expect(key("keydown", "Enter").defaultPrevented).toBe(false);
});

it("does not upload a pending audio flush after Escape, even if the time limit raced with keyup", async () => {
  const flush = pending<ArrayBuffer>();
  stop.mockReturnValueOnce(flush.promise);
  await render();
  await hold();
  act(() => {
    start.mock.calls[0]![1]();
    key("keyup", "Control");
    key("keydown", "Escape");
  });
  await act(async () => flush.resolve(new ArrayBuffer(64)));
  expect(stop).toHaveBeenCalledOnce();
  expect(transcribe).not.toHaveBeenCalled();
  expect(status()).toBeUndefined();
});

it("drops armed and active holds on blur, focus changes and deactivation", async () => {
  await render();
  key("keydown", "Alt", chord);
  act(() => { window.dispatchEvent(new Event("blur")); });
  await waitForHold();
  expect(start).not.toHaveBeenCalled();
  await hold();
  act(() => { window.dispatchEvent(new Event("blur")); });
  expect(start.mock.calls[0]![0].aborted).toBe(true);
  await hold();
  const other = host.appendChild(document.createElement("input"));
  act(() => other.focus());
  expect(start.mock.calls[1]![0].aborted).toBe(true);
  await hold();
  expect(start).toHaveBeenCalledTimes(2);
  input.focus();
  await hold();
  await render("test", false);
  expect(start.mock.calls[2]![0].aborted).toBe(true);
  await hold();
  expect(start).toHaveBeenCalledTimes(3);
  expect(transcribe).not.toHaveBeenCalled();
});

it("releases the microphone if the document becomes hidden while recording by click", async () => {
  await render();
  await act(async () => mic().click());
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(start.mock.calls[0]![0].aborted).toBe(true);
    expect(status()).toBeUndefined();
    expect(transcribe).not.toHaveBeenCalled();
  } finally {
    hidden.mockRestore();
  }
});

it("does not append a late transcript after switching drafts", async () => {
  const transcript = pending<VoiceInputResult>();
  transcribe.mockReturnValueOnce(transcript.promise);
  await render();
  await hold();
  await act(async () => { key("keyup", "Alt"); });
  await render("other");
  expect(cancel).toHaveBeenCalledOnce();
  await act(async () => transcript.resolve({ ok: true, text: "旧会话" }));
  expect(onText).not.toHaveBeenCalled();
});

it("keeps a single mic, a short hover hint and a settings path for unconfigured input", async () => {
  window.electronAPI.voiceInput.configured = async () => false;
  await render();
  act(() => { mic().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
  await waitForHold();
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(uiText("voiceInput.holdToRecord"));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => mic().click());
  expect(error()).toBe(uiText("voiceInput.error.unconfigured"));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelectorAll("button")).toHaveLength(1);
  expect(host.querySelector(".voice-input-settings, .voice-input-status")).toBeNull();
  await hold();
  expect(start).not.toHaveBeenCalled();
});

it("shows errors for blocked microphone access, empty audio and failed transcription, then recovers", async () => {
  await render();
  start.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
  await hold();
  expect(error()).toBe(uiText("voiceInput.error.permission"));
  stop.mockResolvedValueOnce(undefined);
  await hold();
  await act(async () => { key("keyup", "Alt"); });
  expect(error()).toBe(uiText("voiceInput.empty"));
  expect(transcribe).not.toHaveBeenCalled();
  transcribe.mockResolvedValueOnce({ ok: false, reason: "timeout" });
  await hold();
  await act(async () => { key("keyup", "Control"); });
  expect(error()).toBe(uiText("voiceInput.error.timeout"));
  await hold();
  expect(mic().dataset.error).toBe("false");
  await act(async () => { key("keyup", "Alt"); });
  expect(onText).toHaveBeenCalledExactlyOnceWith("转写内容");
});
