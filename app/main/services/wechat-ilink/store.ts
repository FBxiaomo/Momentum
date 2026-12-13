/**
 * 微信通道的本地状态存储。
 *
 * 落盘位置：`<emHome>/wechat-ilink/`（`emHome()` 已服从 `MOMENTUM_HOME` 覆盖）。
 * 结构与官方 `<stateDir>/openclaw-weixin/` 同形，便于排查时对照：
 *
 * ```
 * wechat-ilink/
 *   ├─ accounts/<accountId>.json                 凭证（token / baseUrl / userId / savedAt），chmod 0600
 *   ├─ accounts/<accountId>.context-tokens.json  context_token 缓存（回复必须原样回带）
 *   ├─ accounts/<accountId>.sync.json            get_updates_buf 游标
 *   └─ accounts/<accountId>.seen.json            消息去重集合（跨重启生效）
 * ```
 *
 * **这些文件必须在 `scripts/check-em-home-paths.mjs` 的 DECLARED 表登记**，并同步到
 * `access-policy.ts` 的保护清单——否则完全访问档下的工具可以改写它们，
 * 等于凭空获得「换绑到别人 bot」或「注入伪造游标」的能力。
 */

import fs from "node:fs";
import path from "node:path";
import { emHome } from "../../utils/paths";
import type { ILinkContextTokenMap, ILinkCredentials, ILinkSyncState } from "./types";

export function wechatRoot(): string {
  return path.join(emHome(), "wechat-ilink");
}

export function accountsDir(): string {
  return path.join(wechatRoot(), "accounts");
}

/** accountId 来自服务端（形如 `xxx@im.bot`），做文件名安全化：非 `[A-Za-z0-9._-]` 一律替换。 */
export function safeAccountFileName(accountId: string): string {
  const safe = accountId.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/^\.+/, "");
  return safe || "default";
}

function accountPath(accountId: string, suffix: string): string {
  return path.join(accountsDir(), `${safeAccountFileName(accountId)}${suffix}`);
}

function ensureAccountsDir(): void {
  fs.mkdirSync(accountsDir(), { recursive: true });
}

function readJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
  } catch {
    // 损坏的文件不应让通道整体起不来：按「没有」处理，扫码会重新覆盖。
    return null;
  }
}

function writeJsonAtomic(filePath: string, value: unknown, mode?: number): void {
  ensureAccountsDir();
  const temp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: "utf-8", mode: mode ?? 0o600 });
  fs.renameSync(temp, filePath);
  if (mode !== undefined) {
    try { fs.chmodSync(filePath, mode); } catch { /* Windows 无 POSIX 权限，忽略 */ }
  }
}

// ── 凭证 ──────────────────────────────────────────────────────────

export function saveCredentials(credentials: ILinkCredentials): void {
  writeJsonAtomic(accountPath(credentials.accountId, ".json"), credentials, 0o600);
}

export function loadCredentials(accountId: string): ILinkCredentials | null {
  const data = readJson<ILinkCredentials>(accountPath(accountId, ".json"));
  if (!data?.token || !data.accountId) return null;
  return {
    accountId: data.accountId,
    token: data.token,
    baseUrl: data.baseUrl || "https://ilinkai.weixin.qq.com",
    userId: data.userId ?? "",
    savedAt: data.savedAt ?? "",
  };
}

export function deleteCredentials(accountId: string): void {
  for (const suffix of [".json", ".context-tokens.json", ".sync.json", ".seen.json"]) {
    try { fs.rmSync(accountPath(accountId, suffix), { force: true }); } catch { /* 忽略 */ }
  }
}

/** 列出已登录账号（按文件修改时间倒序，最新的在前）。 */
export function listAccounts(): ILinkCredentials[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(accountsDir(), { withFileTypes: true });
  } catch {
    return [];
  }
  const result: Array<{ credentials: ILinkCredentials; mtime: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    if (entry.name.endsWith(".context-tokens.json") || entry.name.endsWith(".sync.json") || entry.name.endsWith(".seen.json")) continue;
    const filePath = path.join(accountsDir(), entry.name);
    const data = readJson<ILinkCredentials>(filePath);
    if (!data?.accountId || !data.token) continue;
    const mtime = fs.statSync(filePath, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    result.push({
      credentials: {
        accountId: data.accountId,
        token: data.token,
        baseUrl: data.baseUrl || "https://ilinkai.weixin.qq.com",
        userId: data.userId ?? "",
        savedAt: data.savedAt ?? "",
      },
      mtime,
    });
  }
  return result.sort((a, b) => b.mtime - a.mtime).map((item) => item.credentials);
}

// ── 游标 ──────────────────────────────────────────────────────────

export function loadSyncBuf(accountId: string): string {
  const data = readJson<ILinkSyncState>(accountPath(accountId, ".sync.json"));
  return typeof data?.get_updates_buf === "string" ? data.get_updates_buf : "";
}

export function saveSyncBuf(accountId: string, syncBuf: string): void {
  writeJsonAtomic(accountPath(accountId, ".sync.json"), { get_updates_buf: syncBuf }, 0o600);
}

// ── context_token ─────────────────────────────────────────────────

/** key 为 `${accountId}:${userId}`，等价官方 `session.dmScope per-account-channel-peer`。 */
export function contextTokenKey(accountId: string, userId: string): string {
  return `${accountId}:${userId}`;
}

export function loadContextTokens(accountId: string): ILinkContextTokenMap {
  return readJson<ILinkContextTokenMap>(accountPath(accountId, ".context-tokens.json")) ?? {};
}

export function saveContextTokens(accountId: string, tokens: ILinkContextTokenMap): void {
  writeJsonAtomic(accountPath(accountId, ".context-tokens.json"), tokens, 0o600);
}

// ── 去重集合 ──────────────────────────────────────────────────────

export interface SeenMessageState {
  /** message_id → 首次见到的时间戳（秒）。 */
  message_ids: Record<string, number>;
}

export function loadSeenMessages(accountId: string): SeenMessageState {
  const data = readJson<SeenMessageState>(accountPath(accountId, ".seen.json"));
  return data && typeof data.message_ids === "object" && data.message_ids !== null
    ? { message_ids: data.message_ids }
    : { message_ids: {} };
}

export function saveSeenMessages(accountId: string, state: SeenMessageState): void {
  writeJsonAtomic(accountPath(accountId, ".seen.json"), state, 0o600);
}
