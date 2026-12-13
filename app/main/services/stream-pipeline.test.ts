import { afterEach, expect, it, vi } from "vitest";
import { batchStream, StreamReplay } from "./stream-pipeline";
import { desktopCodec } from "../../shared/desktop-stream";
import type { PiChatEvent } from "./event-bridge";

const partial = (text: string, sessionId = "s"): PiChatEvent => ({
  sessionId, type: "message", partial: true, timestamp: 11, activity: "text", blocks: [{ type: "text", text }],
});
afterEach(() => vi.useRealTimers());

it("paints immediately, coalesces cumulative messages and drains before control events", () => {
  vi.useFakeTimers();
  const events: PiChatEvent[] = [];
  const stream = batchStream(event => events.push(event));
  for (const text of ["a", "ab", "abc"]) stream.push(partial(text));
  expect(events).toEqual([partial("a")]);
  vi.advanceTimersByTime(24);
  expect(events.at(-1)).toEqual(partial("abc"));
  stream.push(partial("abcd"));
  const trigger = { sessionId: "s", type: "entry_appended" };
  stream.push(trigger);
  stream.push(partial("new"));
  stream.push({ ...partial("final"), partial: false });
  vi.runAllTimers();
  expect(events.slice(2)).toEqual([partial("abcd"), trigger, partial("new"), { ...partial("final"), partial: false }]);
});

it("keeps activity, tool, timestamp and session boundaries", () => {
  vi.useFakeTimers();
  const events: PiChatEvent[] = [];
  const stream = batchStream(e => events.push(e));
  const input: PiChatEvent[] = [partial("x"), partial("xy"), { ...partial("z"), activity: "thinking" },
    { ...partial("z"), activity: "tool" }, partial("other", "b"), { ...partial("other2", "b"), timestamp: 12 }];
  input.forEach(stream.push);
  stream.flush();
  expect(events).toEqual(input);
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds replay across sessions, keeping full snapshots and the correct sequence", () => {
  const replay = new StreamReplay(1024, 1500);
  for (let i = 1; i <= 5000; i++) replay.push("a", { ...partial("x".repeat(250)), eventSequence: i });
  expect(replay.get("a")).toEqual([{ ...partial("x".repeat(250)), eventSequence: 5000 }]);
  for (const key of ["b", "c", "d"]) replay.push(key, { ...partial("y".repeat(260), key), eventSequence: 1 });
  expect(replay.get("a")).toBeUndefined();
  expect(replay.get("d")).toHaveLength(1);
  replay.push("d", { ...partial("z".repeat(4000), "d"), eventSequence: 2 });
  expect(replay.get("d")).toBeUndefined();
  replay.clear();
  expect(replay.get("c")).toBeUndefined();
});

it("recovers from a missing delta and never applies one to the wrong window or session", () => {
  const encoder = desktopCodec(), decoder = desktopCodec();
  expect(decoder.decode(encoder.encode(partial("a")))).toEqual(partial("a"));
  const lost = encoder.encode(partial("ab"));
  expect(lost.blocks?.[0]?.text).toBe("b");
  expect(desktopCodec().decode(lost)).toBeUndefined();
  expect(decoder.decode(encoder.encode(partial("abc")))).toBeUndefined();
  expect(decoder.decode(encoder.encode(partial("b", "other")))).toEqual(partial("b", "other"));
  let recovered = false;
  for (let i = 4; i <= 28; i++) {
    const frame = partial("abc" + "x".repeat(i));
    const result = decoder.decode(encoder.encode(frame));
    if (result) { recovered = true; expect(result).toEqual(frame); }
  }
  expect(recovered).toBe(true);
  const end = { ...partial("end"), partial: false };
  expect(decoder.decode(encoder.encode(end))).toEqual(end);
  expect(encoder.encode(partial("end!")).baseFrame).toBeUndefined();
});

it("keeps 500 desktop updates below 10% of cumulative wire bytes without changing text", () => {
  const main = desktopCodec(), preload = desktopCodec();
  let full = 0, sent = 0;
  for (let i = 1; i <= 500; i++) {
    const input = partial("文".repeat(i * 20));
    const packet = main.encode(input);
    full += Buffer.byteLength(JSON.stringify(input));
    sent += Buffer.byteLength(JSON.stringify(packet));
    expect(preload.decode(packet)).toEqual(input);
  }
  expect(sent / full).toBeLessThan(0.1);
  console.info("Desktop stream JSON bytes", { full, sent });
});
