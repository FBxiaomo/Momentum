/**
 * Upload cache service — track, scan, cleanup uploaded files.
 *
 * Files stored in ~/.momentum/uploads/, metadata in .meta.json.
 * Auto-cleanup runs at startup: 60-day age or 10GB cap.
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, lstatSync, unlinkSync } from "node:fs";
import path from "node:path";
import { emHome } from "../utils/paths";

// ── Types ──────────────────────────────────────────

interface UploadOwner {
  projectId: string;
  sessionId: string;
  displayName: string;
  identity: string;
}

export interface FileMeta {
  size: number;
  created: number;
  mobileOwner?: UploadOwner;
}

export interface UploadStatsItem {
  name: string;
  size: number;
  created: number;
  isImage: boolean;
}

export interface UploadStats {
  totalSize: number;
  fileCount: number;
  files: UploadStatsItem[];
}

// ── Paths ──────────────────────────────────────────

const UPLOAD_DIR = path.join(emHome(), "uploads");
const META_FILE = path.join(UPLOAD_DIR, ".meta.json");

function ensureDir(): void {
  if (!existsSync(UPLOAD_DIR)) mkdirSync(UPLOAD_DIR, { recursive: true });
}

// ── Metadata ───────────────────────────────────────

function readMeta(): Record<string, FileMeta> {
  if (!existsSync(META_FILE)) return {};
  return JSON.parse(readFileSync(META_FILE, "utf-8"));
}

function writeMeta(meta: Record<string, FileMeta>): void {
  ensureDir();
  writeFileSync(META_FILE, JSON.stringify(meta, null, 2));
}

// 尚未发送的电脑附件只在原窗口内可登记，重启或被替换的文件均不能靠粘贴路径取得归属。
type PendingUpload = { sender: number; displayName: string };
const pendingDesktop = new Map<string, PendingUpload & { identity: string }>();
function identity(filename: string): string {
  const info = lstatSync(path.join(UPLOAD_DIR, filename), { bigint: true });
  if (!info.isFile() || info.nlink !== 1n || !info.ino) throw Error("Invalid upload");
  return [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join("/");
}

/** Register an uploaded file in metadata (called by saveUpload) */
export function trackUpload(filename: string, size: number, desktop?: PendingUpload): void {
  const meta = readMeta();
  const existing = meta[filename];
  meta[filename] = {
    size,
    created: existing?.created || Date.now(),
  };
  writeMeta(meta);
  pendingDesktop.delete(filename);
  if (desktop && isSafeUploadName(filename)) {
    try {
      if (pendingDesktop.size >= 512) pendingDesktop.delete(pendingDesktop.keys().next().value!);
      pendingDesktop.set(filename, { ...desktop, identity: identity(filename) });
    } catch { /* 本地上传成功但无法确认来源，禁用移动端回读。 */ }
  }
}

export function bindDesktopUploads(projectId: string, sessionId: string, sender: number, message: string): void {
  const files: Array<{ path: string; name: string }> = [];
  for (const match of message.matchAll(/^\[(?:Image|File)\s+#\d+:\s*([^\r\n\]]+)\]\s*$/gm)) {
    const file = match[1].trim();
    const name = path.basename(file);
    const item = pendingDesktop.get(name);
    if (!item || sender !== item.sender || path.dirname(file) !== UPLOAD_DIR) continue;
    pendingDesktop.delete(name);
    try {
      if (identity(name) === item.identity) files.push({ path: file, name: item.displayName });
    } catch { /* 已失效的草稿副本不再登记。 */ }
  }
  bindMobileUploads(projectId, sessionId, files);
}

/** 只在消息发送成功后登记归属。索引故障不能让手机误以为发送失败而重发。 */
export function bindMobileUploads(projectId: string, sessionId: string, files: { path: string; name: string }[]): void {
  if (!files.length) return;
  try {
    const meta = readMeta();
    for (const file of files) {
      const name = path.basename(file.path);
      if (path.dirname(file.path) !== UPLOAD_DIR || !isSafeUploadName(name) || !Object.hasOwn(meta, name)) continue;
      if (meta[name].mobileOwner) continue;
      const displayName = path.basename(file.name.replaceAll("\\", "/"));
      meta[name].mobileOwner = { projectId, sessionId, displayName, identity: identity(name) };
    }
    writeMeta(meta);
  } catch { /* 未登记的临时副本不向移动端提供下载。 */ }
}

export function mobileUploadName(filename: string, projectId: string, sessionId: string): string | undefined {
  if (!isSafeUploadName(filename)) return;
  try {
    const owner = readMeta()[filename]?.mobileOwner;
    if (owner && owner.projectId === projectId && owner.sessionId === sessionId && owner.identity === identity(filename)) return owner.displayName;
  } catch { /* 索引不可用时拒绝读取。 */ }
  return;
}

/** Scan uploads with sorting */
export function getUploadStats(sortBy: "time" | "size" = "time"): UploadStats {
  ensureDir();
  const meta = readMeta();
  const files: UploadStatsItem[] = [];
  let totalSize = 0;

  for (const entry of readdirSync(UPLOAD_DIR)) {
    if (entry === ".meta.json") continue;
    const filePath = path.join(UPLOAD_DIR, entry);
    if (!statSync(filePath).isFile()) continue;
    const m = meta[entry];
    const stats = statSync(filePath);
    const isImage = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(entry);
    files.push({
      name: entry,
      size: m?.size || stats.size,
      created: m?.created || stats.mtimeMs,
      isImage,
    });
    totalSize += m?.size || stats.size;
  }

  files.sort((a, b) => sortBy === "size" ? b.size - a.size : b.created - a.created);
  return { totalSize, fileCount: files.length, files };
}

// ── Cleanup ────────────────────────────────────────

/** 上传文件名安全校验:必须是顶层文件名（无路径分隔符/穿越段）且 resolve 后落在 UPLOAD_DIR 内。
 *  cleanFiles 收到渲染层传入的文件名——`../../x` 之类经 path.join 会逃出目录删任意文件 */
function isSafeUploadName(name: string): boolean {
  if (!name || typeof name !== "string") return false;
  if (path.basename(name) !== name) return false;
  const base = path.resolve(UPLOAD_DIR);
  const target = path.resolve(base, name);
  return target === base ? false : target.startsWith(base + path.sep);
}

/** Delete specified files */
export function cleanFiles(filenames: string[]): number {
  let deleted = 0;
  const meta = readMeta();
  for (const name of filenames) {
    if (!isSafeUploadName(name)) {
      console.warn(`[upload-cache] 跳过不安全的清理目标: ${name}`);
      continue;
    }
    const filePath = path.join(UPLOAD_DIR, name);
    if (existsSync(filePath)) {
      unlinkSync(filePath);
      deleted++;
    }
    delete meta[name];
  }
  writeMeta(meta);
  return deleted;
}

/** Delete all uploads */
export function cleanAll(): number {
  const meta = readMeta();
  let deleted = 0;
  for (const name of Object.keys(meta)) {
    if (isSafeUploadName(name) && existsSync(path.join(UPLOAD_DIR, name))) {
      unlinkSync(path.join(UPLOAD_DIR, name));
      deleted++;
    }
    delete meta[name];
  }
  writeMeta({});
  return deleted;
}

/** Delete files older than `maxAgeDays` days, or reduce total to `maxSizeBytes` */
export function autoClean(maxAgeDays = 60, maxSizeBytes = 10 * 1024 * 1024 * 1024): number {
  const stats = getUploadStats("time");
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const toDelete = new Set<string>();
  let totalAfter = stats.totalSize;

  for (const f of stats.files) {
    if (f.created < cutoff) { toDelete.add(f.name); totalAfter -= f.size; }
  }

  // If still over max, delete oldest first until under 80% of max
  if (totalAfter > maxSizeBytes) {
    for (const f of stats.files) {
      if (toDelete.has(f.name)) continue;
      toDelete.add(f.name);
      totalAfter -= f.size;
      if (totalAfter < maxSizeBytes * 0.8) break;
    }
  }

  if (toDelete.size > 0) cleanFiles([...toDelete]);
  return toDelete.size;
}
