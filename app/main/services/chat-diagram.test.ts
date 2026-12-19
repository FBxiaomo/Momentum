import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderChatDiagram } from "./chat-diagram";

const workers: WorkerStub[] = [];
class WorkerStub extends EventEmitter {
  constructor() { super(); workers.push(this); }
  unref = vi.fn(() => this.listenerCount("message"));
  terminate = vi.fn(async () => 0);
  postMessage = vi.fn(({ id, source }: { id: number; source: string }) => {
    if (source !== "timeout") queueMicrotask(() => this.emit("message", { id, svg: "<svg/>", summary: source }));
  });
}

vi.mock("node:worker_threads", () => ({ get Worker() { return WorkerStub; } }));
beforeEach(() => { workers.length = 0; vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); });

it("相同图表共用请求，最后一项结束二十秒后释放线程、监听和计时器", async () => {
  const [a, b] = await Promise.all([renderChatDiagram("first"), renderChatDiagram("first")]);
  expect(a).toEqual(b);
  expect(workers).toHaveLength(1);
  const worker = workers[0]!;
  expect(worker.unref).toHaveReturnedWith(1);
  expect(worker.postMessage).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(19_999);
  await renderChatDiagram("second");
  await vi.advanceTimersByTimeAsync(19_999);
  expect(worker.terminate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(worker.eventNames()).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

it("超时时清理失效线程和失败缓存，后续请求能新建线程", async () => {
  const rejected = expect(renderChatDiagram("timeout")).rejects.toThrow("timed out");
  const next = renderChatDiagram("third");
  await vi.advanceTimersByTimeAsync(10_000);
  await rejected;
  expect(workers[0]!.terminate).toHaveBeenCalledOnce();
  await expect(next).resolves.toMatchObject({ summary: "third" });
  expect(workers).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(vi.getTimerCount()).toBe(0);
});
