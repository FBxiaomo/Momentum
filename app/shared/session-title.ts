export type SessionTitleResult =
  | { ok: true; title: string }
  | { ok: false; reason: "empty" | "no-model" | "busy" | "cancelled" | "failed" };
