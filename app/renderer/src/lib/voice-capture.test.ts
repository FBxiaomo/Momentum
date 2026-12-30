import { afterEach, expect, it, vi } from "vitest";
import { voiceMaxSeconds, voiceSampleRate, voiceWavHeaderBytes } from "@shared/voice-input";
import { encodeVoiceWav, startVoiceCapture } from "./voice-capture";

afterEach(() => vi.unstubAllGlobals());

// 通过内存端口连接实际的音频处理器和采集代码。
async function microphone() {
  const controller = new AbortController();
  const onLimit = vi.fn();
  const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const close = vi.fn(async () => {});
  const port = {
    onmessage: (_event: { data: Float32Array | null }) => {},
    postMessage: () => processorPort.onmessage(),
    close: vi.fn(),
  };
  const processorPort = {
    onmessage: () => {},
    postMessage: (data: Float32Array | null) => port.onmessage({ data }),
  };
  let processor!: { process(inputs: Float32Array[][]): boolean };
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
  vi.stubGlobal("AudioWorkletProcessor", class { port = processorPort; });
  vi.stubGlobal("registerProcessor", (name: string, Processor: new () => typeof processor) => {
    expect(name).toBe("voice-pcm-capture");
    processor = new Processor();
  });
  vi.stubGlobal("AudioContext", class {
    audioWorklet = { addModule: import.meta.glob("./voice-input.worklet.js")["./voice-input.worklet.js"] };
    createMediaStreamSource = () => ({ connect: (node: unknown) => node, disconnect() {} });
    async resume() {}
    close = close;
  });
  vi.stubGlobal("AudioWorkletNode", class { port = port; connect() {} disconnect() {} });
  vi.resetModules();
  const capture = await startVoiceCapture(controller.signal, onLimit, vi.fn());
  return { capture, feed: (pcm: Float32Array) => processor.process([[pcm]]), controller, track, close, onLimit };
}

it("updates every 32 ms, gates noise, and responds immediately to soft and loud speech", async () => {
  const { feed, capture } = await microphone();
  const block = voiceSampleRate * 0.032;
  feed(new Float32Array(block - 1).fill(0.02));
  expect(capture.level()).toBe(0);
  feed(Float32Array.of(0.02));
  const soft = capture.level();
  expect(soft).toBeGreaterThan(0.15);
  feed(new Float32Array(block).fill(-0.1));
  expect(capture.level()).toBeGreaterThan(soft);
  expect(capture.level()).toBeLessThan(1);
  feed(new Float32Array(block).fill(1));
  expect(capture.level()).toBe(1);
  feed(new Float32Array(block).fill(0.002));
  expect(capture.level()).toBe(0);
  await capture.stop();
});

it("preserves PCM through block boundaries and the final partial block", async () => {
  const { feed, capture, track, close } = await microphone();
  const samples = Float32Array.from({ length: 1243 }, (_, i) => Math.sin(i / 9) * 0.2);
  for (let i = 0; i < samples.length; i += 128) feed(samples.subarray(i, i + 128));
  const wav = await capture.stop();
  expect(wav?.byteLength).toBe(voiceWavHeaderBytes + samples.length * 2);
  expect(wav).toEqual(encodeVoiceWav([samples]));
  expect(feed(Float32Array.of(1))).toBe(false);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it("limits recording once and discards captured audio on cancellation", async () => {
  const { feed, capture, onLimit, controller, track, close } = await microphone();
  feed(new Float32Array(voiceSampleRate * voiceMaxSeconds + 512));
  expect(onLimit).toHaveBeenCalledOnce();
  controller.abort();
  expect(await capture.stop()).toBeUndefined();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
