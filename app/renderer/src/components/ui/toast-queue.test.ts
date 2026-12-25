import { describe, it, expect, vi } from "vitest";
import { createToastQueue } from "./toast-queue";

describe("toast sequencing", () => {
  it("queues bursts and preserves order", () => {
    const q = createToastQueue();
    q.enqueue("a"); q.enqueue("b"); q.enqueue("c"); q.finish(q.snapshot()!.id);
    expect(q.snapshot()?.message).toBe("b"); q.finish(q.snapshot()!.id); expect(q.snapshot()?.message).toBe("c");
  });
  it("a true error preempts notices and ignores an expired prior timer", () => {
    const q = createToastQueue(); q.enqueue("a"); const id = q.snapshot()!.id; q.enqueue("b"); q.enqueue("error", "error");
    q.finish(id); q.enqueue("c"); expect(q.snapshot()?.message).toBe("error");
    q.finish(q.snapshot()!.id); expect(q.snapshot()?.message).toBe("a");
  });
  it("suppresses duplicates but distinguishes marks, and does not starve errors", () => {
    const q = createToastQueue(); q.enqueue("a"); q.enqueue("a"); q.enqueue("a", "notice", "branch");
    q.enqueue("e", "error"); q.enqueue("f", "error"); q.enqueue("f", "error");
    const seen = []; while (q.snapshot()) { seen.push(q.snapshot()!.message); q.finish(q.snapshot()!.id); }
    expect(seen).toEqual(["e", "f", "a", "a"]);
  });
  it("bounds accumulated low-priority messages, ignores blanks and unsubscribes", () => {
    const q = createToastQueue(); const fn = vi.fn(); const stop = q.subscribe(fn);
    q.enqueue(" "); expect(fn).not.toHaveBeenCalled(); q.enqueue("start"); stop();
    for (let i = 0; i < 20; i++) q.enqueue(String(i)); let n = 0;
    while (q.snapshot()) { n++; q.finish(q.snapshot()!.id); }
    expect(n).toBe(7); expect(fn).toHaveBeenCalledTimes(1);
  });
});
