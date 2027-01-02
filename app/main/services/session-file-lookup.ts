import fs from "node:fs";
import path from "node:path";
import { isSafeSessionId } from "../../shared/session-id";

export interface SessionOwnershipHeader { id: string; cwd?: string }
const PREFIX = 64 * 1024;
const MAX_HEADERS = 8192;
const headers = new Map<string, { revision: string; header?: SessionOwnershipHeader }>();

// 与旧 Pi 日志兼容：跳过空行和不可解析的前缀，但不把普通 JSON 条目后的 session 当头。
export function locateSessionOwnershipHeader(prefix: string, crossPlatform = false) {
  const bound = Math.min(prefix.length, PREFIX);
  for (let start = 0; start < bound;) {
    const eol = prefix.indexOf("\n", start);
    const next = eol < 0 ? prefix.length : eol;
    if (next >= PREFIX) return;
    const line = prefix.slice(start, next);
    const offset = start;
    start = next + 1;
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.type !== "session" || typeof row.id !== "string" || !isSafeSessionId(row.id)) return;
    const header: SessionOwnershipHeader = {
      id: row.id,
      cwd: typeof row.cwd === "string" && (path.isAbsolute(row.cwd) ||
        crossPlatform && (path.win32.isAbsolute(row.cwd) || path.posix.isAbsolute(row.cwd))) ? row.cwd : undefined,
    };
    return { header, offset, end: next, raw: line };
  }
}

export function parseSessionOwnershipHeader(prefix: string, crossPlatform = false): SessionOwnershipHeader | undefined {
  return locateSessionOwnershipHeader(prefix, crossPlatform)?.header;
}

export function readSessionOwnershipHeader(file: string): SessionOwnershipHeader | undefined {
  const s = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!s?.isFile() || s.nlink !== 1) return;
  const revision = `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
  const cached = headers.get(file);
  if (cached?.revision === revision) return cached.header;
  const fd = fs.openSync(file, "r");
  let header;
  try {
    const actual = fs.fstatSync(fd);
    if (s.dev !== actual.dev || s.ino !== actual.ino || actual.nlink !== 1 || !actual.isFile()) return;
    const prefix = Buffer.allocUnsafe(Math.min(s.size, PREFIX));
    const count = fs.readSync(fd, prefix, 0, prefix.length, 0);
    const end = s.size > count ? prefix.subarray(0, count).lastIndexOf(10) + 1 : count;
    header = parseSessionOwnershipHeader(prefix.toString("utf8", 0, end));
  } finally { fs.closeSync(fd); }
  headers.set(file, { revision, header });
  if (headers.size > MAX_HEADERS) headers.delete(headers.keys().next().value!);
  return header;
}

export function journalEntries(dir: string): fs.Dirent[] {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory()) throw new Error("Session directory is not a regular directory");
  return fs.readdirSync(dir, { withFileTypes: true });
}

export function sessionIdKey(id: string): string {
  return process.platform === "win32" ? id.toLowerCase() : id;
}

export function headerBelongsToProject(header: SessionOwnershipHeader, cwd: string, boundCwd?: string): boolean {
  return header.cwd
    ? [cwd, boundCwd].some(base => !!base && path.relative(base, header.cwd!) === "")
    : !!boundCwd;
}

/** 兼容旧调用签名；不使用 SDK 默认列表作为归属证据，也不以 mtime 裁决重复 ID。 */
export async function findListedSessionFile(dir: string, cwd: string, id: string,
  _list: () => Promise<unknown[]>, boundCwd?: string): Promise<string | undefined> {
  if (!isSafeSessionId(id)) return;
  const hits = journalEntries(dir).filter(e => e.isFile() && e.name.endsWith(".jsonl"))
    .map(e => path.join(dir, e.name)).filter(file => {
      const header = readSessionOwnershipHeader(file);
      return header && sessionIdKey(header.id) === sessionIdKey(id);
    });
  if (hits.length !== 1) return;
  const header = readSessionOwnershipHeader(hits[0]!);
  if (header?.id === id && headerBelongsToProject(header, cwd, boundCwd)) return hits[0];
}
