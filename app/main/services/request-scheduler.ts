import { AsyncLocalStorage } from "node:async_hooks";
import type { RecoveryReason, RequestPolicy } from "../../shared/request-policy";
import type { TurnMetrics } from "./performance-metrics";

export interface RecoveryUpdate {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  reason?: RecoveryReason;
  elapsedSeconds?: number;
  finished?: boolean;
  success?: boolean;
}
export const requestScope = new AsyncLocalStorage<{
  priority: number;
  subagent?: boolean;
  metrics?: TurnMetrics;
  signal?: AbortSignal;
  onRetry?: () => void;
  // Only a foreground chat with a Stop button may outlive the provider retry budget during an outage.
  reconnectOnDisconnect?: boolean;
  // Shared by the tool loop of one foreground prompt, never by another session.
  chatReply?: { sessionId: string; retried: boolean };
  // 已预留预算的请求按单次派发计量。排队后需在真正外发前重验授权。
  singleAttempt?: boolean;
  // 调用方可进一步收紧供应商的重试次数，不能扩大供应商的限制。
  retryLimit?: number;
  // 与会话共用服务商的可选请求，不能消耗该服务商本分钟的最后一次本地请求额度。
  reserveForegroundRpm?: boolean;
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

export class ForegroundRpmReserved extends Error {}

interface Ticket { priority: number; since: number; modelKey: string }
export type Outcome = "ok" | "throttle" | "transient" | "neutral";
export type AdmissionWaitReason = "queue" | "cooldown";
export type FailureScope = "model" | "account";

interface HealthState {
  failures: number;
  cooldown: number;
  probe: boolean;
  pacing: number;
  next: number;
  openUntil: number;
  capacity: number;
}

const AUTO_START_CONCURRENCY = 3;
const AUTO_MAX_CONCURRENCY = 12;
const newHealth = (): HealthState => ({
  failures: 0, cooldown: 0, probe: false, pacing: 0, next: 0, openUntil: 0,
  capacity: AUTO_START_CONCURRENCY,
});

/** All sessions using this provider share rolling admission and RPM, while model health stays isolated. */
export class ProviderQueue {
  private active = 0;
  private activeLow = 0;
  private waiting = new Set<Ticket>();
  // Capacity changes are events, not a 100 ms polling clock. A version also
  // covers synchronous changes inside an observer before it subscribes.
  private revision = 0;
  private listeners = new Set<() => void>();

  private changed() {
    this.revision++;
    for (const wake of this.listeners) wake();
  }

  private waitForChange(revision: number, ms: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (revision !== this.revision) return Promise.resolve();
    return new Promise(resolve => {
      const wake = () => {
        clearTimeout(timer);
        this.listeners.delete(wake);
        signal.removeEventListener("abort", wake);
        resolve(); // Re-enter through the normal abort, deadline and admission checks.
      };
      const timer = setTimeout(wake, ms);
      this.listeners.add(wake);
      signal.addEventListener("abort", wake, { once: true });
    });
  }
  private starts: number[] = [];
  private accountCooldown = 0;
  private account = newHealth();
  private models = new Map<string, HealthState>();

  retryDelay(policy: RequestPolicy, modelKey = "") {
    const now = Date.now();
    return Math.max(0, this.readyAt(policy, now, this.state(modelKey)) - now);
  }

  private state(modelKey: string): HealthState {
    if (!modelKey) return this.account;
    const current = this.models.get(modelKey);
    if (current) return current;
    const created = newHealth();
    this.models.set(modelKey, created);
    return created;
  }

  private limit(policy: RequestPolicy, state: HealthState) {
    if (!policy.smart) return policy.concurrency;
    // Keep explicit low caps useful for legacy configurations. The default value
    // of 3 is the auto starting point and can grow toward the scheduler ceiling.
    const ceiling = policy.concurrency < AUTO_START_CONCURRENCY ? policy.concurrency : AUTO_MAX_CONCURRENCY;
    return Math.max(1, Math.min(ceiling, this.account.capacity, state.capacity));
  }

  private readyAt(policy: RequestPolicy, now: number, state: HealthState) {
    while (this.starts.length && this.starts[0]! <= now - 60_000) this.starts.shift();
    const limited = policy.rpm && this.starts.length >= policy.rpm
      ? this.starts[this.starts.length - policy.rpm]! + 60_000 : 0;
    return Math.max(limited, this.accountCooldown, state.cooldown,
      policy.smart ? Math.max(state.openUntil, state.next) : 0);
  }

  private first(now: number, policy: RequestPolicy) {
    let winner: Ticket | undefined;
    let best = Infinity;
    for (const t of this.waiting) {
      // A blocked background ticket must not occupy the reserved foreground lane.
      const state = this.state(t.modelKey);
      const cap = this.limit(policy, state);
      if (state.probe || this.active >= cap || this.readyAt(policy, now, state) > now
        || (t.priority >= 2 && this.activeLow >= Math.max(1, cap - 1))) continue;
      const rank = Math.max(0, t.priority - Math.floor((now - t.since) / 5000));
      if (rank < best) { winner = t; best = rank; }
    }
    return winner;
  }

  async enter(policy: RequestPolicy, priority: number, deadline: number, signal: AbortSignal,
    waiting: (ms: number, reason: AdmissionWaitReason) => void, modelKey = ""): Promise<() => void> {
    const ticket = { since: Date.now(), priority, modelKey };
    const reserveLast = policy.rpm > 0 && requestScope.getStore()?.reserveForegroundRpm;
    let yieldedForFairness = false;
    this.waiting.add(ticket);
    try {
      for (;;) {
        signal.throwIfAborted();
        const revision = this.revision;
        const now = Date.now();
        const state = this.state(modelKey);
        const ready = this.readyAt(policy, now, state);
        // readyAt 已清理滚动窗口。每次唤醒都重验，避免等待期间其他请求先占用额度。
        if (reserveLast && this.starts.length >= policy.rpm - 1) throw new ForegroundRpmReserved();
        if (ready > deadline || now > deadline) throw new Error("本地排队超时，尚未发送请求");
        const probing = policy.smart && state.failures >= 4;
        const capacity = this.limit(policy, state);
        const lowPriority = priority >= 2;
        // 为主对话保留一个并发名额。没有前台请求时它会空闲，前台请求一到即可立即插队。
        const lowLimit = capacity > 1 ? capacity - 1 : 1;
        const canUseSlot = !lowPriority || this.activeLow < lowLimit;
        // Give a foreground request created in the same turn a chance to join
        // before the first background ticket is admitted.
        if (lowPriority && !yieldedForFairness && this.active === 0 && this.waiting.size === 1) {
          yieldedForFairness = true;
          // A microtask yields to other requests created in the same call stack
          // without making an otherwise idle background request depend on timers.
          await Promise.resolve();
          continue;
        }
        if (ready <= now && this.active < capacity && canUseSlot && !state.probe && this.first(now, policy) === ticket) {
          this.active++;
          this.starts.push(now);
          if (lowPriority) this.activeLow++;
          if (probing) state.probe = true;
          if (policy.smart) state.next = now + state.pacing;
          let released = false;
          return () => {
            if (released) return;
            released = true;
            this.active--;
            if (lowPriority) this.activeLow--;
            if (probing) state.probe = false;
            this.changed();
          };
        }
        if (now >= deadline) throw new Error("本地排队超时，尚未发送请求");
        waiting(Math.max(0, ready - now), ready > now ? "cooldown" : "queue");
        // The 1s heartbeat updates recovery/countdown UI only; real slot changes
        // wake waiters immediately. Honour cooldown and deadline exactly.
        await this.waitForChange(revision,
          Math.min(deadline - now, ready > now ? ready - now : Infinity, 1000), signal);
      }
    } finally { this.waiting.delete(ticket); this.changed(); }
  }

  record(policy: RequestPolicy, outcome: Outcome, serverDelay = 0, modelKey = "", scope: FailureScope = "account") {
    const now = Date.now();
    const state = scope === "account" ? this.account : this.state(modelKey);
    if (serverDelay > 0) {
      if (scope === "account") this.accountCooldown = Math.max(this.accountCooldown, now + serverDelay);
      else state.cooldown = Math.max(state.cooldown, now + serverDelay);
    }
    // A record may also adjust capacity without a release (including probes).
    this.changed();
    if (!policy.smart || outcome === "neutral") return;
    if (outcome === "ok") {
      if (state.openUntil > now) return;
      state.failures = 0;
      state.capacity = Math.min(AUTO_MAX_CONCURRENCY, state.capacity + 1);
      state.pacing = state.pacing > 250 ? Math.round(state.pacing * .85) : 0;
      // A successful model request also confirms the shared account path.
      if (scope === "model") {
        this.account.failures = 0;
        this.account.capacity = Math.min(AUTO_MAX_CONCURRENCY, this.account.capacity + 1);
      }
      return;
    }
    state.failures++;
    state.capacity = Math.max(1, Math.floor(state.capacity / 2));
    if (state.failures >= 4) state.openUntil = now + 10_000;
    if (outcome === "throttle") {
      // A single rejection gives little information about the sustained request rate.
      const observed = this.starts.length >= 6 ? Math.ceil(60_000 / this.starts.length) : 1000;
      state.pacing = Math.min(10000, Math.max(1000, observed, state.pacing * 1.5));
      state.next = now + (serverDelay || Math.min(15000, 1000 * 2 ** (state.failures - 1)));
    }
  }
}
