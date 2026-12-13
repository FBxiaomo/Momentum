import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip, gunzipSync } from "node:zlib";
import type { StructuredPatch } from "diff";
import { isSafeSessionId } from "../../shared/session-id";

export const TURN_CHANGE_RETENTION_MS = 15 * 24 * 60 * 60 * 1000;
export const MAX_TURN_PATCH_BYTES = 8 * 1024 * 1024;

const RECORDS_DIR = "turn-file-changes";
const RECORD_NAME = /^(\d{13})-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.emchange$/i;
const MAX_HEADER_BYTES = 2 * 1024 * 1024;
const MAX_BODY_BYTES = MAX_TURN_PATCH_BYTES + 64 * 1024;
const gzipPatch = promisify(gzip);

export interface StoredFile {
  path: string;
  kind: "added" | "modified" | "deleted" | "unknown";
  added: number | null;
  removed: number | null;
  patch?: StructuredPatch;
  hasPatch?: true;
  undo?: { before: string; after: string; mode: number };
}
export interface StoredTurn {
  id: string;
  anchorEntryId: string;
  source?: "delegated";
  truncated?: boolean;
  files: StoredFile[];
}
export interface TurnChangeLocation { file: string; expiresAt: number }

function turnChangeFileIdentity(name: string): { id: string; expiresAt: number } | undefined {
  const match = RECORD_NAME.exec(name);
  return match ? { id: match[2]!, expiresAt: Number(match[1]) + TURN_CHANGE_RETENTION_MS } : undefined;
}

function turnChangeDirectory(sessionFile: string, sessionId: string): string {
  if (!isSafeSessionId(sessionId) || !path.isAbsolute(sessionFile) || !sessionFile.endsWith(".jsonl")) throw new Error("会话记录路径无效");
  return path.join(path.dirname(sessionFile), sessionId, RECORDS_DIR);
}

function isDirectory(dir: string): boolean {
  return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
}

function openRecord(file: string): number {
  const name = fs.lstatSync(file, { bigint: true });
  if (!name.isFile() || name.nlink !== 1n) throw new Error("文件变更记录不可用");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.ino !== name.ino || opened.dev !== name.dev) throw new Error("文件变更记录已变化");
    return fd;
  } catch (error) { fs.closeSync(fd); throw error; }
}

function readBytes(fd: number, length: number, offset: number): Buffer {
  const out = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, out, total, length - total, offset + total);
    if (n === 0) throw new Error("文件变更记录不完整");
    total += n;
  }
  return out;
}

// The small header is readable without opening or decompressing the patch body.
function readHeader(read: (length: number, offset: number) => Buffer): { turn: StoredTurn; offset: number } {
  const prefix = read(8, 0);
  const length = prefix.readUInt32BE(4);
  if (prefix.toString("ascii", 0, 4) !== "EMC1" || length < 1 || length > MAX_HEADER_BYTES) {
    throw new Error("文件变更记录格式无效");
  }
  const turn = JSON.parse(read(length, 8).toString("utf8")) as StoredTurn;
  if (typeof turn.id !== "string" || typeof turn.anchorEntryId !== "string" || !Array.isArray(turn.files)) {
    throw new Error("文件变更记录格式无效");
  }
  return { turn, offset: 8 + length };
}

function encodeHeader(turn: StoredTurn): Buffer {
  const header = Buffer.from(JSON.stringify(turn));
  if (header.length > MAX_HEADER_BYTES) throw new Error("文件变更记录过大");
  const prefix = Buffer.alloc(8);
  prefix.write("EMC1", 0, "ascii");
  prefix.writeUInt32BE(header.length, 4);
  return Buffer.concat([prefix, header]);
}

function readPatches(turn: StoredTurn, body: Buffer): void {
  if (body.length < 1 || body.length > MAX_BODY_BYTES) throw new Error("文件变更内容不可用");
  const raw = gunzipSync(body, { maxOutputLength: MAX_BODY_BYTES });
  const patches = new Map(JSON.parse(raw.toString("utf8")) as Array<[number, StructuredPatch]>);
  for (const [index, file] of turn.files.entries()) {
    if (!file.hasPatch) continue;
    const patch = patches.get(index);
    if (!patch || !Array.isArray(patch.hunks)) throw new Error("文件变更内容不完整");
    file.patch = patch;
  }
}

function replaceFile(file: string, data: readonly Buffer[]): void {
  const stage = path.join(path.dirname(file), `.emchange-${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(stage, "wx", 0o600);
    try {
      for (const part of data) fs.writeFileSync(fd, part);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(stage, file);
  } finally { fs.rmSync(stage, { force: true }); }
}

function ensureTurnChangeDirectory(sessionFile: string, sessionId: string): string {
  if (!fs.lstatSync(sessionFile, { throwIfNoEntry: false })?.isFile()) throw new Error("会话记录已不存在");
  const dir = turnChangeDirectory(sessionFile, sessionId);
  for (const target of [path.dirname(dir), dir]) {
    try { fs.mkdirSync(target, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !isDirectory(target)) throw error; }
  }
  return dir;
}

export async function saveTurnChange(sessionFile: string, sessionId: string, turn: StoredTurn): Promise<void> {
  const createdAt = Date.now();
  const pieces: Array<[number, StructuredPatch]> = [];
  const files = turn.files.map(({ patch, ...file }, index) => {
    if (patch) pieces.push([index, patch]);
    return { ...file, ...(patch ? { hasPatch: true as const } : {}) };
  });
  const header = encodeHeader({ ...turn, files });
  const raw = pieces.length ? Buffer.from(JSON.stringify(pieces)) : null;
  if (raw && raw.length > MAX_BODY_BYTES) throw new Error("文件变更记录过大");
  const body = raw ? await gzipPatch(raw) : null;
  const name = `${createdAt}-${turn.id}.emchange`;
  if (!turnChangeFileIdentity(name)) throw new Error("文件变更标识无效");
  const dir = ensureTurnChangeDirectory(sessionFile, sessionId);
  replaceFile(path.join(dir, name), body ? [header, body] : [header]);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const expired = entry.isFile() ? turnChangeFileIdentity(entry.name) : undefined;
    if (expired && expired.expiresAt <= createdAt) fs.rmSync(path.join(dir, entry.name), { force: true });
  }
}

export function listTurnChangeLocations(sessionFile: string, sessionId: string, now: number, id?: string): TurnChangeLocation[] {
  const dir = turnChangeDirectory(sessionFile, sessionId);
  if (!isDirectory(path.dirname(dir)) || !isDirectory(dir)) return [];
  const result: TurnChangeLocation[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = turnChangeFileIdentity(entry.name);
    if (match && (!id || match.id === id) && match.expiresAt > now) {
      result.push({ file: path.join(dir, entry.name), expiresAt: match.expiresAt });
    }
  }
  return result.sort((a, b) => a.file.localeCompare(b.file));
}

export function readTurnChange(location: TurnChangeLocation, withPatches = false): StoredTurn {
  const fd = openRecord(location.file);
  try {
    const { turn, offset } = readHeader((length, start) => readBytes(fd, length, start));
    if (!withPatches || !turn.files.some(file => file.hasPatch)) return turn;
    const length = fs.fstatSync(fd).size - offset;
    if (length < 1 || length > MAX_BODY_BYTES) throw new Error("文件变更内容不可用");
    readPatches(turn, readBytes(fd, length, offset));
    return turn;
  } finally { fs.closeSync(fd); }
}
