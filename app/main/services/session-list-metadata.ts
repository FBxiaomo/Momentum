import { lstat } from "node:fs/promises";
import type { OwnedProjectSession } from "./project-session-ownership";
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

async function transcriptRevision(names: string[]) {
  try {
    const files = [];
    for (let start = 0; start < names.length; start += 32) {
      const batch = await Promise.all(names.slice(start, start + 32).map(async name => {
        const info = await lstat(name);
        if (!info.isFile()) throw new Error("Session journal changed");
        return [name, info.size, info.mtimeMs, info.ctimeMs, info.ino];
      }));
      files.push(...batch);
    }
    return JSON.stringify(files);
  } catch {
    return undefined;
  }
}

/** Reuse the SDK's metadata and retain only the data needed by the sidebar. */
export function readSessionListMetadata(
  projectPath: string,
  owned: OwnedProjectSession[],
  list: () => Promise<SessionInfo[]>,
): Promise<SessionListMetadata[]> {
  if (!owned.length) return Promise.resolve([]);
  const byFile = new Map(owned.map(session => [session.file, session.sessionId]));
  const names = [...byFile.keys()].sort();
  const scope = JSON.stringify([projectPath, names.map(file => [file, byFile.get(file)])]);
  const existing = pending.get(scope);
  if (existing) return existing;

  const request = (async () => {
    const before = await transcriptRevision(names);
    const cached = cache.get(scope);
    cache.delete(scope);
    if (cached && cached.revision === before) {
      cache.set(scope, cached);
      return cached.rows;
    }
    const rows = (await list()).filter(row => byFile.get(row.path) === row.id).map(toSessionListMetadata);
    if (before && rows.length === names.length && await transcriptRevision(names) === before) {
      cache.set(scope, { revision: before, rows });
      if (cache.size > MAX_CACHED_PROJECTS) cache.delete(cache.keys().next().value!);
    }
    return rows;
  })().finally(() => pending.delete(scope));
  pending.set(scope, request);
  return request;
}
