import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestPolicy } from "../../shared/request-policy";
import type { TurnMetrics } from "./performance-metrics";

export interface RecoveryUpdate {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  finished?: boolean;
  success?: boolean;
}
export const requestScope = new AsyncLocalStorage<{
  priority: number;
  metrics?: TurnMetrics;
  signal?: AbortSignal;
  onRetry?: () => void;
  // 已预留预算的请求按单次派发计量。排队后需在真正外发前重验授权。
  singleAttempt?: boolean;
  // 调用方可进一步收紧供应商的重试次数，不能扩大供应商的限制。
  retryLimit?: number;
  beforeDispatch?: () => void;
  update?: (event: RecoveryUpdate) => void;
}>();

export function retryAfter(headers: Record<string, string>, now = Date.now()): number {
  const normalized = new Headers(headers);
  const ms = Number(normalized.get("retry-after-ms"));
  if (Number.isFinite(ms) && ms > 0) return Math.ceil(ms);
  const value = normalized.get("retry-after");
  if (!value) return 0;
  const delay = Number.isFinite(Number(value)) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(delay) ? Math.max(0, Math.ceil(delay)) : 0;
}

export function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

interface Ticket { priority: number; since: number }
export type Outcome = "ok" | "throttle" | "transient" | "neutral";

/** All sessions using this provider share rolling admission, cooldown and one half-open probe. */
export class ProviderQueue {
  private active = 0;
  private waiting = new Set<Ticket>();
  private starts: number[] = [];
  private failures = 0;
  private cooldown = 0;
  private probe = false;
  private pacing = 0;
  private next = 0;
  private openUntil = 0;
  private capacity = Infinity;

  retryDelay(policy: RequestPolicy) {
    const now = Date.now();
    return Math.max(0, this.readyAt(policy, now) - now);
  }

  private readyAt(policy: RequestPolicy, now: number) {
    while (this.starts.length && this.starts[0]! <= now - 60_000) this.starts.shift();
    const limited = policy.rpm && this.starts.length >= policy.rpm
      ? this.starts[this.starts.length - policy.rpm]! + 60_000 : 0;
    return Math.max(limited, this.cooldown, policy.smart ? Math.max(this.openUntil, this.next) : 0);
  }

  private first(now: number) {
    let winner: Ticket | undefined;
    let best = Infinity;
    for (const t of this.waiting) {
      const rank = Math.max(0, t.priority - Math.floor((now - t.since) / 5000));
      if (rank < best) { winner = t; best = rank; }
    }
    return winner;
  }

  async enter(policy: RequestPolicy, priority: number, deadline: number, signal: AbortSignal,
    waiting: (ms: number) => void): Promise<() => void> {
    const ticket = { since: Date.now(), priority };
    this.waiting.add(ticket);
    try {
      for (;;) {
        signal.throwIfAborted();
        const now = Date.now();
        const ready = this.readyAt(policy, now);
        if (ready > deadline) throw new Error("Too many requests");
        if (now > deadline) throw new Error("Request recovery timeout");
        const probing = policy.smart && this.failures >= 4;
        const capacity = policy.smart ? Math.min(policy.concurrency, this.capacity) : policy.concurrency;
        if (ready <= now && this.active < capacity && !this.probe && this.first(now) === ticket) {
          this.active++;
          this.starts.push(now);
          if (probing) this.probe = true;
          if (policy.smart) this.next = now + this.pacing;
          return () => {
            this.active--;
            if (probing) this.probe = false;
          };
        }
        if (now >= deadline) throw new Error("Request recovery timeout");
        waiting(Math.max(0, ready - now));
        await pause(Math.min(deadline - now, ready > now ? Math.min(ready - now, 500) : 100), signal);
      }
    } finally { this.waiting.delete(ticket); }
  }

  record(policy: RequestPolicy, outcome: Outcome, serverDelay = 0) {
    const now = Date.now();
    if (serverDelay > 0) this.cooldown = Math.max(this.cooldown, now + serverDelay);
    if (!policy.smart || outcome === "neutral") return;
    if (outcome === "ok") {
      if (this.openUntil > now) return;
      this.failures = 0;
      this.capacity = this.capacity + 1 >= policy.concurrency ? Infinity : this.capacity + 1;
      this.pacing = this.pacing > 250 ? Math.round(this.pacing * .85) : 0;
      return;
    }
    this.failures++;
    if (this.failures >= 2) this.capacity = 1;
    if (this.failures >= 4) this.openUntil = now + 10_000;
    if (outcome === "throttle") {
      // A single rejection gives little information about the sustained request rate.
      const observed = this.starts.length >= 6 ? Math.ceil(60_000 / this.starts.length) : 1000;
      this.pacing = Math.min(10000, Math.max(1000, observed, this.pacing * 1.5));
      this.next = now + (serverDelay || Math.min(15000, 1000 * 2 ** (this.failures - 1)));
    }
  }
}
