import { forgetWorkspaceBinding,readWorkspaceBinding } from "./project-workspace-bindings";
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

import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync, rmdirSync, lstatSync } from "node:fs";
import path from "node:path";
import { resolveHome, emHome } from "../utils/paths";
import { deleteCache, readCache, writeCache } from "./session-cache";
import { createComposerDraftStore } from "./composer-drafts";
import { isSafeSessionId } from "../../shared/session-id";
import type { SessionForkResult } from "../../shared/session-fork";
import { fallbackSessionTitle, isLegacyFallbackSessionTitle, type SessionTitleResult } from "../../shared/session-title";
import { generateSessionTitle, type TitleBackend } from "./session-title";
import type { ContextEditEntry } from "@earendil-works/pi-coding-agent";
import { listPiSessions, findPiSessionFile, getPiSessionDir, tryGetPiSessionDir } from "./pi-session";
import { ensureSessionManagerClass, isEmptyDirShell } from "./pi-session-dir";
import { getSessionDataHelpers, getSessionManagerClass, type AgentSession } from "./pi-sdk";
import { normalizePermissionMode } from "./permission/execution-context";
import { sessionAgentTypes, saveSessionTypes } from "./agent/session-types";
import { atomicWrite } from "./native-config-storage";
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

function ensureDir(): void {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (existsSync(filePath)) return JSON.parse(readFileSync(filePath, "utf-8"));
  } catch { /* ignore */ }
  return fallback;
}

function writeJson(filePath: string, data: unknown): void {
  ensureDir();
  writeFileSync(filePath, JSON.stringify(data, null, 2));
}

function readPinned(): Record<string, number> {
  return readJson(PINNED_PATH, {});
}

function writePinned(data: Record<string, number>): void {
  writeJson(PINNED_PATH, data);
}

function readArchived(): Record<string, number> {
  return readJson(ARCHIVED_PATH, {});
}

function writeArchived(data: Record<string, number>): void {
  writeJson(ARCHIVED_PATH, data);
}

function readTitles(): Record<string, string> {
  return readJson(TITLES_PATH, {});
}

function writeTitles(data: Record<string, string>): void {
  writeJson(TITLES_PATH, data);
}

function clearTitleFallback(sessionId: string): void {
  const titles = readTitles();
  if (!(sessionId in titles)) return;
  delete titles[sessionId];
  try { writeTitles(titles); } catch (error) { console.warn("[session] 清理旧标题回退记录失败:", error); }
}

function readSessionTypes(): Record<string, string> {
  return readJson(SESSION_TYPES_PATH, {});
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
  const manager = await ensureSessionManagerClass();
  const dir = getPiSessionDir(resolved);
  return readSessionListMetadata(dir, async () => {
    const listed = await manager.list(resolved, dir);
    void completeLegacyFallbackTitles(resolved, listed);
    return listed;
  });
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
  const pinned = readPinned();
  const archived = readArchived();
  const titles = readTitles();
  return sortSessions(
    sessions
      .map((s) => toListItem(toSessionListMetadata(s), pinned, archived, titles, previews.get(s.path)))
  );
}

export async function listDesignSessions(projectPath: string): Promise<SessionListItem[]> {
  const resolved = path.resolve(resolveHome(projectPath));
  const sessions = await listPiSessions(resolved);
  void completeLegacyFallbackTitles(resolved, sessions);
  const previews = await readSessionPreviews(sessions);
  const pinned = readPinned();
  const archived = readArchived();
  const titles = readTitles();
  const designIds = getDesignSessionIds();

  return sortSessions(
    sessions
      .filter((s) => designIds.has(s.id))
      .map((s) => toListItem(toSessionListMetadata(s), pinned, archived, titles, previews.get(s.path)))
  );
}

export async function getSessionMessages(
  sessionId: string,
  projectPath: string,
  includeToolResult: boolean | "activity" = true,
): Promise<SessionMessage[]> {
  const resolved = path.resolve(resolveHome(projectPath));
  const file = await findPiSessionFile(resolved, sessionId);
  if (!file) return [];
  try {
    const SM = await getSessionManagerClass();
    const mgr = SM.open(file, getPiSessionDir(resolved), resolved);
    // includeToolResult: 主会话历史也带工具结果(前端 mapSessionMessages 按 toolCallId 关联显示)
    return parseEntriesToMessages(mgr, sessionId, includeToolResult);
  } catch {
    return [];
  }
}

/** Open only a session that the SDK lists for this project. */
export async function openProjectSessionManager(sessionId: string, projectPath: string) {
  if (!isSafeSessionId(sessionId)) return;
  const resolved = path.resolve(resolveHome(projectPath));
  const file = await findPiSessionFile(resolved, sessionId);
  if (!file || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const Manager = await ensureSessionManagerClass();
  return Manager.open(file, getPiSessionDir(resolved), resolved);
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
  const dir = getPiSessionDir(cwd);
  const sourceFile = SM.findById(cwd, sourceId, dir);
  if (!sourceFile || !lstatSync(sourceFile, { throwIfNoEntry: false })?.isFile()) {
    return { ok: false, reason: "source-unavailable" };
  }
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
  const file = path.join(dir, `${header.timestamp.replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
  const transcript = [{ ...header, parentSession: sourceFile }, ...manager.getEntries()]
    .map(entry => JSON.stringify(entry)).join("\n") + "\n";

  const originalCache = readCache(sourceId);
  const isDesigner = sessionAgentTypes.get(sourceId) === "designer";
  writeCache(sessionId, {
    permissionMode: normalizePermissionMode(originalCache?.permissionMode ?? defaultPermissionMode) === "readonly" ? "readonly" : "standard",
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
  while (cur) {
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

/** 读取子 Agent 会话消息(前端查看 Agent 过程用)。
 *  sessionFile: 子会话 jsonl 绝对路径(executor 记录,委派进度透传)。
 *  SM.open 只传文件路径——SDK 从文件 header 的 session 条目自动读 cwd/sessionDir,
 *  无需外部传 projectPath(子会话不在 listPiSessions 可见范围)。
 *  会话 ID 从文件名尾段提取(<时间戳>_<sessionId>.jsonl)。 */
export async function getSubagentMessages(sessionFile: string, projectPath?: string): Promise<SessionMessage[]> {
  if (!sessionFile) return [];
  const sid = path.basename(sessionFile).replace(/\.[^.]+$/, "").split("_").pop() || sessionFile;
  try {
    const SM = await getSessionManagerClass();
    if (projectPath && !existsSync(sessionFile) && path.basename(path.dirname(sessionFile)) === "subagents") {
      const parentId = path.basename(path.dirname(path.dirname(sessionFile)));
      if (isSafeSessionId(parentId) && path.extname(sessionFile) === ".jsonl") {
        await ensureSessionManagerClass();
        const relocated = path.join(getPiSessionDir(projectPath), parentId, "subagents", path.basename(sessionFile));
        if (existsSync(relocated)) sessionFile = relocated;
      }
    }
    const mgr = SM.open(sessionFile);
    // 子 Agent 过程读取需要 toolResult 消息(工具输出)——主会话历史(getSessionMessages)不需要
    return parseEntriesToMessages(mgr, sid, true);
  } catch {
    return [];
  }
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
  return toListItem(toSessionListMetadata(info), pinned, archived, titles, await readSessionPreview(info.path));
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

export async function autoNameSession(
  sessionId: string, projectPath: string, getBackend: () => Promise<TitleBackend>,
  initial?: { firstMessage: string; signal: AbortSignal },
): Promise<SessionTitleResult> {
  if (!isSafeSessionId(sessionId)) return { ok: false, reason: "failed" };
  if (pendingTitles.has(sessionId)) return { ok: false, reason: "busy" };
  const controller = new AbortController();
  pendingTitles.set(sessionId, controller);
  const cancel = initial ? AbortSignal.any([controller.signal, initial.signal]) : controller.signal;
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(60_000)]);
  let announced = false;
  try {
    const resolved = path.resolve(resolveHome(projectPath));
    const manager = liveSessionLookup?.(sessionId)?.sessionManager ?? await openProjectSessionManager(sessionId, resolved);
    const bound=readWorkspaceBinding(resolved,sessionId);
    if (!manager || manager.getSessionId() !== sessionId || ![resolved,bound?.directory].some(dir=>dir&&path.relative(dir,manager.getCwd())==="")) {
      return { ok: false, reason: "failed" };
    }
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
    pendingTitles.delete(sessionId);
    if (announced) broadcastDesktop("agent:session-naming", { sessionId, active: false });
  }
}

export async function renameSession(
  sessionId: string,
  title: string,
  projectPath: string,
  generation?: AbortSignal,
): Promise<void> {
  // A later manual rename (including one from another window) always wins.
  if (!generation) pendingTitles.get(sessionId)?.abort();
  generation?.throwIfAborted();
  // 换行会把列表项撑破，与 SDK appendSessionInfo 同口径先归一
  const clean = title.replace(/[\r\n]+/g, " ").trim();

  // 有活实例 → 走 SDK 的 setSessionName：它写 session_info 条目并 emit session_info_changed
  // （event-bridge 转成前端事件）。不另开 SessionManager 直写文件——那样 SDK 内存态与文件分叉，
  // 也拿不到事件（原实现的问题，见待办 #55）。
  const live = liveSessionLookup?.(sessionId);
  if (live) {
    try {
      live.setSessionName(clean);
      clearTitleFallback(sessionId);
    } catch (error) {
      // 原生会话写入失败时仍保留用户的标题；下次原生写入成功后会重新成为标题来源。
      console.warn("[session] 原生会话改名失败，回退到标题记录:", error);
      const titles = readTitles();
      titles[sessionId] = clean;
      writeTitles(titles);
    }
  } else {
    // 无活实例（在列表里给未打开的会话改名）：直写文件，不为此新开一个 SessionManager 会话
    const resolved = path.resolve(resolveHome(projectPath));
    let written = false;
    try {
      const sessions = await listPiSessions(resolved);
      const info = sessions.find((s) => s.id === sessionId);
      if (info) {
        const SM = await getSessionManagerClass();
        generation?.throwIfAborted();
        if (generation && !existsSync(info.path)) throw new Error("Session no longer exists");
        const mgr = SM.open(info.path, getPiSessionDir(resolved), resolved);
        mgr.appendSessionInfo(clean); // Pi 原生写入 session_info 条目
        clearTitleFallback(sessionId);
        written = true;
      }
    } catch (error) {
      if (generation) throw error;
    }
    if (!written) {
      if (generation) throw new Error("Session no longer exists");
      // 找不到 Pi session 文件时回退
      const titles = readTitles();
      titles[sessionId] = clean;
      writeTitles(titles);
    }
  }

  // 渲染层的唯一改名广播：列表项 + 已打开 tab 标题由它统一更新（见 session-list-actions.applyTitle）。
  // 放在这里而不是各个调用处——所有改名入口（列表右键/远程命令/自动标题）与未来新增入口
  // 都只经过本函数，漏一处就是「列表变了 tab 没变」。无活实例时没有 SDK 事件，这条广播就是唯一通知。
  broadcast("agent:session-renamed", { sessionId, title: clean });
}

export async function deleteSession(
  sessionId: string,
  projectPath: string,
): Promise<void> {
  // 缓存和子目录均使用该 ID，任何路径语法都必须在首次删除前拒绝。
  if (!isSafeSessionId(sessionId)) throw new Error("Invalid session identity");
  pendingTitles.get(sessionId)?.abort();
  const resolved = path.resolve(resolveHome(projectPath));
  const sessions = await listPiSessions(resolved);
  const info = sessions.find((s) => s.id === sessionId);
  if (info) {
    const parent = path.resolve(path.dirname(info.path));
    const childDir = path.resolve(parent, sessionId);
    if (path.dirname(childDir) !== parent) throw new Error("Invalid session directory");
    // 自定义 ID 可能与另一条 JSONL 文件同名；普通文件不是子会话容器，不能递归删除。
    const childStat = lstatSync(childDir, { throwIfNoEntry: false });
    if (existsSync(info.path)) rmSync(info.path, { force: true });
    if (childStat?.isDirectory() || childStat?.isSymbolicLink()) {
      rmSync(childDir, { recursive: true, force: true });
    }
    // 清理 pin/archive/title 记录
    const pinned = readPinned();
    delete pinned[sessionId];
    writePinned(pinned);
    const archived = readArchived();
    delete archived[sessionId];
    writeArchived(archived);
    const titles = readTitles();
    delete titles[sessionId];
    writeTitles(titles);
    // 清理缓存
    deleteCache(sessionId);
    forgetWorkspaceBinding(resolved,sessionId);
    createComposerDraftStore().save(`session:${sessionId}`, "");
    // 清理本会话的执行步骤清单（.momentum/session-todos/<id>.json）——否则会话删了、清单永远留着
    deleteSessionTodos(resolved, sessionId);
  }
}

export function togglePin(id: string): boolean {
  const pinned = readPinned();
  let nowPinned: boolean;
  if (pinned[id]) {
    delete pinned[id];
    nowPinned = false;
  } else {
    pinned[id] = Date.now();
    nowPinned = true;
  }
  writePinned(pinned);
  return nowPinned;
}

export function archiveSession(sessionId: string): void {
  const archived = readArchived();
  archived[sessionId] = Date.now();
  writeArchived(archived);
  const pinned = readPinned();
  delete pinned[sessionId];
  writePinned(pinned);
}

export function unarchiveSession(sessionId: string): void {
  const archived = readArchived();
  delete archived[sessionId];
  writeArchived(archived);
}

export async function hasCustomTitle(sessionId: string, projectPath?: string): Promise<boolean> {
  // 检查 Pi 原生 session_info 条目
  const titles = readTitles();
  if (sessionId in titles) return true;
  // 检查 Pi SessionInfo.name（来自 session_info 条目）
  if (projectPath) {
    const resolved = path.resolve(resolveHome(projectPath));
    try {
      const sessions = await listPiSessions(resolved);
      const info = sessions.find((s) => s.id === sessionId);
      if (info?.name) return true;
    } catch { /* ignore */ }
  }
  // 首轮完成时，避免首句截断标题抢在用户点选的自动命名之前写入。
  return pendingTitles.has(sessionId);
}

/** 收集项目会话目录中所有 sessionId，清理对应元数据（cache/pinned/archived/titles），返回 sid 列表。
 *  供删除项目时调用；会话目录本身由调用方移废纸篓，session-types 由 agent-service 的 removeSessionTypes 清理。 */
export function cleanupProjectSessions(projectPath: string): string[] {
  const resolved = path.resolve(resolveHome(projectPath));
  // getPiSessionDir 经 SDK 取默认目录，副作用是会把该目录 mkdir 出来——空目录（含"本次刚被建出"的
  // 情况）查询完即回收，避免删项目/清理后留下空壳。
  // 用不抛的 tryGet：本函数是同步入口，启动期 SDK 预热未完成时（约前几秒）不能因取不到目录
  // 就把「删除项目」整条流程带崩——那种情况下本次不清理，返回空列表，元数据留待下次清理。
  const sessionDir = tryGetPiSessionDir(resolved);
  if (!sessionDir) {
    console.warn("[session] 会话目录未就绪（SDK 预热中），本次跳过会话元数据清理:", projectPath);
    return [];
  }
  // 空壳（含「本次算路径时刚被 mkdir 出来」的情况）直接回收，避免删项目/清理后留下空目录
  if (isEmptyDirShell(sessionDir)) {
    try {
      rmdirSync(sessionDir);
    } catch { /* 被占用则保留空目录，无数据损失 */ }
    return [];
  }

  const sids = new Set<string>();
  const collect = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(p);
      else if (entry.name.endsWith(".jsonl")) {
        const m = entry.name.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
        if (m) sids.add(m[0]);
      }
    }
  };
  collect(sessionDir);

  const list = [...sids];
  for (const sid of list) deleteCache(sid);

  const pinned = readPinned();
  const archived = readArchived();
  const titles = readTitles();
  let changed = false;
  for (const sid of list) {
    if (sid in pinned) { delete pinned[sid]; changed = true; }
    if (sid in archived) { delete archived[sid]; changed = true; }
    if (sid in titles) { delete titles[sid]; changed = true; }
  }
  if (changed) {
    writePinned(pinned);
    writeArchived(archived);
    writeTitles(titles);
  }
  return list;
}
