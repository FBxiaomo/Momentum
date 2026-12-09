export type SessionForkResult =
  | { ok: true; sessionId: string; title: string; isDesigner: boolean }
  | { ok: false; reason: "source-unavailable" | "invalid-point" };
