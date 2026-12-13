import { useSyncExternalStore } from "react";
import { botDesign, type BotDesign } from "@shared/mlin-bot";
import { isBot, type BotId } from "./cat-state";

export const botKey = "momentum.mlin.bots.v1";
const changed = "momentum:mlin-bots";
export interface SavedBot { id: BotId; design: BotDesign }
const empty: SavedBot[] = [];
let cachedText: string | null = null;
let cached = empty;

export function readBots(): SavedBot[] {
  try {
    const raw = localStorage.getItem(botKey);
    if (raw === cachedText) return cached;
    const items: unknown = JSON.parse(raw || "[]");
    if (!Array.isArray(items)) return empty;
    const result: SavedBot[] = [];
    for (const item of items) {
      if (!isBot(item?.id) || result.some(bot => bot.id === item.id)) continue;
      const parsed = botDesign.safeParse(item.design);
      if (parsed.success) result.push({ id: item.id, design: parsed.data });
    }
    cachedText = raw;
    cached = result;
    return result;
  } catch { return empty; }
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === botKey) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(changed, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(changed, listener);
  };
}
export function useBots() {
  return useSyncExternalStore(subscribe, readBots, () => empty);
}
function persist(bots: SavedBot[]) {
  localStorage.setItem(botKey, JSON.stringify(bots));
  window.dispatchEvent(new Event(changed));
}
export function saveBot(design: BotDesign, existing?: BotId): BotId {
  const id: BotId = existing ?? `bot-${crypto.randomUUID()}`;
  const entry = { id, design: botDesign.parse(design) };
  const bots = readBots();
  persist([entry, ...bots.filter(bot => bot.id !== id)]);
  return id;
}
export function removeBot(id: BotId) {
  persist(readBots().filter(bot => bot.id !== id));
}
