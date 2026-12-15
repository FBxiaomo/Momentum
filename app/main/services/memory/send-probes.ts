import path from "node:path";
import { Worker } from "node:worker_threads";
import { MACHINE_CACHE_MS, type MachineSnapshot } from "./memory-source";
import type { ProjectEvidence } from "./project-evidence";

export type ProbeRequest = { kind: "machine" } | { kind: "project"; projectPath: string };
type Result = MachineSnapshot | ProjectEvidence;
type Task = { value: Promise<Result | undefined>; expires: number };

function runProbe(request: ProbeRequest, signal: AbortSignal): Promise<Result | undefined> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, "memory-probe-worker.cjs"), { workerData: request });
    const stop = () => { void worker.terminate(); resolve(undefined); };
    signal.addEventListener("abort", stop, { once: true });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => {
      signal.removeEventListener("abort", stop);
      resolve(undefined);
    });
  });
}

/** Share concurrent misses and start the TTL only once a probe has finished. */
export class SendProbes {
  private readonly controller = new AbortController();
  private readonly tasks = new Map<string, Task>();
  // Even when many tabs start together, allow at most one project scan alongside the machine probe.
  private projectIdle: Promise<void> = Promise.resolve();
  constructor(private readonly run = runProbe) {}

  machine() {
    return this.get({ kind: "machine" }) as Promise<MachineSnapshot | undefined>;
  }
  evidence(projectPath: string) {
    return this.get({ kind: "project", projectPath }) as Promise<ProjectEvidence | undefined>;
  }
  private get(request: ProbeRequest): Task["value"] {
    const { signal } = this.controller;
    if (signal.aborted) return Promise.resolve(undefined);
    const key = request.kind === "machine" ? "machine" : "project:" + request.projectPath;
    const previous = this.tasks.get(key);
    if (previous && previous.expires > Date.now()) return previous.value;
    const run = () => signal.aborted ? Promise.resolve(undefined) : this.run(request, signal);
    const pending = request.kind === "machine" ? run() : this.projectIdle.then(run);
    if (request.kind === "project") this.projectIdle = pending.then(() => {}, () => {});
    const task: Task = {
      expires: Infinity,
      value: pending.catch(() => undefined).then(result => {
        task.expires = Date.now() + (result ? MACHINE_CACHE_MS : 10_000);
        if (this.tasks.size > 32) {
          for (const [id, entry] of this.tasks) {
            if (id !== "machine" && entry.expires !== Infinity) this.tasks.delete(id);
            if (this.tasks.size <= 32) break;
          }
        }
        return signal.aborted ? undefined : result;
      }),
    };
    this.tasks.set(key, task);
    return task.value;
  }
  close() {
    this.controller.abort();
    this.tasks.clear();
  }
}
