import { afterEach, expect, it, vi } from "vitest";
import { SendProbes } from "./send-probes";
import { MACHINE_CACHE_MS } from "./memory-source";

afterEach(() => { vi.useRealTimers(); });

it("shares cold probes across simultaneous sends and expires from completion", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const run = vi.fn(async () => {
    await wait;
    return { fingerprint: "m", section: "profile" };
  });
  const probes = new SendProbes(run);
  const first = probes.machine();
  vi.advanceTimersByTime(MACHINE_CACHE_MS + 1);
  expect(probes.machine()).toBe(first);
  finish();
  expect(await first).toMatchObject({ section: "profile" });
  expect(probes.machine()).toBe(first);
  vi.advanceTimersByTime(MACHINE_CACHE_MS);
  await probes.machine();
  expect(run).toHaveBeenCalledTimes(2);
});

it("keeps projects separate, retries failed probes and stops on close", async () => {
  vi.useFakeTimers();
  const run = vi.fn(async () => ({ signal: "project", hasContent: true }));
  run.mockRejectedValueOnce(new Error("unavailable"));
  const probes = new SendProbes(run);
  expect(await probes.evidence("a")).toBeUndefined();
  expect(await probes.evidence("b")).toMatchObject({ signal: "project" });
  expect(await probes.evidence("a")).toBeUndefined();
  vi.advanceTimersByTime(10_001);
  expect(await probes.evidence("a")).toMatchObject({ signal: "project" });
  probes.close();
  expect(await probes.evidence("b")).toBeUndefined();
  expect(run).toHaveBeenCalledTimes(3);
});

it("lets a pending probe release its caller when the app closes", async () => {
  const probes = new SendProbes((_input, signal) => new Promise(resolve => {
    signal.addEventListener("abort", () => resolve(undefined));
  }));
  const pending = probes.machine();
  probes.close();
  expect(await pending).toBeUndefined();
});
