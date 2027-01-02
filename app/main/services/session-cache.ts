/**
 * Session Cache — per-session UI state persisted to disk.
 *
 * Stores non-conversation UI state (permission mode, model, context usage, etc.)
 * keyed by SDK sessionId. Survives app restarts and tab switches.
 *
 * Path: ~/.momentum/session-cache/<sessionId>.json
 */

import { readFileSync, existsSync, mkdirSync, unlinkSync, readdirSync, statSync, lstatSync } from "node:fs";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { setImmediate as yieldToMain } from "node:timers/promises";
import path from "node:path";
import { emHome } from "../utils/paths";
import { isSafeSessionId } from "../../shared/session-id";
import { lockConfigDirectory } from "./native-config-storage";
import { inspectProtectedJson, writeProtectedJson } from "./config-protection";
import { getSessionManagerClass } from "./pi-sdk";

const CACHE_DIR = path.join(emHome(), "session-cache");
const SESSION_CACHE_MAX_ENTRIES = 256;
const sessionMemoryCache = new Map<string, { fingerprint: string; value: SessionCache }>();

function statFingerprint(filePath: string): string | null {
  try {
    const st = lstatSync(filePath, { bigint: true });
    if (!st.isFile()) throw Error("会话缓存不可用");
    return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export interface SessionCache {
  permissionMode: string;
  /** 会话模型由供应商和模型 ID 共同确定。旧缓存可能只有模型 ID。 */
  provider?: string;
  model?: string;
  /** 本会话用户选过的思考等级——持久化后重开会话不再被全局设置覆盖 */
  thinkingLevel?: string;
  memoryMode?: import("../../shared/memory").MemoryMode;
  contextUsage: number | null;
  updatedAt: number;
}

function cachePath(sessionId: string): string {
  if (typeof sessionId !== "string" || !isSafeSessionId(sessionId)) throw new Error("Invalid session cache identity");
  return path.join(CACHE_DIR, `${sessionId}.json`);
}

function ensureDir(): void {
  if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR, { recursive: true });
}

const permissionModes = new Set(["standard", "readonly", "auto-review", "full", "restricted", "sandbox", "auto_review", "bypassPermissions"]);

/** 旧版纯模型缓存保留 UI 值，但缺失的权限字段不能授予写权限。 */
export const sessionCacheOptions = {
  dataDir: emHome(),
  validate(value: unknown): SessionCache | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const row = value as Partial<SessionCache>;
    if (row.permissionMode === undefined && typeof row.model === "string") row.permissionMode = "readonly";
    if (!row.permissionMode || !permissionModes.has(row.permissionMode)) return;
    if (row.contextUsage != null && !Number.isFinite(row.contextUsage)) return;
    if (row.updatedAt !== undefined && !Number.isFinite(row.updatedAt)) return;
    if ([row.provider, row.model, row.thinkingLevel].some(item => item !== undefined && typeof item !== "string")) return;
    if (row.memoryMode !== undefined && !["record", "use", "off"].includes(row.memoryMode)) return;
    return row as SessionCache;
  },
};

export function readCache(sessionId: string): SessionCache | null {
  const p = cachePath(sessionId);
  const fp = statFingerprint(p);
  if (!fp) {
    sessionMemoryCache.delete(sessionId);
    return null;
  }
  const hit = sessionMemoryCache.get(sessionId);
  if (hit && hit.fingerprint === fp) return structuredClone(hit.value);
  const result = inspectProtectedJson(p, sessionCacheOptions);
  if (!result.ok) throw result.error;
  if (result.state === "missing") return null;
  const cache = result.value as SessionCache & { collaborationModeIds?: unknown; collaborationModesLocked?: unknown };
  // 已移除的协作模式选择字段：旧缓存读取时忽略，下次写入自然清理。
  delete cache.collaborationModeIds;
  delete cache.collaborationModesLocked;
  sessionMemoryCache.delete(sessionId);
  if (sessionMemoryCache.size >= SESSION_CACHE_MAX_ENTRIES) {
    const oldest = sessionMemoryCache.keys().next().value;
    if (oldest !== undefined) sessionMemoryCache.delete(oldest);
  }
  sessionMemoryCache.set(sessionId, { fingerprint: fp, value: structuredClone(cache) });
  return cache;
}

function updateCache(sessionId: string, data: Partial<SessionCache> | null): void {
  const target = cachePath(sessionId);
  const release = lockConfigDirectory(CACHE_DIR);
  try {
    statFingerprint(target);
    const current = inspectProtectedJson(target, sessionCacheOptions);
    if (!current.ok) throw current.error;
    const existing = current.value;
    if (!data && !existing) return;
    const merged = {
      permissionMode: "standard", contextUsage: null,
      ...(data ? existing : { permissionMode: existing?.permissionMode, memoryMode: existing?.memoryMode }),
      ...data, updatedAt: Date.now(),
    } as SessionCache & { collaborationModeIds?: unknown; collaborationModesLocked?: unknown };
    delete merged.collaborationModeIds;
    delete merged.collaborationModesLocked;
    if (!sessionCacheOptions.validate(merged)) throw Error("会话缓存参数无效");
    writeProtectedJson(target, merged, sessionCacheOptions, current.state === "present" ? current.sha256 : undefined);
    sessionMemoryCache.delete(sessionId);
  } finally { release(); }
}

export function writeCache(sessionId: string, data: Partial<SessionCache>): void {
  updateCache(sessionId, data);
}

/** 客户端只提交展示字段。显式切档由持锁的 transition 调用。 */
export function writeClientCache(sessionId: string, data: Partial<SessionCache>): void {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("会话缓存参数无效");
  const { permissionMode, thinkingLevel, contextUsage } = data;
  const fields: Partial<SessionCache> = {};
  if (permissionMode !== undefined) {
    if (!["standard", "readonly", "auto-review", "full"].includes(permissionMode)) throw Error("会话权限无效");
    fields.permissionMode = permissionMode;
  }
  if (thinkingLevel !== undefined) fields.thinkingLevel = thinkingLevel;
  if (contextUsage !== undefined) fields.contextUsage = contextUsage;
  if (Object.keys(fields).length) writeCache(sessionId, fields);
}

/** 真实删除由会话服务在删除记录后执行。 */
export function resetClientCache(sessionId: string): void {
  updateCache(sessionId, null);
}

export function deleteCache(sessionId: string): void {
  const p = cachePath(sessionId);
  sessionMemoryCache.delete(sessionId);
  if (existsSync(p)) unlinkSync(p);
}

/** Purge cache files for sessions that no longer exist in the given list of valid IDs.
 *  skipTemp=true 时跳过 `__new_` 前缀——临时 key 的生命周期由 cleanupTempCaches 的
 *  24h 阈值接管,此处不抢(新会话首条消息回绑真实 sid 前重启,待生效的 UI 状态才不会被清)。 */
function cacheFingerprint(file: string): string | null {
  const stat = lstatSync(file, { bigint: true });
  if (!stat.isFile()) return null;
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
}

export function purgeOrphanedCaches(validSessionIds: Set<string>, skipTemp = false, snapshot?: ReadonlyMap<string, string>): number {
  ensureDir();
  let removed = 0;
  for (const file of readdirSync(CACHE_DIR)) {
    if (!file.endsWith(".json")) continue;
    if (skipTemp && file.startsWith("__new_")) continue;
    const sid = file.slice(0, -5);
    if (!validSessionIds.has(sid)) {
      if (snapshot) {
        const original = snapshot.get(file);
        if (!original || cacheFingerprint(path.join(CACHE_DIR, file)) !== original) continue;
      }
      unlinkSync(path.join(CACHE_DIR, file));
      sessionMemoryCache.delete(sid);
      removed++;
    }
  }
  return removed;
}

/**
 * 清理孤儿会话缓存：经 SDK 收集 agent/sessions 下真实会话 header id，
 * 缓存 key 不在集合中的 = 会话已被删除/项目已移除
 * （会话列表不再列出、缓存永远不会被读取）→ 删除。启动时调用，防磁盘堆积。
 * `__new_` 前缀的临时 key 跳过——归 cleanupTempCaches 的 24h 阈值处理,避免误伤
 * 新建会话回绑真实 sid 前重启时待生效的权限/模型选择。
 * 返回删除的文件数。
 */
export async function cleanupOrphanCaches(): Promise<number> {
  if (!existsSync(CACHE_DIR)) return 0; // First startup has no maintenance work.
  // Only pre-existing, unchanged files can be removed after asynchronous discovery.
  // Date.now and filesystem mtime are not a reliable shared clock/precision boundary.
  const snapshot = new Map<string, string>();
  let scanned = 0;
  for (const file of await readdir(CACHE_DIR)) {
    if (!file.endsWith(".json") || file.startsWith("__new_")) continue;
    if (++scanned % 16 === 0) await yieldToMain();
    const fingerprint = cacheFingerprint(path.join(CACHE_DIR, file));
    if (fingerprint) snapshot.set(file, fingerprint);
  }
  const sessionsRoot = path.join(emHome(), "agent", "sessions");
  const valid = new Set<string>();
  let complete = true;
  const directories: Array<{ dir: string; files: number }> = [];
  const walk = async (d: string): Promise<void> => {
    let entries;
    try { entries = await readdir(d, { withFileTypes: true }); }
    catch (error) {
      complete = false;
      console.warn(`[session-cache] Session scan incomplete; retaining caches (${(error as NodeJS.ErrnoException).code ?? "unknown"}): ${d}`);
      return;
    }
    let files = 0;
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.name.endsWith(".jsonl")) files++;
    }
    if (files) directories.push({ dir: d, files });
  };
  await walk(sessionsRoot);
  if (!complete) return 0;
  // The SDK identifies sessions from headers, including imported/custom IDs and
  // renamed transcript files. Filename guesses cannot prove a cache is orphaned.
  if (directories.length) {
    const SM = await getSessionManagerClass();
    for (const directory of directories) {
      const sessions = await SM.listAll(directory.dir);
      if (sessions.length !== directory.files) {
        console.warn(`[session-cache] Session metadata scan incomplete; retaining caches: ${directory.dir}`);
        return 0;
      }
      for (const session of sessions) valid.add(session.id);
    }
  }
  let removed = 0;
  for (const [name, fingerprint] of snapshot) {
    if (valid.has(name.slice(0, -5))) continue;
    if (++scanned % 16 === 0) await yieldToMain();
    const file = path.join(CACHE_DIR, name);
    // No asynchronous gap between the final check and deletion.
    if (existsSync(file) && cacheFingerprint(file) === fingerprint) {
      unlinkSync(file);
      sessionMemoryCache.delete(name.slice(0, -5));
      removed++;
    }
  }
  return removed;
}

/**
 * 清理临时会话缓存（__new_ 前缀）。历史版本代码会在新会话首条消息前把 UI 状态
 * （权限模式/模型/思考等级）写入临时 key，真实会话创建后这些文件永远不会再被读取
 * （读取方要么按真实 sid、要么经临时→真实映射解析）。兜底清理：仅删除 mtime 超过
 * maxAgeMs 的文件——临时 key 正常生命周期只有几秒（发送首条消息到回绑），24h 阈值
 * 绝不误伤正在发送中的瞬时文件，只清历史残留，防止磁盘堆积。
 * 返回删除的文件数。
 */
export function cleanupTempCaches(maxAgeMs = 24 * 60 * 60 * 1000): number {
  if (!existsSync(CACHE_DIR)) return 0;
  let removed = 0;
  const now = Date.now();
  for (const file of readdirSync(CACHE_DIR)) {
    if (!file.startsWith("__new_") || !file.endsWith(".json")) continue;
    const p = path.join(CACHE_DIR, file);
    try {
      if (now - statSync(p).mtimeMs > maxAgeMs) {
        unlinkSync(p);
        sessionMemoryCache.delete(file.slice(0, -5));
        removed++;
      }
    } catch { /* 文件已被删/权限异常 → 跳过 */ }
  }
  return removed;
}
