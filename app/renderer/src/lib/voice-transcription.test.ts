import { expect, it } from "vitest";
import { transcriptionPaths } from "./voice-transcription";
import { VoiceEnvelope, waveformPath } from "./voice-waveform";

function signal() {
  const trace = new VoiceEnvelope();
  trace.advance(0.23, 460);
  trace.advance(0.72, 130);
  trace.advance(0.25, 76);
  return trace;
}

it.each([18, 56, 140, 640, 1200])("joins the last captured wave to the processing strands without a blink at %i px", width => {
  const envelope = signal();
  const liveWidth = width > 160 ? width - 44 : width;
  const draw = (ms: number) => transcriptionPaths(width, liveWidth, ms, false, envelope);
  const last = waveformPath(envelope, liveWidth, false);
  expect(draw(0)).toMatchObject({ live: last, dissolve: 0, ink: 0 });
  expect(draw(100).live).not.toBe(last);
  let previous = draw(0);
  for (let ms = 8; ms < 680; ms += 8) {
    const shape = draw(ms);
    expect(shape.dissolve).toBeGreaterThanOrEqual(previous.dissolve);
    expect(shape.ink).toBeGreaterThanOrEqual(previous.ink);
    expect(1 - shape.dissolve + shape.ink).toBeGreaterThan(0.95);
    expect(shape.dissolve >= 1 || shape.live.startsWith("M")).toBe(true);
    expect(shape.front.startsWith("M")).toBe(true);
    expect(shape.veil.endsWith("Z")).toBe(true);
    expect(Object.values(shape).join("")).not.toMatch(/NaN|Infinity/);
    previous = shape;
  }
  expect(previous).toMatchObject({ ink: 1, dissolve: 1, live: "" });
  expect(waveformPath(envelope, liveWidth, false)).toBe(last);
});

it("keeps the processing animation moving without presenting new microphone activity", () => {
  const a = transcriptionPaths(640, 596, 1550, false, signal());
  const b = transcriptionPaths(640, 596, 1810, false, signal());
  for (const line of ["front", "middle", "back"] as const) {
    expect(a[line]).not.toBe(b[line]);
    const points = [...b[line].matchAll(/[ML]([\d.]+) ([\d.]+)/g)];
    expect(points.length).toBeGreaterThan(12);
    expect(points.every(([, x, y]) => Number(x) >= 0 && Number(x) <= 640 && Number(y) > 0 && Number(y) < 24)).toBe(true);
    expect(points[0]![2]).toBe("12.00");
    expect(points.at(-1)![2]).toBe("12.00");
  }
  expect(a).toEqual(transcriptionPaths(640, 596, 1550, false, new VoiceEnvelope()));
});

it("shows the final untimed shape immediately with reduced motion", () => {
  const still = transcriptionPaths(160, 160, 0, true, signal());
  expect(still).toMatchObject({ live: "", ink: 1, dissolve: 1 });
  expect(still).toEqual(transcriptionPaths(160, 160, 9200, true, signal()));
});
