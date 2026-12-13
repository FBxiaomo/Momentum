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

export async function runTaskGraph<T, R>(
  tasks: T[], dependencies: number[][], concurrency: number,
  readOnly: (t: T) => boolean, succeeded: (r: R) => boolean,
  execute: (task: T, index: number, signal: AbortSignal, input: R[], blocked: boolean) => Promise<R>,
  signal: AbortSignal,
): Promise<ParallelResult<R>> {
  const remaining = new Set(tasks.keys());
  const results: (R | undefined)[] = new Array(tasks.length);
  while (remaining.size && !signal.aborted) {
    const ready = [...remaining].filter(index => dependencies[index]!.every(dep => !remaining.has(dep)));
    if (!ready.length) throw Error("Invalid task dependency graph");
    const readers = ready.filter(index => readOnly(tasks[index]!));
    // A writing task and its acceptance phase own the workspace within this batch.
    const group = readers.length ? readers : ready.slice(0, 1);
    const stage = await mapWithConcurrencyLimit(group, concurrency, async (index, _, stageSignal) => {
      const inputs = dependencies[index]!.map(dep => results[dep]);
      const blocked = inputs.some(input => input === undefined || !succeeded(input));
      results[index] = await execute(tasks[index]!, index, stageSignal, inputs.filter((x): x is R => x !== undefined), blocked);
    }, signal);
    group.forEach(index => remaining.delete(index));
    if (stage.aborted) break;
  }
  return { results, aborted: signal.aborted };
}
