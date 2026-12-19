import path from "node:path";
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";

export interface RenderedDiagram {
  svg: string;
  summary: string;
}

const WORKER_IDLE_TTL_MS = 20_000;
const REQUEST_TIMEOUT_MS = 10_000;

/** Layout runs off the Electron UI thread and never evaluates user-supplied scripts. */
const recentlyRendered = new Map<string, Promise<RenderedDiagram>>();

let sharedWorker: Worker | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let nextRequestId = 0;
let queue: Promise<void> = Promise.resolve();
const pendingRequests = new Map<number, {
  resolve: (value: RenderedDiagram) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}>();

function clearIdleTimer(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function disposeWorker(reason?: Error): void {
  clearIdleTimer();
  const worker = sharedWorker;
  sharedWorker = null;
  if (worker) {
    worker.removeAllListeners();
    void worker.terminate().catch(error => console.warn("[diagram] 释放图表线程失败", error));
  }
  if (pendingRequests.size > 0) {
    const err = reason ?? new Error("Diagram worker stopped");
    for (const entry of pendingRequests.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pendingRequests.clear();
  }
}

function scheduleIdleDispose(): void {
  clearIdleTimer();
  if (pendingRequests.size > 0 || !sharedWorker) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (pendingRequests.size === 0) disposeWorker();
  }, WORKER_IDLE_TTL_MS);
  idleTimer.unref?.();
}

function ensureWorker(): Worker {
  if (sharedWorker) return sharedWorker;
  const bundled = path.join(__dirname, "chat-diagram-worker.cjs");
  const unpacked = bundled.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
  const worker = new Worker(existsSync(unpacked) ? unpacked : bundled);
  worker.on("message", (value: { id?: number; svg?: string; summary?: string; error?: string }) => {
    const id = value?.id;
    if (typeof id !== "number") return;
    const entry = pendingRequests.get(id);
    if (!entry) return;
    pendingRequests.delete(id);
    clearTimeout(entry.timer);
    if (value.error) entry.reject(new Error(value.error));
    else entry.resolve({ svg: String(value.svg ?? ""), summary: String(value.summary ?? "") });
    scheduleIdleDispose();
  });
  worker.on("error", (error) => {
    disposeWorker(error instanceof Error ? error : new Error(String(error)));
  });
  worker.on("exit", () => {
    disposeWorker(new Error("Diagram worker stopped"));
  });
  // 添加消息监听会重新引用端口，注册完再释放事件循环引用。
  worker.unref();
  sharedWorker = worker;
  return worker;
}

export async function renderChatDiagram(source: string): Promise<RenderedDiagram> {
  if (typeof source !== "string" || source.length > 32000) throw new Error("Diagram source is too large");
  const cached = recentlyRendered.get(source);
  if (cached) return cached;
  const pending = enqueueRender(source);
  if (recentlyRendered.size >= 16) recentlyRendered.delete(recentlyRendered.keys().next().value!);
  recentlyRendered.set(source, pending);
  try {
    return await pending;
  } catch (error) {
    if (recentlyRendered.get(source) === pending) recentlyRendered.delete(source);
    throw error;
  }
}

function enqueueRender(source: string): Promise<RenderedDiagram> {
  const task = queue.then(() => renderInWorker(source), () => renderInWorker(source));
  queue = task.then(() => undefined, () => undefined);
  return task;
}

function renderInWorker(source: string): Promise<RenderedDiagram> {
  clearIdleTimer();
  const worker = ensureWorker();
  const id = ++nextRequestId;
  return new Promise<RenderedDiagram>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      const err = new Error("Diagram layout timed out");
      disposeWorker(err);
      reject(err);
    }, REQUEST_TIMEOUT_MS);
    timer.unref?.();
    pendingRequests.set(id, { resolve, reject, timer });
    try {
      worker.postMessage({ id, source });
    } catch (error) {
      clearTimeout(timer);
      pendingRequests.delete(id);
      disposeWorker(error instanceof Error ? error : new Error(String(error)));
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
