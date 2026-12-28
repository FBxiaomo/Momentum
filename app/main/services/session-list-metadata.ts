import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import { fallbackSessionTitle, isLegacyFallbackSessionTitle } from "../../shared/session-title";

export interface SessionListMetadata {
  sessionId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
}

export function toSessionListMetadata(info: SessionInfo): SessionListMetadata {
  // 旧版回退标题把「前 15 字 + …」写成了会话名本身：列表/会话信息读取时先还原为完整首条消息（磁盘上的旧名另由列表路径补全）。
  const title = isLegacyFallbackSessionTitle(info.name, info.firstMessage)
    ? fallbackSessionTitle(info.firstMessage)
    : info.name || info.firstMessage?.slice(0, 30) || "新会话";
  return {
    sessionId: info.id,
    title,
    createdAt: info.created.getTime(),
    updatedAt: info.modified.getTime(),
    messageCount: info.messageCount,
  };
}

const MAX_CACHED_PROJECTS = 24;
const cache = new Map<string, { revision: string; rows: SessionListMetadata[] }>();
const pending = new Map<string, Promise<SessionListMetadata[]>>();

async function transcriptRevision(dir: string) {
  try {
    const names = (await readdir(dir)).filter(name => name.endsWith(".jsonl")).sort();
    const files = [];
    for (let start = 0; start < names.length; start += 32) {
      const batch = await Promise.all(names.slice(start, start + 32).map(async name => {
        const info = await stat(path.join(dir, name));
        return [name, info.size, info.mtimeMs, info.ctimeMs, info.ino];
      }));
      files.push(...batch);
    }
    return { count: names.length, key: JSON.stringify(files) };
  } catch {
    return undefined;
  }
}

/** Reuse the SDK's metadata and retain only the data needed by the sidebar. */
export function readSessionListMetadata(
  dir: string,
  list: () => Promise<SessionInfo[]>,
): Promise<SessionListMetadata[]> {
  const existing = pending.get(dir);
  if (existing) return existing;

  const request = (async () => {
    const before = await transcriptRevision(dir);
    const cached = cache.get(dir);
    cache.delete(dir);
    if (cached && cached.revision === before?.key) {
      cache.set(dir, cached);
      return cached.rows;
    }
    const rows = (await list()).map(toSessionListMetadata);
    // A failed file read or an edit during scanning must be retried on the next request.
    if (before && rows.length === before.count && (await transcriptRevision(dir))?.key === before.key) {
      cache.set(dir, { revision: before.key, rows });
      if (cache.size > MAX_CACHED_PROJECTS) cache.delete(cache.keys().next().value!);
    }
    return rows;
  })().finally(() => pending.delete(dir));
  pending.set(dir, request);
  return request;
}
