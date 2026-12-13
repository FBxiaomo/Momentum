import type { PiChatEvent } from "./event-bridge";
import { estimateBytes } from "./app-event-bus";

function samePartial(a: PiChatEvent, b: PiChatEvent) {
  return a.partial && b.partial && a.type === "message" && b.type === "message"
    && a.chatId === b.chatId && a.sessionId === b.sessionId && a.timestamp === b.timestamp && a.activity === b.activity;
}

// Preserve the first paint and all boundaries. Only adjacent, cumulative snapshots
// of the same block can replace each other, never tool output or control events.
export function batchStream(send: (e: PiChatEvent) => void) {
  let pending: PiChatEvent | undefined;
  let previous: PiChatEvent | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!pending) return;
    const item = pending;
    pending = undefined;
    previous = item;
    last = Date.now();
    send(item);
  };
  const push = (event: PiChatEvent) => {
    if (!event.partial || event.type !== "message" || event.activity === "tool") {
      flush();
      previous = undefined;
      send(event);
      return;
    }
    if (pending && !samePartial(pending, event)) flush();
    pending = event;
    const wait = 24 - (Date.now() - last);
    if (!previous || !samePartial(previous, event) || wait <= 0) flush();
    else timer ??= setTimeout(flush, wait);
  };
  return { push, flush };
}

type Replay = PiChatEvent & { eventSequence: number };
interface Bucket { events: Replay[]; sizes: number[]; bytes: number }
export class StreamReplay {
  private buckets = new Map<string, Bucket>();
  private total = 0;
  constructor(private perSession = 4 * 1024 * 1024, private max = 16 * 1024 * 1024) {}
  get(key: string) { return this.buckets.get(key)?.events; }
  delete(key: string) {
    this.total -= this.buckets.get(key)?.bytes ?? 0;
    this.buckets.delete(key);
  }
  clear() { this.buckets.clear(); this.total = 0; }
  push(key: string, event: Replay) {
    const bucket: Bucket = this.buckets.get(key) ?? { events: [], sizes: [], bytes: 0 };
    const last = bucket.events.at(-1);
    if (last && samePartial(last, event)) {
      const n = bucket.sizes.pop()!;
      bucket.events.pop();
      bucket.bytes -= n;
      this.total -= n;
    }
    const size = estimateBytes(event, this.perSession) + 64;
    if (size > this.perSession) {
      // A replay ending before an omitted settlement could resurrect stale output.
      this.delete(key);
      return;
    }
    this.buckets.delete(key);
    this.buckets.set(key, bucket);
    this.total += size;
    bucket.bytes += size;
    bucket.sizes.push(size);
    bucket.events.push(event);
    while (bucket.events.length > 500 || bucket.bytes > this.perSession) {
      const n = bucket.sizes.shift()!;
      bucket.events.shift();
      bucket.bytes -= n;
      this.total -= n;
    }
    while (this.total > this.max) this.delete(this.buckets.keys().next().value!);
  }
}
