export const CAT_IDS = ["puff", "ember", "ink", "miso", "cloud"] as const;
export type CatId = typeof CAT_IDS[number];
export const DOG_IDS = ["mugi", "butter", "mocha", "sleet", "peach"] as const;
export type DogId = typeof DOG_IDS[number];
export const PET_IDS = [...CAT_IDS, ...DOG_IDS] as const;
export type BotId = `bot-${string}`;
export const DEFAULT_BOT = "mai" as const;
export type PetId = typeof PET_IDS[number] | BotId | typeof DEFAULT_BOT;
export function isBot(value: unknown): value is BotId {
  return typeof value === "string" && /^bot-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
}
export function isDog(id: PetId): id is DogId {
  return DOG_IDS.some(dog => dog === id);
}
export const DOG_DURATION = {
  sniff: 2.65, wave: 2.5, pet: 2.55, fetch: 3.22, shake: 2.15, howl: 2.85,
  snack: 3.1, peek: 3.14, sneeze: 2.72, kiss: 2.35, dance: 3.55, nap: 5,
};
export type DogGesture = keyof typeof DOG_DURATION;
export const DOG_GESTURES = Object.keys(DOG_DURATION) as DogGesture[];
export type PetGesture = CatGesture | DogGesture;
export function gestureDuration(id: PetId, gesture: PetGesture) {
  return isDog(id) ? DOG_DURATION[gesture as DogGesture] : CAT_GESTURE_DURATION[gesture as CatGesture];
}
export const GESTURES = ["pet", "wave", "play", "stretch", "nap", "read", "dance", "knead", "wink", "peek", "love"] as const;
export const CAT_GESTURES = ["signature", ...GESTURES] as const;
export type CatGesture = typeof CAT_GESTURES[number];
export function isCat(id: PetId): id is CatId {
  return CAT_IDS.some(cat => cat === id);
}
export function companionGestures(id: PetId) {
  return isCat(id) ? CAT_GESTURES : isDog(id) ? DOG_GESTURES : GESTURES;
}
/** Seconds of choreography, shared by the animation and its launchers. */
export const CAT_GESTURE_DURATION: Record<CatGesture, number> = {
  signature: 3.8, pet: 2.35, wave: 2.05, play: 3.1, stretch: 2.8, nap: 5.2,
  read: 3.6, dance: 3.6, knead: 3.2, wink: 1.8, peek: 2.65, love: 2.4,
};
export type CatActivity = "idle" | "listening" | "thinking" | "replying" | "done" | "error" | "stopped";
export function catId(value: string | null): PetId {
  if (isBot(value)) return value;
  return PET_IDS.find(id => id === value) ?? DEFAULT_BOT;
}

/** Signals belong to the displayed ChatPanel session. Completion must be explicit, never inferred from a stopped stream. */
export function catActivity(signals: readonly {id: string; seq: number; phase?: string}[] | undefined, busy: boolean, waiting: boolean): CatActivity {
  let latest: CatActivity | undefined, seq = -1;
  for (const s of signals ?? []) {
    const next: CatActivity | undefined = s.id === "outcome" ? (s.phase === "completed" ? "done" : s.phase === "cancelled" ? "stopped" : s.phase === "failed" ? "error" : undefined)
      : s.id === "error" ? "error" : s.id === "stopping" ? "stopped"
      : waiting || s.id === "dialog" ? "listening"
      : !busy ? undefined : s.id === "request" && s.phase === "text" ? "replying"
      : ["retry","request","compact"].includes(s.id) || s.id.startsWith("tool:") ? "thinking" : undefined;
    if (next && s.seq > seq) { latest = next; seq = s.seq; }
  }
  return latest ?? (waiting ? "listening" : busy ? "thinking" : "idle");
}
