// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { startVoiceCapture, type VoiceCapture } from "../lib/voice-capture";
import { VoiceInputButton } from "./VoiceInputButton";

vi.mock("../lib/voice-capture", () => ({ startVoiceCapture: vi.fn() }));

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it("matches the voice icon to the available action and ignores transcription after cancellation", async () => {
  const capture = pending<VoiceCapture>();
  const transcript = pending<{ ok: true; text: string }>();
  const cancel = vi.fn(async () => {});
  const onText = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { voiceInput: {
    configured: async () => true, onConfigured: () => () => {},
    transcribe: () => transcript.promise, cancel,
  } });
  const media = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
  vi.mocked(startVoiceCapture).mockReturnValueOnce(capture.promise);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(VoiceInputButton, { active: true, owner: "test", onText })));
    const button = host.querySelector<HTMLButtonElement>(".voice-input-trigger")!;
    const icon = () => button.querySelector("svg")?.getAttribute("data-icon");
    expect(icon()).toBe("microphone");
    await act(async () => button.click());
    expect(icon()).toBe("cancel");
    await act(async () => capture.resolve({ level: () => 0, stop: async () => new ArrayBuffer(64) }));
    expect(icon()).toBe("stop");
    expect(host.querySelector(".voice-input-wave")).not.toBeNull();
    await act(async () => button.click());
    expect(icon()).toBe("cancel");
    expect(host.querySelector(".voice-input-wave")).toBeNull();
    await act(async () => button.click());
    expect(cancel).toHaveBeenCalledOnce();
    expect(icon()).toBe("microphone");
    await act(async () => transcript.resolve({ ok: true, text: "cancelled result" }));
    expect(onText).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    if (media) Object.defineProperty(navigator, "mediaDevices", media);
    else Reflect.deleteProperty(navigator, "mediaDevices");
    vi.unstubAllGlobals();
  }
});
