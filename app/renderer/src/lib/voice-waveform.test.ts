import { expect, it } from "vitest";
import { VoiceEnvelope, waveformPath } from "./voice-waveform";

// 只检查条形位置和高度，不绑定条数、间距或小数精度。
function bars(envelope: VoiceEnvelope, width: number, reduced = false) {
  return waveformPath(envelope, width, reduced).split("M").slice(1).map(segment => {
    const [x, top, bottom] = segment.trim().split(/[\s,V]+/).map(Number) as [number, number, number];
    return { x, top, bottom, height: bottom - top };
  });
}

it("smooths both the onset and release, then clears the pulse from history", () => {
  const envelope = new VoiceEnvelope();
  const silent = waveformPath(envelope, 720, false);
  envelope.advance(1, 8);
  const onset = envelope.at(0);
  expect(onset).toBeGreaterThan(0);
  expect(onset).toBeLessThan(1);
  envelope.advance(1, 120);
  const peak = envelope.at(0);
  expect(peak).toBeGreaterThan(onset);
  envelope.advance(0, 8);
  expect(envelope.at(0)).toBeLessThan(peak);
  expect(envelope.at(0)).toBeGreaterThan(0);
  expect(waveformPath(envelope, 720, false)).not.toBe(silent);
  for (let i = 0; i < 120; i++) envelope.advance(0, 20);
  expect(envelope.at(0)).toBeCloseTo(0);
  expect(waveformPath(envelope, 720, false)).toBe(silent);
});

it("preserves the same syllables at different refresh rates, including fractional sample intervals", () => {
  const playback = (fps: number) => {
    const envelope = new VoiceEnvelope();
    for (const level of [0.8, 0.8, 0, 0.25]) {
      for (let i = 0; i < fps / 4; i++) envelope.advance(level, 1000 / fps);
    }
    return envelope;
  };
  const reference = playback(60);
  expect(reference.at(250)).toBeLessThan(reference.at(0));
  expect(reference.at(750)).toBeGreaterThan(reference.at(0));
  for (const fps of [24, 120, 144, 240]) {
    const actual = playback(fps);
    for (const age of [0, 13, 175, 233, 250, 375, 483, 750, 975]) {
      expect(actual.at(age), `${fps} Hz at ${age} ms`).toBeCloseTo(reference.at(age), 3);
    }
  }
});

it("spreads a pulse from the center to both sides and shows only current volume with reduced motion", () => {
  const envelope = new VoiceEnvelope();
  const peaks = (reduced = false) => {
    const wave = bars(envelope, 360, reduced);
    const peak = (from: number, to: number) =>
      Math.max(...wave.filter(bar => bar.x >= from && bar.x <= to).map(bar => bar.height));
    return { left: peak(0, 144), center: peak(170, 190), right: peak(216, 360) };
  };
  envelope.advance(0.8, 65);
  const initial = peaks();
  expect(initial.center).toBeGreaterThan(0);
  expect(initial.left).toBe(0);
  expect(initial.right).toBe(0);
  expect(peaks(true).left).toBeGreaterThan(0);
  envelope.advance(0, 230);
  const later = peaks();
  expect(later.left).toBeGreaterThan(later.center);
  expect(later.right).toBeGreaterThan(later.center);
  const reduced = peaks(true);
  expect(reduced.center).toBeLessThan(initial.center);
  expect(reduced.left).toBeLessThanOrEqual(reduced.center);
  expect(reduced.right).toBeLessThanOrEqual(reduced.center);
});

it.each([18, 56, 360, 1280])("keeps visible bars within the %i × 24 viewport even at peak volume", width => {
  const envelope = new VoiceEnvelope();
  envelope.advance(2, 1500);
  for (const reduced of [false, true]) {
    const wave = bars(envelope, width, reduced);
    expect(wave.length).toBeGreaterThan(1);
    expect(wave.some(bar => bar.height > 0)).toBe(true);
    expect(wave.every(({ x, top, bottom }) => x >= 0 && x <= width && top >= 0 && top <= bottom && bottom <= 24)).toBe(true);
  }
});
