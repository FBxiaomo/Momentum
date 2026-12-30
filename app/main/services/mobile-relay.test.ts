import type { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MobileRelay } from "./mobile-relay";

interface Probe extends EventEmitter {
  readyState: number;
  open(): void;
  close(): void;
  terminate(): void;
}

const sockets: Probe[] = [];
vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  class WebSocket extends EventEmitter {
    static OPEN = 1;
    readyState = 0;
    constructor() {
      super();
      sockets.push(this);
    }
    open() { this.readyState = 1; this.emit("open"); }
    close() { this.readyState = 3; this.emit("close"); }
    // 刻意延迟 close 通知，模拟系统仍在清理旧连接时下一次拨号已开始。
    terminate = vi.fn(() => { this.readyState = 2; });
  }
  return { WebSocket };
});

const accept = vi.fn();
let relay: MobileRelay;
const bridgeId = "11111111-2222-3333-4444-555555555555";

beforeEach(() => {
  vi.useFakeTimers();
  sockets.length = 0;
  accept.mockClear();
  relay = new MobileRelay({ host: "127.0.0.1", port: 443, certificate: "", desktop: "", phone: "" }, accept);
  relay.start();
});

afterEach(() => {
  relay.stop();
  vi.useRealTimers();
});

function expectRetry(ms: number) {
  const before = sockets.length;
  vi.advanceTimersByTime(ms - 1);
  expect(sockets).toHaveLength(before);
  vi.advanceTimersByTime(1);
  expect(sockets).toHaveLength(before + 1);
  return sockets[before];
}

it("短时连接反复开合仍指数退避，稳定两个心跳周期后再恢复首重试", () => {
  let control = sockets[0];
  for (const delay of [1500, 3000, 6000, 12000, 24000, 30000, 30000]) {
    control.open();
    vi.advanceTimersByTime(500);
    control.close();
    expect(relay.online).toBe(false);
    control = expectRetry(delay);
  }
  control.open();
  for (let i = 0; i < 2; i++) {
    vi.advanceTimersByTime(25_000);
    control.emit("ping");
  }
  control.close();
  expectRetry(1500);
});

it("收到心跳后续期，长时间无心跳只终止一次，并保留此前的退避", () => {
  sockets[0].close();
  const control = expectRetry(1500);
  control.open();
  vi.advanceTimersByTime(25_000);
  control.emit("ping");
  vi.advanceTimersByTime(64_999);
  expect(control.terminate).not.toHaveBeenCalled();
  vi.advanceTimersByTime(65_001);
  expect(control.terminate).toHaveBeenCalledOnce();
  control.close();
  expectRetry(3000);
});

it("控制断线立即释放全部桥接名额，迟到的桥接不得交给新连接", () => {
  const first = sockets[0];
  first.open();
  for (let i = 0; i < 9; i++) first.emit("message", bridgeId.slice(0, -1) + i);
  expect(sockets).toHaveLength(9);
  const old = sockets.slice(1);
  first.close();
  for (const link of old) expect(link.terminate).toHaveBeenCalledOnce();
  const next = expectRetry(1500);
  next.open();
  first.emit("message", bridgeId);
  next.emit("message", bridgeId);
  expect(sockets).toHaveLength(11);
  old[0].open();
  old[0].close();
  sockets[10].open();
  expect(accept).toHaveBeenCalledExactlyOnceWith(sockets[10]);
});

it("停止后旧连接的回调不干扰再次启动，重复启动不会额外拨号", () => {
  const first = sockets[0];
  relay.stop();
  relay.start();
  relay.start();
  const current = sockets[1];
  current.open();
  first.open();
  first.emit("ping");
  first.close();
  expect(vi.getTimerCount()).toBe(1);
  expect(relay.online).toBe(true);
  current.close();
  relay.stop();
  vi.advanceTimersByTime(90_000);
  expect(sockets).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});
