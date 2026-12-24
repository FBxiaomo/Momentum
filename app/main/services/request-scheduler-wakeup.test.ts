import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestPolicy } from "../../shared/request-policy";
import { ProviderQueue } from "./request-scheduler";

const policy = requestPolicy({ smart: false, concurrency: 1 });
const signal = () => new AbortController().signal;
const deadline = () => Date.now() + 5000;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
afterEach(() => { vi.useRealTimers(); });

it("hands a released slot to the oldest eligible request without advancing the clock", async () => {
  const q = new ProviderQueue(), admitted: number[] = [];
  const enter = () => q.enter(policy, 0, deadline(), signal(), () => {});
  const first = await enter();
  const second = enter().then(release => { admitted.push(2); return release; });
  const third = enter().then(release => { admitted.push(3); return release; });
  await vi.advanceTimersByTimeAsync(12);
  first(); first(); // stale duplicate releases must not create a phantom slot
  await vi.advanceTimersByTimeAsync(0);
  expect(admitted).toEqual([2]);
  (await second)();
  await vi.advanceTimersByTimeAsync(0);
  expect(admitted).toEqual([2, 3]);
  (await third)();
  expect(vi.getTimerCount()).toBe(0);
});

it("cannot miss a release made synchronously by the wait observer", async () => {
  const q = new ProviderQueue();
  const first = await q.enter(policy, 0, deadline(), signal(), () => {});
  let done = false;
  const pending = q.enter(policy, 0, deadline(), signal(), first).then(release => { done = true; release(); });
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toBe(true);
  await pending;
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves cooldown on wake and removes aborted waiters and deadlines", async () => {
  const q = new ProviderQueue(), aborted = new AbortController();
  const occupied = await q.enter(policy, 0, deadline(), signal(), () => {});
  const cancelled = q.enter(policy, 0, deadline(), aborted.signal, () => {});
  const check = expect(cancelled).rejects.toThrow();
  aborted.abort(); await check;
  q.record(policy, "neutral", 320);
  const admission = vi.fn();
  const queued = q.enter(policy, 0, deadline(), signal(), () => {}).then(release => { admission(); release(); });
  occupied();
  await vi.advanceTimersByTimeAsync(319);
  expect(admission).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await queued;
  expect(admission).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("expires a queued request without waiting for the occupied slot to finish", async () => {
  const q = new ProviderQueue();
  const occupied = await q.enter(policy, 0, deadline(), signal(), () => {});
  const check = expect(q.enter(policy, 0, Date.now() + 409, signal(), () => {})).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(409);
  await check; occupied();
  expect(vi.getTimerCount()).toBe(0);
});
