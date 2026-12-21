import type { SessionHistoryRow } from "../components/chat-utils";

const MAX_ENTRIES = 8;
const MAX_AGE_MS = 60_000;
const cache = new Map<string, { rows: SessionHistoryRow[]; at: number }>();
const pending = new Map<string, Promise<SessionHistoryRow[] | undefined>>();

function cacheKey(sessionId: string, projectPath: string): string {
  return `${projectPath}\u0000${sessionId}`;
}

function remember(key: string, rows: SessionHistoryRow[]): SessionHistoryRow[] {
  if (rows.length === 0) {
    cache.delete(key);
    return rows;
  }
  cache.delete(key);
  cache.set(key, { rows, at: Date.now() });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  return rows;
}

export function readSessionHistoryCache(sessionId: string, projectPath: string): SessionHistoryRow[] | undefined {
  const key = cacheKey(sessionId, projectPath);
  const found = cache.get(key);
  if (!found || Date.now() - found.at > MAX_AGE_MS) return undefined;
  cache.delete(key);
  cache.set(key, found);
  return found.rows;
}

export function prefetchSessionHistory(sessionId: string, projectPath: string): void {
  const key = cacheKey(sessionId, projectPath);
  if (readSessionHistoryCache(sessionId, projectPath) || pending.has(key)) return;
  const request = window.electronAPI.conv.messages(sessionId, projectPath)
    .then(rows => Array.isArray(rows) ? remember(key, rows as SessionHistoryRow[]) : undefined)
    .catch(() => undefined)
    .finally(() => { pending.delete(key); });
  pending.set(key, request);
}

export function cacheSessionHistory(sessionId: string, projectPath: string, rows: SessionHistoryRow[]): void {
  remember(cacheKey(sessionId, projectPath), rows);
}
