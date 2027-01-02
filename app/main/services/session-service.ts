import { forgetWorkspaceBinding } from "./project-workspace-bindings";
import { continuation, isHiddenMessage, isLegacyTaskResumePrompt, readContinuationModelChange } from "../../shared/continuation";
import { toolMessageForUi } from "../../shared/tool-presentation";
/**
 * Session Service — 基于 Pi SessionManager 的会话管理
 *
 * 职责：
 *  - 会话列表 / 设计会话列表
 *  - 会话消息加载
 *  - 重命名 / 删除 / 置顶 / 归档
 *
 * 元数据文件（~/.momentum/）：
 *  - pinned-sessions.json   → { sessionId: timestamp }
 *  - archived-sessions.json  → { sessionId: timestamp }
 *  - session-titles.json     → { sessionId: title }
 *  - session-types.json      → { sessionId: "mint"|"designer" }
 *
 *  ⚠️ 与 `session-pins.json` 区分：本文件的 pin 是「会话置顶」（列表排序）；
 *     `session-pins.json` 是会话内的「内容便签（Pin）」。两者互不影响，不要合并。
 */

import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { resolveHome, emHome } from "../utils/paths";
import { deleteCache, readCache, writeCache } from "./session-cache";
import { createComposerDraftStore } from "./composer-drafts";
import { isSafeSessionId } from "../../shared/session-id";
import type { SessionForkResult } from "../../shared/session-fork";
import { fallbackSessionTitle, isLegacyFallbackSessionTitle, type SessionTitleResult } from "../../shared/session-title";
import { generateSessionTitle, type TitleBackend } from "./session-title";
import type { ContextEditEntry } from "@earendil-works/pi-coding-agent";
import { listPiSessions } from "./pi-session";
import { ensureSessionManagerClass } from "./pi-session-dir";
import { assertSessionIdAvailable, findUniqueSessionProject, inspectProjectHistory, inspectProjectSession, type OwnedProjectSession } from "./project-session-ownership";
import { findProjectSubagent, sessionContainers } from "./project-session-files";
import { getSessionDataHelpers, type AgentSession } from "./pi-sdk";
import { normalizePermissionMode } from "./permission/execution-context";
import { sessionAgentTypes, saveSessionTypes } from "./agent/session-types";
import { atomicWrite, lockConfigDirectory } from "./native-config-storage";
import { readProtectedJsonOrThrow, writeProtectedJson } from "./config-protection";
import { droppedContextIds, imageStrippedContextIds } from "./context-edit";
import { broadcast, broadcastDesktop } from "./ipc-broadcast";
import { compactionSummaryNotice } from "../../shared/prompts";
import { deleteSessionTodos } from "./session-todos";
import { readSessionPreview, readSessionPreviews } from "./session-preview";
import { readSessionListMetadata, toSessionListMetadata, type SessionListMetadata } from "./session-list-metadata";

const DATA_DIR = emHome();
const PINNED_PATH = path.join(DATA_DIR, "pinned-sessions.json");
const ARCHIVED_PATH = path.join(DATA_DIR, "archived-sessions.json");
const TITLES_PATH = path.join(DATA_DIR, "session-titles.json");
const SESSION_TYPES_PATH = path.join(DATA_DIR, "session-types.json");

// ── 类型 ────────────────────────────────────────────

interface SessionListItem extends SessionListMetadata {
  lastMessage?: string;
  pinnedAt?: number;
  archivedAt?: number;
  agentType?: string;
}

interface SessionMessage {
  type: "user" | "assistant" | "toolResult" | "modelChange";
  uuid: string;
  session_id: string;
  message: unknown;
  parent_tool_use_id: string | null;
  created_at?: number;
  /** 本条被「移出上下文」（轻档，appendContextEdit）摘掉——它的条目仍在当前分支上、历史上照旧可见，
   *  只是不在模型视野里。前端据此在气泡上标「已退出上下文」并给「恢复进上下文」入口
   *  （不标的话重开会话后这条看起来与在上下文里无异，而模型其实看不到它）。 */
  out_of_context?: boolean;
  image_stripped?: boolean;
}

// ── 工具函数 ────────────────────────────────────────

function metadataOptions<T extends string | number>(kind: "string" | "number") {
  return {
    dataDir: DATA_DIR,
    fallback: (): Record<string, T> => Object.create(null),
    validate(row: unknown): Record<string, T> | undefined {
      if (!row || typeof row !== "object" || Array.isArray(row) || Object.values(row).some(value =>
        typeof value !== kind || (kind === "number" && !Number.isFinite(value)))) return undefined;
      return Object.assign(Object.create(null), row);
    },
  };
}

function readMetadata<T extends string | number>(file: string, kind: "string" | "number"): Record<string, T> {
  return readProtectedJsonOrThrow(file, metadataOptions<T>(kind));
}

// 只读投影可降级；写入口必须先用严格读取，不能拿这个空值回写原件。
function viewMetadata<T extends string | number>(file: string, kind: "string" | "number"): Record<string, T> {
  try { return readMetadata<T>(file, kind); }
  catch { return Object.create(null); }
}

const readPinned = () => viewMetadata<number>(PINNED_PATH, "number");
export function isSessionArchived(id: string): boolean {
  return Boolean(readMetadata<number>(ARCHIVED_PATH, "number")[id]);
}

const readArchived = () => viewMetadata<number>(ARCHIVED_PATH, "number");
const readTitles = () => viewMetadata<string>(TITLES_PATH, "string");
const readSessionTypes = () => viewMetadata<string>(SESSION_TYPES_PATH, "string");

function writeMetadata(file: string, data: Record<string, string | number>) {
  writeProtectedJson(file, data, metadataOptions(file === PINNED_PATH || file === ARCHIVED_PATH ? "number" : "string"));
}

function requireOwnedSession(sessionId: string, projectPath?: string): OwnedProjectSession {
  if (!isSafeSessionId(sessionId)) throw new Error("Invalid session identity");
  const root = projectPath ?? findUniqueSessionProject(sessionId);
  const owner = root && inspectProjectSession({ projectPath: root }, sessionId);
  if (!owner || !owner.ok) throw new Error("Session ownership unavailable");
  return owner.session;
}

function getDesignSessionIds(): Set<string> {
  const types = readSessionTypes();
  return new Set(
    Object.entries(types)
      .filter(([, type]) => type === "designer")
      .map(([id]) => id)
  );
}

function toListItem(
  metadata: SessionListMetadata,
  pinned: Record<string, number>,
  archived: Record<string, number>,
  titles: Record<string, string>,
  preview = "",
): SessionListItem {
  const id = metadata.sessionId;
  return {
    ...metadata,
    // SDK 写入失败时的标题回退记录必须优先于仍留在原生文件里的旧标题。
    title: titles[id] || metadata.title,
    lastMessage: preview,
    pinnedAt: pinned[id] || undefined,
    archivedAt: archived[id] || undefined,
  };
}

/** 排序：置顶 > 时间 */
function sortSessions(list: SessionListItem[]): SessionListItem[] {
  return list.sort((a, b) => {
    const ap = a.pinnedAt || 0;
    const bp = b.pinnedAt || 0;
    if (ap && bp) return bp - ap;
    if (ap) return -1;
    if (bp) return 1;
    return b.updatedAt - a.updatedAt;
  });
}

// ── 公开 API ─────────────────────────────────────────

// Android 文件分块、会话快照和侧栏共用原生元数据索引；归档状态仍按每次请求重新读取。
async function currentSessionMetadata(resolved: string) {
  await ensureSessionManagerClass();
  const scope = { projectPath: resolved };
  const { owned } = inspectProjectHistory(scope);
  const rows = await readSessionListMetadata(resolved, owned, async () => {
    const listed = await listPiSessions(resolved);
    void completeLegacyFallbackTitles(resolved, listed);
    return listed;
  });
  const current = new Map(inspectProjectHistory(scope).owned.map(session => [session.sessionId, session.file]));
  const previous = new Map(owned.map(session => [session.sessionId, session.file]));
  return rows.filter(row => current.has(row.sessionId) && current.get(row.sessionId) === previous.get(row.sessionId));
}

export async function listSessions(
  projectPath: string,
  { includePreview = true }: { includePreview?: boolean } = {},
): Promise<SessionListItem[]> {
  const resolved = path.resolve(resolveHome(projectPath));
  if (!includePreview) {
    const sessions = await currentSessionMetadata(resolved);
    const pinned = readPinned();
    const archived = readArchived();
    const titles = readTitles();
    return sortSessions(sessions.map(session => toListItem(session, pinned, archived, titles)));
  }
  const sessions = await listPiSessions(resolved);
  void completeLegacyFallbackTitles(resolved, sessions);
  const previews = await readSessionPreviews(sessions);
  const owned = new Set(inspectProjectHistory({ projectPath: resolved }).owned.map(s => s.file));
  const pinned = readPinned();
  const archived = readArchived();
  const titles = readTitles();
  return sortSessions(
    sessions
      .filter(s => owned.has(s.path))
      .map((s) => toListItem(toSessionListMetadata(s), pinned, archived, titles, previews.get(s.path)))
  );
}

export async function listDesignSessions(projectPath: string): Promise<SessionListItem[]> {
  const resolved = path.resolve(resolveHome(projectPath));
  const sessions = await listPiSessions(resolved);
  void completeLegacyFallbackTitles(resolved, sessions);
  const previews = await readSessionPreviews(sessions);
  const owned = new Set(inspectProjectHistory({ projectPath: resolved }).owned.map(s => s.file));
  const pinned = readPinned();
  const archived = readArchived();
  const titles = readTitles();
  const designIds = getDesignSessionIds();

  return sortSessions(
    sessions
      .filter((s) => owned.has(s.path) && designIds.has(s.id))
      .map((s) => toListItem(toSessionListMetadata(s), pinned, archived, titles, previews.get(s.path)))
  );
}

export async function getSessionMessages(
  sessionId: string,
  projectPath: string,
  includeToolResult: boolean | "activity" = true,
): Promise<SessionMessage[]> {
  try {
    const manager = await openProjectSessionManager(sessionId, projectPath);
    return manager ? await parseEntriesToMessages(manager, sessionId, includeToolResult) : [];
  } catch { return []; }
}

export async function openProjectSessionManager(sessionId: string, projectPath: string) {
  if (!isSafeSessionId(sessionId)) return;
  const Manager = await ensureSessionManagerClass();
  const owned = inspectProjectSession({ projectPath: path.resolve(resolveHome(projectPath)) }, sessionId);
  if (!owned.ok) return;
  return Manager.open(owned.session.file, owned.session.directory, owned.session.workspacePath);
}

/** 从磁盘快照派生独立会话，旧格式迁移也只在内存中进行。 */
export async function forkSession(
  sourceId: string,
  entryId: string,
  projectPath: string,
  formatTitle: (sourceTitle: string) => string,
  defaultPermissionMode?: string,
): Promise<SessionForkResult> {
  if (!isSafeSessionId(sourceId)) return { ok: false, reason: "source-unavailable" };
  const cwd = path.resolve(resolveHome(projectPath));
  const [SM, { parseSessionEntries }] = await Promise.all([ensureSessionManagerClass(), getSessionDataHelpers()]);
  const owned = inspectProjectSession({ projectPath: cwd }, sourceId);
  if (!owned.ok) return { ok: false, reason: "source-unavailable" };
  const { directory: dir, file: sourceFile } = owned.session;
  const entries = parseSessionEntries(readFileSync(sourceFile, "utf-8"));
  const sourceHeader = entries[0];
  if (sourceHeader?.type !== "session" || sourceHeader.id !== sourceId) {
    return { ok: false, reason: "source-unavailable" };
  }
  const manager = SM.inMemory(cwd, undefined, entries);
  const branch = manager.getBranch();
  const index = branch.findIndex(entry => entry.id === entryId);
  const point = branch[index];
  if (point?.type !== "message") return { ok: false, reason: "invalid-point" };
  const message = point.message;
  if (message.role !== "user" && (message.role !== "assistant" ||
    ["aborted", "error", "toolUse"].includes(message.stopReason) ||
    message.content.some(block => block.type === "toolCall"))) {
    return { ok: false, reason: "invalid-point" };
  }

  // 保留对截点之前消息的最新上下文编辑，避免重新带入已摘掉的文字或图片。
  const inherited = new Set(branch.slice(0, index + 1).map(entry => entry.id));
  const edits = new Map<string, ContextEditEntry>();
  for (const entry of branch.slice(index + 1)) {
    if (entry.type === "context_edit" && inherited.has(entry.targetId)) edits.set(entry.targetId, entry);
  }
  const fallbackTitle = readTitles()[sourceId];
  const sourceTitle = typeof fallbackTitle === "string" ? fallbackTitle : (manager.getSessionName() ?? "");
  const title = formatTitle(Array.from(sourceTitle).slice(0, 64).join(""));

  manager.createBranchedSession(entryId);
  for (const edit of edits.values()) manager.appendContextEdit(edit.targetId, edit.replacement);
  manager.appendSessionInfo(title);
  const header = manager.getHeader()!;
  const sessionId = header.id;
  assertSessionIdAvailable(cwd, sessionId);
  const file = path.join(dir, `${header.timestamp.replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
  const transcript = [{ ...header, parentSession: sourceFile }, ...manager.getEntries()]
    .map(entry => JSON.stringify(entry)).join("\n") + "\n";

  const originalCache = readCache(sourceId);
  const isDesigner = sessionAgentTypes.get(sourceId) === "designer";
  writeCache(sessionId, {
    permissionMode: normalizePermissionMode(originalCache?.permissionMode ?? defaultPermissionMode) === "readonly" ? "readonly" : "standard",
    contextUsage: 0,
    model: originalCache?.model,
    thinkingLevel: originalCache?.thinkingLevel,
    memoryMode: originalCache?.memoryMode,
  });
  try {
    atomicWrite(file, transcript);
  } catch (error) {
    try { deleteCache(sessionId); } catch (cleanupError) { console.warn("[session] 清理未完成分支的缓存失败:", cleanupError); }
    throw error;
  }
  if (isDesigner) {
    sessionAgentTypes.set(sessionId, "designer");
    saveSessionTypes(sessionAgentTypes);
  }
  return { ok: true, sessionId, title, isDesigner };
}

/** 磁盘消息块归一化:Pi 磁盘 jsonl 的 toolCall+arguments → 统一 tool_use+input(保留 id/name/thinking)。
 *  流式路径已在 event-bridge 归一化,此处让磁盘历史与流式格式一致,前端只认一种。 */
function normalizeToolCallBlocks(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.map((b) => {
    if (typeof b !== "object" || b === null) return b;
    const block = b as Record<string, unknown>;
    if (block.type === "toolCall") {
      const { arguments: args, ...rest } = block;
      return { ...rest, type: "tool_use", input: (block.input as Record<string, unknown>) ?? (args as Record<string, unknown>) };
    }
    return block;
  });
}

/** 取当前分支（文件尾回溯到根）上的条目。
 *  会话文件是 append-only 树：打断撤回会把废弃分支留在文件里（消息+空回复）——
 *  直接读全部条目会把已作废的消息又显示出来，与上下文不一致。
 *
 *  **真相源是文件尾而不是 SessionManager 的 leaf**：leaf 只存内存、不落盘，SDK 重开文件时
 *  一律把它设成最后一条条目（`_buildIndex`），所以它并不可靠；而撤回成功后追加的
 *  `em_rewind_pin`（见 agent-service 的 rewindBranchTo）保证「文件尾 = 当前分支末端」。
 *  两者不一致时按文件尾解析并留痕——不一致本身就是「有撤回没被钉住」的信号。 */
function currentBranchEntries(mgr: { getEntries(): unknown[]; getLeafId(): string | null }): unknown[] {
  const all = mgr.getEntries() as Array<{ id: string; parentId?: string | null }>;
  if (all.length === 0) return [];
  const byId = new Map(all.map((e) => [e.id, e]));
  const tail = all[all.length - 1];
  const leafId = mgr.getLeafId();
  if (leafId && leafId !== tail.id) {
    console.warn(
      `[session] 分支起点与文件尾不一致（leaf=${leafId} tail=${tail.id}）——按文件尾解析；` +
      `该组合通常意味着存在未被钉住的撤回`,
    );
  }
  let cur = byId.get(tail.id);
  const onPath = new Set<string>();
  while (cur && !onPath.has(cur.id)) {
    onPath.add(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return all.filter((e) => onPath.has(e.id));
}

/** SessionManager entries → SessionMessage[](getSessionMessages / getSubagentMessages 共用)
    activity 只取工具生命周期字段，不格式化或返回原始命令输出。 */
async function parseEntriesToMessages(mgr: { getEntries(): unknown[]; getLeafId(): string | null }, sessionId: string, includeToolResult: boolean | "activity" = false): Promise<SessionMessage[]> {
  const entries = currentBranchEntries(mgr) as Array<{
    type: string;
    id: string;
    timestamp: string;
    message?: unknown;
    customType?: string;
    content?: unknown;
    details?: Record<string, unknown>;
  }>;
  // 被移出上下文的条目（轻档）：它们的条目还在文件里、还在分支上，光看历史分不出「在不在模型视野里」
  const dropped = droppedContextIds(entries);
  const imageStripped = imageStrippedContextIds(entries);
  const messages: SessionMessage[] = [];
  let continuationPending: string | boolean = false;
  for (const entry of entries) {
    if (entry.type === "message") {
      const msg = entry.message as unknown as Record<string, unknown>;
      const role = msg.role as string;
      if (isHiddenMessage(entry) || isHiddenMessage(msg)) continue;
      if (role === "user" && isLegacyTaskResumePrompt(msg.content)) {
        continuationPending = true;
        continue;
      }
      if (role !== "user" && role !== "assistant") {
        if (!(includeToolResult && role === "toolResult")) continue;
      }
      // 磁盘块归一化(toolCall→tool_use)后再透传,前端只认归一化格式
      const outMsg = role === "assistant" && Array.isArray(msg.content)
        ? { ...msg, content: normalizeToolCallBlocks(msg.content) }
        : role !== "toolResult" ? msg : includeToolResult === "activity"
          ? { toolName: msg.toolName, toolCallId: msg.toolCallId, durationMs: msg.durationMs,
              isError: msg.isError, nestedCalls: msg.nestedCalls,
              // 只在本地识别真实工具创建的项目图片。对外投影不带路径、提示词或模型凭据。
              ...(msg.toolName === "generate_image" && !msg.isError && typeof msg.details === "object" && msg.details
                ? { generatedImagePath: (msg.details as Record<string, unknown>).generatedImagePath } : {}) }
          : toolMessageForUi(msg);

      messages.push({
        type: role,
        uuid: entry.id,
        session_id: sessionId,
        message: continuationPending && role === "assistant" ? {
          ...outMsg, continuesInterruptedTurn: true,
          ...(typeof continuationPending === "string" ? { continuationOfTurnId: continuationPending } : {}),
        } : outMsg,
        parent_tool_use_id: null,
        created_at: (msg.created_at as number) ?? new Date(entry.timestamp).getTime(),
        ...(dropped.has(entry.id) ? { out_of_context: true } : {}),
        ...(imageStripped.has(entry.id) ? { image_stripped: true } : {}),
      });
      if (role === "assistant" || role === "user") {
        continuationPending = false;
      }
    } else if (entry.type === "custom_message") {
      // 系统消息(customType: system_message):以 user 形态返回,
      // 前端按 customType/details 渲染;customType/details 透传供识别
      const custom = entry as unknown as {
        customType?: string;
        content?: unknown;
        details?: Record<string, unknown>;
        timestamp?: string;
      };
      // 历史注入的摘要卡（details.kind=summary）不再渲染：摘要卡统一从 compaction 条目生成
      // （同一份摘要只显示一张；旧会话里已注入过的那种仍旧留在文件里，但不再重复显示）
      if (custom.customType === continuation.customType) {
        const id = custom.details?.continuationOfTurnId;
        const change = readContinuationModelChange(custom.details?.modelChange);
        if (change) {
          const timestamp = new Date(entry.timestamp).getTime();
          messages.push({
            type: "modelChange", uuid: entry.id, session_id: sessionId,
            message: { change, timestamp }, parent_tool_use_id: null, created_at: timestamp,
          });
        }
        continuationPending = typeof id === "string" && id ? id : true;
        continue;
      }
      if (isHiddenMessage(custom)) continue;
      // momentum_conversation_settings 是已移除的主对话设置更新消息，旧会话仍隐藏不显示。
      if (custom.details?.kind === "summary" || custom.customType === "momentum_memory" || custom.customType === "momentum_conversation_settings") continue;
      messages.push({
        type: "user",
        uuid: entry.id,
        session_id: sessionId,
        message: {
          role: "user",
          content: custom.content ?? [],
          customType: custom.customType,
          details: custom.details,
          timestamp: new Date(custom.timestamp ?? entry.timestamp).getTime(),
        },
        parent_tool_use_id: null,
        created_at: new Date(custom.timestamp ?? entry.timestamp).getTime(),
        ...(dropped.has(entry.id) ? { out_of_context: true } : {}),
        ...(imageStripped.has(entry.id) ? { image_stripped: true } : {}),
      });
    } else if (entry.type === "compaction") {
      // 压缩记录 = 模型的上下文记忆，同时也当摘要卡显示（用户在压缩后要看摘要）。
      // 显示这一份而不是另注入一条：注入的那条同样进模型上下文，等于同一份摘要存两遍。
      const comp = entry as unknown as { summary?: string; timestamp?: string };
      const summary = comp.summary?.trim();
      if (summary) {
        const ts = new Date(comp.timestamp ?? entry.timestamp).getTime();
        messages.push({
          type: "user",
          uuid: entry.id,
          session_id: sessionId,
          message: {
            role: "user",
            content: compactionSummaryNotice(summary),
            customType: "system_message",
            details: { kind: "summary" },
            timestamp: ts,
          },
          parent_tool_use_id: null,
          created_at: ts,
        });
      }
    }
  }
  return messages;
}

/** 子会话只从已确认的项目与主会话定位，不直接打开请求给出的路径。 */
export async function getSubagentMessages(sessionFile: string, projectPath?: string): Promise<SessionMessage[]> {
  if (!sessionFile || !projectPath) return [];
  try {
    const Manager = await ensureSessionManagerClass();
    const child = findProjectSubagent({ projectPath }, sessionFile);
    return child ? await parseEntriesToMessages(Manager.open(child.file), child.id, true) : [];
  } catch { return []; }
}

export async function getSessionInfo(
  sessionId: string,
  projectPath: string,
  includePreview = true,
): Promise<SessionListItem | null> {
  const resolved = path.resolve(resolveHome(projectPath));
  if (!includePreview) {
    const current = (await currentSessionMetadata(resolved)).find(s => s.sessionId === sessionId);
    return current ? toListItem(current, readPinned(), readArchived(), readTitles()) : null;
  }
  const sessions = await listPiSessions(resolved);
  const info = sessions.find((s) => s.id === sessionId);
  if (!info) return null;
  void completeLegacyFallbackTitles(resolved, [info]);

  const pinned = readPinned();
  const archived = readArchived();
  const titles = readTitles();
  const preview = await readSessionPreview(info.path);
  const owner = inspectProjectSession({ projectPath: resolved }, sessionId);
  return owner.ok && owner.session.file === info.path ? toListItem(toSessionListMetadata(info), pinned, archived, titles, preview) : null;
}

/**
 * 旧回退标题补全：旧版自动命名失败时把会话名写成「首条消息前 15 字 + …」，名字本身缺了后半段。
 * 只认旧回退形状（名字恰为前 15 字加省略号），用户自己改的名不动；补全走 renameSession，广播同步列表与已打开标签。
 */
async function completeLegacyFallbackTitles(
  resolved: string,
  sessions: Array<{ id: string; name?: string; firstMessage?: string }>,
): Promise<void> {
  let customTitles: Record<string, string> | undefined;
  for (const info of sessions) {
    if (!isLegacyFallbackSessionTitle(info.name, info.firstMessage)) continue;
    // 有会话标题回退记录（改名时原生写入失败的落点）说明用户改过名，不用首条消息盖掉。
    if ((customTitles ??= readTitles())[info.id]) continue;
    const full = fallbackSessionTitle(info.firstMessage ?? "");
    if (!full || full === info.name) continue;
    try {
      await renameSession(info.id, full, resolved);
    } catch (error) {
      console.warn("[session] 旧回退标题补全失败:", error);
    }
  }
}

/**
 * 活会话解析器：由主进程启动时接线（返回内存里的 AgentSession，取不到给 null）。
 * 用注入而不是 import agent-service（两者会成循环依赖），session-service 也不需要知道
 * 会话是怎么被管理起来的。
 */
let liveSessionLookup: ((sessionId: string) => AgentSession | null) | null = null;

export function setLiveSessionLookup(fn: (sessionId: string) => AgentSession | null): void {
  liveSessionLookup = fn;
}

const pendingTitles = new Map<string, AbortController>();

function matchingLiveSession(owner: OwnedProjectSession) {
  const live = liveSessionLookup?.(owner.sessionId);
  const manager = live?.sessionManager;
  const file = manager?.getSessionFile();
  return file && path.relative(owner.file, file) === "" && manager?.getSessionId() === owner.sessionId &&
    path.relative(owner.workspacePath, manager.getCwd()) === "" ? live : undefined;
}

export async function autoNameSession(
  sessionId: string, projectPath: string, getBackend: () => Promise<TitleBackend>,
  initial?: { firstMessage: string; signal: AbortSignal },
): Promise<SessionTitleResult> {
  if (!isSafeSessionId(sessionId)) return { ok: false, reason: "failed" };
  let owner: OwnedProjectSession;
  try { await ensureSessionManagerClass(); owner = requireOwnedSession(sessionId, projectPath); }
  catch { return { ok: false, reason: "failed" }; }
  const key = owner.file;
  if (pendingTitles.has(key)) return { ok: false, reason: "busy" };
  const controller = new AbortController();
  pendingTitles.set(key, controller);
  const cancel = initial ? AbortSignal.any([controller.signal, initial.signal]) : controller.signal;
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(60_000)]);
  let announced = false;
  try {
    const resolved = owner.projectPath;
    const manager = matchingLiveSession(owner)?.sessionManager ?? await openProjectSessionManager(sessionId, resolved);
    if (!manager) return { ok: false, reason: "failed" };
    signal.throwIfAborted();
    const alreadyNamed = () => !!manager.getSessionName() || !!readTitles()[sessionId];
    if (initial) {
      if (alreadyNamed()) return { ok: false, reason: "cancelled" };
      broadcastDesktop("agent:session-naming", { sessionId, active: true });
      announced = true;
    }
    const result = await generateSessionTitle(manager.buildSessionProjection().messages, getBackend, signal)
      .catch(() => ({ ok: false, reason: "failed" } as const));
    cancel.throwIfAborted();
    if (initial && alreadyNamed()) return { ok: false, reason: "cancelled" };
    if (result.ok) {
      await renameSession(sessionId, result.title, resolved, signal);
    } else if (initial) {
      // 标题模型不可用时以完整首条消息为名：会话名不再自带省略号，侧栏窄时由 CSS 省略，顶部栏够宽时能看全。
      const fallback = fallbackSessionTitle(initial.firstMessage);
      if (fallback) await renameSession(sessionId, fallback, resolved, cancel);
    }
    return result;
  } catch {
    return { ok: false, reason: cancel.aborted ? "cancelled" : "failed" };
  } finally {
    pendingTitles.delete(key);
    if (announced) broadcastDesktop("agent:session-naming", { sessionId, active: false });
  }
}

export async function renameSession(
  sessionId: string,
  title: string,
  projectPath: string,
  generation?: AbortSignal,
  guard?: () => void,
): Promise<void> {
  const Manager = await ensureSessionManagerClass();
  guard?.();
  const owned = requireOwnedSession(sessionId, projectPath);
  if (!generation) pendingTitles.get(owned.file)?.abort();
  generation?.throwIfAborted();
  const clean = title.replace(/[\r\n]+/g, " ").trim();
  const release = lockConfigDirectory(DATA_DIR);
  try {
    const titles = readMetadata<string>(TITLES_PATH, "string");
    const live = matchingLiveSession(owned);
    try {
      if (live) live.setSessionName(clean);
      else Manager.open(owned.file, owned.directory, owned.workspacePath).appendSessionInfo(clean);
    } catch (error) {
      if (generation) throw error;
      console.warn("[session] 原生会话改名失败，回退到标题记录:", error);
      titles[sessionId] = clean;
      writeMetadata(TITLES_PATH, titles);
      broadcast("agent:session-renamed", { sessionId, title: clean });
      return;
    }
    if (Object.hasOwn(titles, sessionId)) {
      delete titles[sessionId];
      writeMetadata(TITLES_PATH, titles);
    }
  } finally { release(); }
  broadcast("agent:session-renamed", { sessionId, title: clean });
}

export function assertSessionMetadataWritable(): void {
  readMetadata<number>(PINNED_PATH, "number");
  readMetadata<number>(ARCHIVED_PATH, "number");
  readMetadata<string>(TITLES_PATH, "string");
  readMetadata<string>(SESSION_TYPES_PATH, "string");
}

/** 接受删除前已核验的会话快照，仅触碰具名会话的元数据。 */
export function cleanupOwnedSessionMetadata(sessions: readonly OwnedProjectSession[]): void {
  if (!sessions.length) return;
  const pinned = readMetadata<number>(PINNED_PATH, "number");
  const archived = readMetadata<number>(ARCHIVED_PATH, "number");
  const titles = readMetadata<string>(TITLES_PATH, "string");
  const types = readMetadata<string>(SESSION_TYPES_PATH, "string");
  let typesChanged = false;
  for (const { sessionId, projectPath, file } of sessions) {
    pendingTitles.get(file)?.abort();
    delete pinned[sessionId];
    delete archived[sessionId];
    delete titles[sessionId];
    if (Object.hasOwn(types, sessionId)) { delete types[sessionId]; typesChanged = true; }
    sessionAgentTypes.delete(sessionId);
    deleteCache(sessionId);
    forgetWorkspaceBinding(projectPath, sessionId);
    createComposerDraftStore().save(`session:${sessionId}`, "");
    deleteSessionTodos(projectPath, sessionId);
  }
  writeMetadata(PINNED_PATH, pinned);
  writeMetadata(ARCHIVED_PATH, archived);
  writeMetadata(TITLES_PATH, titles);
  if (typesChanged) writeMetadata(SESSION_TYPES_PATH, types);
}

export async function deleteSession(sessionId: string, projectPath: string): Promise<void> {
  await ensureSessionManagerClass();
  const owned = requireOwnedSession(sessionId, projectPath);
  const children = sessionContainers(owned);
  const release = lockConfigDirectory(DATA_DIR);
  try {
    assertSessionMetadataWritable();
    pendingTitles.get(owned.file)?.abort();
    for (const dir of children) rmSync(dir, { recursive: true });
    rmSync(owned.file);
    cleanupOwnedSessionMetadata([owned]);
  } finally { release(); }
}

/** 兼容现存只传 ID 的调用方；G04 必须传宿主解析的项目路径并做权限裁决。 */
export function togglePin(id: string, projectPath?: string): boolean {
  requireOwnedSession(id, projectPath);
  const release = lockConfigDirectory(DATA_DIR);
  try {
    const pinned = readMetadata<number>(PINNED_PATH, "number");
    const nowPinned = !pinned[id];
    if (nowPinned) pinned[id] = Date.now(); else delete pinned[id];
    writeMetadata(PINNED_PATH, pinned);
    return nowPinned;
  } finally { release(); }
}

export function archiveSession(sessionId: string, projectPath?: string): void {
  requireOwnedSession(sessionId, projectPath);
  const release = lockConfigDirectory(DATA_DIR);
  try {
    const archived = readMetadata<number>(ARCHIVED_PATH, "number");
    const pinned = readMetadata<number>(PINNED_PATH, "number");
    archived[sessionId] = Date.now();
    delete pinned[sessionId];
    writeMetadata(ARCHIVED_PATH, archived);
    writeMetadata(PINNED_PATH, pinned);
  } finally { release(); }
}

export function unarchiveSession(sessionId: string, projectPath?: string): void {
  requireOwnedSession(sessionId, projectPath);
  const release = lockConfigDirectory(DATA_DIR);
  try {
    const archived = readMetadata<number>(ARCHIVED_PATH, "number");
    delete archived[sessionId];
    writeMetadata(ARCHIVED_PATH, archived);
  } finally { release(); }
}

export async function hasCustomTitle(sessionId: string, projectPath?: string): Promise<boolean> {
  try {
    const Manager = await ensureSessionManagerClass();
    const owner = requireOwnedSession(sessionId, projectPath);
    if (Object.hasOwn(readTitles(), sessionId) || pendingTitles.has(owner.file)) return true;
    return (await Manager.list(owner.projectPath, owner.directory)).some(row => row.id === sessionId && row.path === owner.file && !!row.name);
  } catch { return false; }
}
