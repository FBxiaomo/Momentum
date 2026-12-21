export type RecoveryReason = "queue" | "sendingRequest" | "requestSent" | "waitingHeaders" | "waitingOutput" | "emptyReply" | "offline" | "network" | "rateLimit" | "server" | "connect" | "headers" | "firstOutput" | "timeout";

export interface RequestPolicy {
  smart: boolean;
  rpm: number;
  concurrency: number;
  retries: number;
  recoverySeconds: number;
}

export const DEFAULT_REQUEST_POLICY: RequestPolicy = {
  smart: true, rpm: 0, concurrency: 3, retries: 5, recoverySeconds: 60,
};

export function requestPolicy(value?: Partial<RequestPolicy> | null): RequestPolicy {
  const integer = (key: Exclude<keyof RequestPolicy, "smart">, min: number, max: number) => {
    const n = value?.[key];
    return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : DEFAULT_REQUEST_POLICY[key];
  };
  return {
    smart: typeof value?.smart === "boolean" ? value.smart : true,
    rpm: integer("rpm", 0, 100000),
    concurrency: integer("concurrency", 1, 12),
    retries: integer("retries", 0, 8),
    recoverySeconds: integer("recoverySeconds", 10, 300),
  };
}
