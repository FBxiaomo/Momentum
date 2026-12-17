/** 提示音的调度纪律：Web Audio 用假上下文替代，只验证「不出声/不叠加」的规则。 */
import { describe, expect, it } from "vitest";

class FakeParam {
  value = 0;
  setValueAtTime(): void { /* noop */ }
  linearRampToValueAtTime(): void { /* noop */ }
  exponentialRampToValueAtTime(): void { /* noop */ }
}

class FakeNode {
  connect(): void { /* noop */ }
  disconnect(): void { /* noop */ }
}

let started = 0;

class FakeAudioContext {
  state = "running";
  currentTime = 0;
  destination = new FakeNode();
  createGain() { return Object.assign(new FakeNode(), { gain: new FakeParam() }); }
  createBiquadFilter() { return Object.assign(new FakeNode(), { type: "lowpass", frequency: new FakeParam() }); }
  createOscillator() {
    return Object.assign(new FakeNode(), {
      type: "sine",
      frequency: new FakeParam(),
      start: () => { started += 1; },
      stop: () => { /* noop */ },
      onended: null as null | (() => void),
    });
  }
  resume() { return Promise.resolve(); }
}

globalThis.window = { AudioContext: FakeAudioContext } as never;

const { playNotificationSound, previewNotificationSound } = await import("./notification-sound");

describe("通知提示音", () => {
  it("「无」与未知音色不创建任何振荡器", () => {
    expect(playNotificationSound("none")).toBe(false);
    expect(playNotificationSound("bogus" as never)).toBe(false);
    expect(started).toBe(0);
  });

  it("500ms 内的重复触发被丢弃，试听不受该限制", () => {
    expect(playNotificationSound("default")).toBe(true);
    const afterFirst = started;
    expect(afterFirst).toBeGreaterThan(0);
    expect(playNotificationSound("default")).toBe(false);
    expect(started).toBe(afterFirst);
    expect(previewNotificationSound("crisp")).toBe(true);
    expect(started).toBeGreaterThan(afterFirst);
  });
});
