import path from "node:path";
/**
 * 并发执行 — 从 omp 移植，纯 JS，零依赖
 */

export interface ParallelResult<R> {
  results: (R | undefined)[];
  aborted: boolean;
}

function promiseWithResolvers<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

export function normalizeConcurrencyLimit(max: number): number {
  const n = Number.isFinite(max) ? Math.trunc(max) : 0;
  return n > 0 ? n : 0;
}

export async function mapWithConcurrencyLimit<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number, signal: AbortSignal) => Promise<R>,
  signal?: AbortSignal,
): Promise<ParallelResult<R>> {
  const limit = Math.max(1, Math.min(Math.max(1, normalizeConcurrencyLimit(concurrency) || items.length), items.length));
  const results: (R | undefined)[] = new Array(items.length);
  let nextIndex = 0;

  const abortController = new AbortController();
  const workerSignal = signal ? AbortSignal.any([signal, abortController.signal]) : abortController.signal;

  let rejectFirst: (error: unknown) => void;
  const firstErrorPromise = new Promise<never>((_, reject) => { rejectFirst = reject; });

  const worker = async (): Promise<void> => {
    while (true) {
      if (workerSignal.aborted) return;
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index], index, workerSignal);
      } catch (error) {
        if (!workerSignal.aborted) {
          abortController.abort();
          rejectFirst(error);
          throw error;
        }
      }
    }
  };

  const workers = Array.from({ length: limit }, () => worker());

  try {
    await Promise.race([Promise.all(workers), firstErrorPromise]);
  } catch (error) {
    // A failed batch owns its workers until their abort/cleanup completes. Rejecting
    // early makes the caller report a terminal state while sibling work still runs.
    await Promise.allSettled(workers);
    if (signal?.aborted) return { results, aborted: true };
    throw error;
  }

  return { results, aborted: signal?.aborted ?? false };
}

export class Semaphore {
  #max: number;
  #current = 0;
  #queue: Array<() => void> = [];

  constructor(max: number) {
    const n = normalizeConcurrencyLimit(max);
    this.#max = n > 0 ? n : Number.POSITIVE_INFINITY;
  }

  async acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error("Semaphore acquire aborted");
    if (this.#current < this.#max) { this.#current++; return; }
    const { promise, resolve, reject } = promiseWithResolvers<void>();
    let waiter: () => void = resolve;
    if (signal) {
      const onAbort = () => {
        const idx = this.#queue.indexOf(waiter);
        if (idx >= 0) this.#queue.splice(idx, 1);
        reject(new Error("Semaphore acquire aborted"));
      };
      waiter = () => { signal.removeEventListener("abort", onAbort); resolve(); };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    this.#queue.push(waiter);
    return promise;
  }

  release(): void {
    if (this.#current > 0) this.#current--;
    if (this.#current < this.#max) {
      const next = this.#queue.shift();
      if (next) { this.#current++; next(); }
    }
  }
}

/** Resolve references within the batch before starting any work. */
export function taskDependencies(tasks: ReadonlyArray<{ taskId?: string; dependsOn?: string[] }>): number[][] {
  const ids = new Map<string, number>();
  tasks.forEach((task, index) => {
    if (task.taskId) {
      if (ids.has(task.taskId)) throw Error("Duplicate task ID: " + task.taskId);
      ids.set(task.taskId, index);
    }
  });
  const dependencies = tasks.map(task => [...new Set(task.dependsOn ?? [])].map(id => {
    const index = ids.get(id);
    if (index === undefined) throw Error("Unknown task dependency: " + id);
    return index;
  }));
  const visiting = new Set<number>();
  const visited = new Set<number>();
  function visit(index: number) {
    if (visiting.has(index)) throw Error("Circular task dependency");
    if (visited.has(index)) return;
    visiting.add(index);
    dependencies[index]!.forEach(visit);
    visiting.delete(index);
    visited.add(index);
  }
  dependencies.forEach((_deps, index) => visit(index));
  return dependencies;
}


export const MAX_ACTIVE_AGENTS = 8;
type WaitReason = "dependency" | "conflict" | "capacity";
interface Slot {
  batch: symbol;
  limit: number;
  paths: string[];
  start: () => void;
  waiting: (reason: WaitReason) => void;
}

// Reservations are scheduling hints, never filesystem permissions.
export function writeTargets(cwd: string, paths?: string[]): string[] {
  return (paths?.length ? paths : ["."]).map(value => {
    const absolute = path.resolve(cwd, value);
    return process.platform === "win32" || process.platform === "darwin" ? absolute.toLowerCase() : absolute;
  });
}

export function withinTarget(target: string, file: string): boolean {
  return target === file || file.startsWith(target.endsWith(path.sep) ? target : target + path.sep);
}

function overlaps(a: string[], b: string[]) {
  return a.some(x => b.some(y => withinTarget(x, y) || withinTarget(y, x)));
}

export class AgentPool {
  private active = new Set<Slot>();
  private queue = new Set<Slot>();
  constructor(private capacity = MAX_ACTIVE_AGENTS) {}

  acquire(batch: symbol, limit: number, paths: string[], signal: AbortSignal,
    notify: (reason: WaitReason) => void): Promise<(() => void) | undefined> {
    if (signal.aborted) return Promise.resolve(undefined);
    return new Promise(resolve => {
      let previous: WaitReason | undefined;
      const cancel = () => { this.queue.delete(slot); resolve(undefined); };
      const slot: Slot = {
        batch, limit, paths,
        waiting: reason => { if (reason !== previous) { previous = reason; notify(reason); } },
        start: () => {
          signal.removeEventListener("abort", cancel);
          this.queue.delete(slot);
          this.active.add(slot);
          resolve(() => { this.active.delete(slot); this.drain(); });
        },
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.queue.add(slot);
      this.drain();
    });
  }

  private drain() {
    for (const slot of this.queue) {
      const running = [...this.active];
      if (running.some(other => overlaps(other.paths, slot.paths))) slot.waiting("conflict");
      else if (running.length >= this.capacity || running.filter(other => other.batch === slot.batch).length >= slot.limit)
        slot.waiting("capacity");
      else slot.start();
    }
  }
}

const sharedPool = new AgentPool();

export async function runTaskGraph<T, R>(
  tasks: T[], dependencies: number[][], concurrency: number,
  readOnly: (t: T) => boolean, succeeded: (r: R) => boolean,
  execute: (task: T, index: number, signal: AbortSignal, input: R[], blocked: boolean) => Promise<R>,
  signal: AbortSignal,
  options: {
    targets?: (task: T) => string[];
    signal?: (index: number) => AbortSignal;
    waiting?: (index: number, reason: WaitReason) => void;
    pool?: AgentPool;
  } = {},
): Promise<ParallelResult<R>> {
  const results: (R | undefined)[] = new Array(tasks.length);
  const batch = Symbol();
  const stop = new AbortController();
  const group = AbortSignal.any([signal, stop.signal]);
  const limit = normalizeConcurrencyLimit(concurrency) || MAX_ACTIVE_AGENTS;
  const jobs = new Map<number, Promise<void>>();
  const schedule = (index: number): Promise<void> => {
    const existing = jobs.get(index);
    if (existing) return existing;
    const job = run(index);
    jobs.set(index, job);
    return job;
  };
  async function run(index: number) {
    const task = tasks[index]!;
    const individual = options.signal?.(index);
    const child = individual ? AbortSignal.any([group, individual]) : group;
    const deps = dependencies[index]!;
    const waiting = (reason: WaitReason) => options.waiting?.(index, reason);
    if (deps.length && !child.aborted) {
      waiting("dependency");
      const cancelled = promiseWithResolvers<void>();
      const cancel = () => cancelled.resolve();
      child.addEventListener("abort", cancel, { once: true });
      try { await Promise.race([Promise.all(deps.map(schedule)), cancelled.promise]); }
      finally { child.removeEventListener("abort", cancel); }
    }
    if (group.aborted) return;
    const inputs = deps.map(dep => results[dep]);
    const blocked = inputs.some(input => input === undefined || !succeeded(input));
    const release = blocked ? undefined : await (options.pool ?? sharedPool).acquire(
      batch, limit, readOnly(task) ? [] : options.targets?.(task) ?? writeTargets("."), child, waiting);
    try {
      if (!group.aborted) results[index] = await execute(task, index, child,
        inputs.filter((x): x is R => x !== undefined), blocked);
    } catch (error) {
      stop.abort();
      throw error;
    } finally { release?.(); }
  }
  // taskDependencies validates cycles before any reservation is made.
  const all = tasks.map((_, index) => schedule(index));
  try { await Promise.all(all); }
  catch (error) { stop.abort(); await Promise.allSettled(all); throw error; }
  return { results, aborted: signal.aborted };
}
