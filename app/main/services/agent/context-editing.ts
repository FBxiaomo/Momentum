
import { broadcast } from "../ipc-broadcast";
import { continuation } from "../../../shared/continuation";
import { canRewindDetachedUser, isStaleSdkBusyRefusal } from "../rewind-policy";
import { settleSessionIdle } from "../abort-settlement";
import { contentWithoutImages, contextImageEntries, type ContextImageEntry } from "../../../shared/image-context";
import { rollbackImageContextBranch } from "../image-context-rollback";
import { readSessionImageStats, type SessionImageStatsCache } from "../session-image-stats";
import { getSessionManagerClass } from "../pi-sdk";
import type { AgentSession, AgentSessionEvent } from "../pi-sdk";
import { compactionCardFields } from "../../../shared/prompts";
import type { MemoryService } from "../memory/service";
import type { ActiveChat } from "./session-types";

export type ImageMutationResult =
  | { ok: true; removedBytes: number; removedImages: number }
  | { ok: false; error: string; reloadRequired?: boolean };

export interface AgentContextHost {
  findActiveChat(sessionId: string): ActiveChat | undefined;
  activateSession(sessionId: string, projectPath: string): Promise<string | null>;
  isSessionRunning(sessionId: string): boolean;
  mutatingSessions: Set<string>;
  startingSessions: ReadonlySet<string>;
  activePromptSessions: ReadonlySet<string>;
  activeChatCount(): number;
  sourceChanged: MemoryService["sourceChanged"];
  broadcastPostCompactionUsage(chat: ActiveChat, estimatedAfter?: number): void;
}

export class ContextEditingController {
  private contextImageCache: SessionImageStatsCache = new Map();

  constructor(private host: AgentContextHost, private abortSettlementTimeoutMs: number) {}

  /** 打断撤回：仅当本轮没有产出可见内容时，把会话分支退回本轮起点。 */
  async rewindIfNoOutput(chat: ActiveChat, keepAcceptedPrompt = false): Promise<boolean> {
    const session = chat.session;
    const mgr = session?.sessionManager;
    const startId = chat.leafBeforePrompt ?? null;
    if (!session || !mgr) {
      console.log(`[agent] 撤回跳过：session=${!!session} mgr=${!!mgr} startId=${startId ?? "null"}`);
      return false;
    }
    try {
      const entries = mgr.getEntries() as Array<{ id: string; parentId?: string | null; type?: string; customType?: string; message?: { role?: string; content?: unknown } }>;
      const byId = new Map(entries.map((e) => [e.id, e]));
      let cur: { id: string; parentId?: string | null } | undefined = mgr.getLeafEntry();
      const turn: typeof entries = [];
      while (cur && cur.id !== startId) {
        const e = byId.get(cur.id);
        if (!e) break;
        turn.push(e);
        cur = e.parentId ? byId.get(e.parentId) : undefined;
      }
      if (startId !== null && cur?.id !== startId) {
        console.warn(`[agent] 撤回跳过：回合起点不在当前分支（startId=${startId} leaf=${mgr.getLeafId() ?? "null"}）`);
        return false;
      }
      // A resumed run starts with a custom entry, not another user message.
      // Stopping again before its first token must keep the same reply resumable.
      if (keepAcceptedPrompt && turn.some(e => (e.type === "message" && e.message?.role === "user")
        || (e.type === "custom_message" && e.customType === continuation.customType))) return false;
      const hasOutput = turn.some((e) => {
        if (e.type !== "message" || e.message?.role !== "assistant") return false;
        const content = e.message.content;
        if (!Array.isArray(content)) return false;
        return content.some((b) => {
          const blk = b as { type?: string; text?: string; thinking?: string };
          if (blk.type === "text") return !!blk.text?.trim();
          if (blk.type === "thinking") return !!blk.thinking?.trim();
          return blk.type === "toolCall" || blk.type === "tool_use";
        });
      });
      const leafBefore = mgr.getLeafId();
      if (hasOutput) {
        console.log(`[agent] 撤回跳过：本轮有产出（leaf=${leafBefore} startId=${startId} 回溯 ${turn.length} 条）`);
        return false;
      }
      console.log(`[agent] 撤回执行前：leaf=${leafBefore} startId=${startId} 回溯 ${turn.length} 条 isStreaming=${session.isStreaming} isCompacting=${session.isCompacting}`);
      const rewind = startId === null
        ? this.rewindBranchToRoot(session)
        : await this.rewindBranchTo(session, startId);
      if (!rewind.ok) console.warn(`[agent] 打断撤回未生效：${rewind.error}（startId=${startId}）`);
      else await this.host.sourceChanged(chat.sessionId, chat.projectPath, session.sessionManager.getEntries());
      return rewind.ok;
    } catch (e) {
      console.warn(`[agent] 打断撤回失败：${(e as Error).name}: ${(e as Error).message}`);
      return false;
    }
  }

  private rewindBranchToRoot(session: AgentSession): { ok: true } | { ok: false; error: string } {
    const mgr = session.sessionManager;
    const leafBefore = mgr.getLeafId();
    try {
      mgr.resetLeaf();
      session.refreshContext();
      if (mgr.getLeafId() !== null) throw new Error("根节点落点不符");
      mgr.appendCustomEntry("em_rewind_pin", { leaf: null });
      console.log(`[agent] 撤回首轮无输出消息：leaf ${leafBefore ?? "null"} → 根节点（已钉住文件尾）`);
      return { ok: true };
    } catch (e) {
      if (leafBefore === null) mgr.resetLeaf();
      else mgr.branch(leafBefore);
      session.refreshContext();
      console.warn("[agent] 根节点撤回失败，已还原分支:", e);
      return { ok: false, error: "撤回未生效（会话未改动），请重试" };
    }
  }

  /** 撤回的原子动作：把分支退到 targetId、校验落点，再追加 em_rewind_pin 固化文件尾。 */
  private async rewindBranchTo(
    session: AgentSession,
    targetId: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const mgr = session.sessionManager;
    const leafBefore = mgr.getLeafId();
    const target = mgr.getEntry(targetId);
    const userLikeTarget = !!target
      && (target.type === "custom_message" || (target.type === "message" && target.message.role === "user"));
    const parentId = target?.parentId ?? null;
    const expectedLeaf = userLikeTarget ? parentId : targetId;
    const applyManualLanding = (): void => {
      if (expectedLeaf === null) mgr.resetLeaf();
      else mgr.branch(expectedLeaf);
      session.refreshContext();
    };
    if (userLikeTarget && targetId === leafBefore) {
      applyManualLanding();
    } else {
      try {
        await session.navigateTree(targetId, { summarize: false });
      } catch (err) {
        const msg = (err as Error)?.message ?? String(err);
        if (!isStaleSdkBusyRefusal(msg, { running: this.host.isSessionRunning(session.sessionId), compacting: session.isCompacting })) {
          throw err;
        }
        console.warn(`[agent] 撤回回退手工落点：SDK 报忙但本进程无运行中回合（session=${session.sessionId} 原因=${msg}）`);
        applyManualLanding();
      }
    }
    const leafAfter = mgr.getLeafId();
    if (leafAfter !== expectedLeaf) {
      if (leafBefore === null) mgr.resetLeaf();
      else mgr.branch(leafBefore);
      session.refreshContext();
      console.warn(`[agent] 撤回未生效：目标 ${targetId} 预期落点 ${expectedLeaf ?? "null"}，实际 ${leafAfter ?? "null"}（已还原到 ${leafBefore ?? "null"}）——不写 pin`);
      return { ok: false, error: "撤回未生效（会话未改动），请重试" };
    }
    const pinId = mgr.appendCustomEntry("em_rewind_pin", { leaf: targetId });
    console.log(`[agent] 撤回：leaf ${leafBefore ?? "null"} → ${leafAfter ?? "null"}（钉住 ${pinId}，目标 ${targetId}）`);
    return { ok: true };
  }

  /** 按节点撤回（编辑消息 / 重新生成用）。 */
  async rewindToNode(
    sessionId: string,
    targetEntryId: string,
    opts?: { target?: "entry" | "prompt"; projectPath?: string },
  ): Promise<{ ok: true; promptEntryId?: string } | { ok: false; error: string }> {
    if (this.host.mutatingSessions.has(sessionId) || this.host.startingSessions.has(sessionId)) {
      return { ok: false, error: "会话正在处理另一项操作，请稍后重试" };
    }
    this.host.mutatingSessions.add(sessionId);
    try {
      const toPrompt = opts?.target === "prompt";
      let chat = this.host.findActiveChat(sessionId);
      if (!chat?.session && opts?.projectPath) {
        try {
          await this.host.activateSession(sessionId, opts.projectPath);
          chat = this.host.findActiveChat(sessionId);
        } catch (e) {
          console.warn(`[agent] 按节点撤回加载会话失败：session=${sessionId}`, e);
          return { ok: false, error: "会话加载失败，无法撤回，请重试" };
        }
      }
      const session = chat?.session;
      if (!chat || !session) {
        console.log(`[agent] 按节点撤回跳过：会话未加载（sessionId=${sessionId} chat=${!!chat} session=${!!session}）`);
        return { ok: false, error: "会话未加载，无法撤回（重新打开该会话后重试）" };
      }
      const mgr = session.sessionManager;
      if (!targetEntryId) {
        console.log(`[agent] 按节点撤回拒绝：目标 id 为空（sessionId=${sessionId}）`);
        return { ok: false, error: "撤回目标缺失，无法撤回" };
      }
      const targetEntry = mgr.getEntry(targetEntryId);
      if (!targetEntry) {
        console.log(`[agent] 按节点撤回拒绝：目标条目不存在（sessionId=${sessionId} target=${targetEntryId}）`);
        return { ok: false, error: "目标消息不在当前会话里，无法撤回" };
      }
      let rewindId = targetEntryId;
      if (toPrompt) {
        let cur: ReturnType<typeof mgr.getEntry> = targetEntry;
        while (cur && !(cur.type === "message" && cur.message.role === "user")) {
          cur = cur.parentId ? mgr.getEntry(cur.parentId) : undefined;
        }
        if (!cur) {
          console.log(`[agent] 按节点撤回拒绝：找不到所属提问（sessionId=${sessionId} target=${targetEntryId}）`);
          return { ok: false, error: "找不到这条回答对应的提问，无法重新生成" };
        }
        rewindId = cur.id;
      }
      const rewindEntry = mgr.getEntry(rewindId)!;
      const branchIds = new Set(mgr.getBranch().map((e) => e.id));
      if (toPrompt && !branchIds.has(targetEntryId)) {
        console.log(`[agent] 重新生成拒绝：回答已不在当前分支（sessionId=${sessionId} target=${targetEntryId}）`);
        return { ok: false, error: "这条回答已不在当前对话分支上，请重新加载会话" };
      }
      const userParentId = rewindEntry.type === "message" && rewindEntry.message.role === "user" ? rewindEntry.parentId : undefined;
      const leafId = mgr.getLeafId();
      const leafEntry = leafId ? mgr.getEntry(leafId) : undefined;
      const leafPin = leafEntry?.type === "custom" && leafEntry.customType === "em_rewind_pin"
        ? { parentId: leafEntry.parentId }
        : undefined;
      const safeDetachedUser = userParentId !== undefined && canRewindDetachedUser(userParentId, leafId, leafPin);
      if (!branchIds.has(rewindId) && !safeDetachedUser) {
        console.log(`[agent] 按节点撤回拒绝：目标不在当前分支（sessionId=${sessionId} target=${rewindId} parent=${userParentId ?? "null"} leaf=${mgr.getLeafId() ?? "null"}）`);
        return { ok: false, error: "目标消息不在当前对话分支上，无法撤回" };
      }
      if (this.host.isSessionRunning(chat.sessionId)) {
        console.log(`[agent] 按节点撤回拒绝：回合进行中（sessionId=${chat.sessionId} target=${rewindId}）`);
        return { ok: false, error: "当前回答还在进行中，停止后才能撤回" };
      }
      if (session.isCompacting) {
        console.log(`[agent] 按节点撤回拒绝：会话压缩中（sessionId=${chat.sessionId} target=${rewindId}）`);
        return { ok: false, error: "会话正在压缩中，请稍后重试" };
      }
      try {
        const rewind = await this.rewindBranchTo(session, rewindId);
        if (!rewind.ok) return rewind;
        await this.host.sourceChanged(chat.sessionId, chat.projectPath, mgr.getEntries());
        return toPrompt ? { ok: true, promptEntryId: rewindId } : { ok: true };
      } catch (e) {
        const err = e as Error;
        console.warn(`[agent] 按节点撤回失败：session=${chat.sessionId} target=${rewindId} ${err.name}: ${err.message}`);
        const msg = err.message ?? "";
        if (msg.includes("current response to finish")) return { ok: false, error: "当前回答还在进行中，停止后才能撤回" };
        if (msg.includes("compaction")) return { ok: false, error: "会话正在压缩中，请稍后重试" };
        if (msg.includes("not found")) return { ok: false, error: "目标消息不在当前会话里，无法撤回" };
        return { ok: false, error: "撤回失败，请重试（详情见主进程日志）" };
      }
    } finally {
      this.host.mutatingSessions.delete(sessionId);
    }
  }

  /** 单条消息移出 / 恢复模型上下文（不截断分支）。 */
  async setEntryInContext(
    sessionId: string,
    targetEntryId: string,
    inContext: boolean,
    projectPath?: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.host.mutatingSessions.has(sessionId) || this.host.startingSessions.has(sessionId)) {
      return { ok: false, error: "会话正在处理另一项操作，请稍后重试" };
    }
    this.host.mutatingSessions.add(sessionId);
    try {
      const verb = inContext ? "恢复进上下文" : "移出上下文";
      let chat = this.host.findActiveChat(sessionId);
      if (!chat?.session && projectPath) {
        try {
          await this.host.activateSession(sessionId, projectPath);
          chat = this.host.findActiveChat(sessionId);
        } catch (e) {
          console.warn(`[agent] ${verb}加载会话失败：session=${sessionId}`, e);
          return { ok: false, error: `会话加载失败，无法${verb}，请重试` };
        }
      }
      const session = chat?.session;
      if (!chat || !session) {
        console.log(`[agent] ${verb}跳过：会话未加载（sessionId=${sessionId} chat=${!!chat} session=${!!session}）`);
        return { ok: false, error: `会话未加载，无法${verb}（重新打开该会话后重试）` };
      }
      const mgr = session.sessionManager;
      if (!targetEntryId) {
        console.log(`[agent] ${verb}拒绝：目标 id 为空（sessionId=${sessionId}）`);
        return { ok: false, error: `目标缺失，无法${verb}` };
      }
      const target = mgr.getEntry(targetEntryId);
      if (!target) {
        console.log(`[agent] ${verb}拒绝：目标条目不存在（sessionId=${sessionId} target=${targetEntryId}）`);
        return { ok: false, error: `目标不在当前会话记录里，无法${verb}` };
      }
      const branchIds = new Set(mgr.getBranch().map((e) => e.id));
      if (!branchIds.has(targetEntryId)) {
        console.log(`[agent] ${verb}拒绝：目标不在当前分支（sessionId=${sessionId} target=${targetEntryId} leaf=${mgr.getLeafId() ?? "null"}）`);
        return { ok: false, error: `这条消息不在当前对话分支上，无法${verb}` };
      }
      if (this.host.isSessionRunning(chat.sessionId)) {
        console.log(`[agent] ${verb}拒绝：回合进行中（sessionId=${sessionId} target=${targetEntryId}）`);
        return { ok: false, error: `当前回答还在进行中，停止后才能${verb}` };
      }
      if (session.isCompacting) {
        console.log(`[agent] ${verb}拒绝：会话压缩中（sessionId=${sessionId} target=${targetEntryId}）`);
        return { ok: false, error: "会话正在压缩中，请稍后重试" };
      }
      const rawOriginal = target.type === "custom_message"
        ? target.content
        : target.type === "message"
          ? (target.message as { content?: unknown }).content
          : undefined;
      try {
        const replacement = inContext
          ? { content: typeof rawOriginal === "string" || Array.isArray(rawOriginal) ? rawOriginal : [] }
          : null;
        const editId = mgr.appendContextEdit(targetEntryId, replacement);
        session.refreshContext();
        await this.host.sourceChanged(chat.sessionId, chat.projectPath, mgr.getEntries());
        console.log(`[agent] ${verb}：目标 ${targetEntryId} → 编辑条目 ${editId}（leaf=${mgr.getLeafId() ?? "null"}，模型上下文 ${session.messages.length} 条）`);
        return { ok: true };
      } catch (e) {
        const err = e as Error;
        console.warn(`[agent] ${verb}失败：session=${chat.sessionId} target=${targetEntryId} ${err.name}: ${err.message}`);
        const msg = err.message ?? "";
        if (msg.includes("not found")) return { ok: false, error: `目标不在当前会话记录里，无法${verb}` };
        if (msg.includes("not on the active branch")) return { ok: false, error: `这条消息不在当前对话分支上，无法${verb}` };
        if (msg.includes("editable model content")) return { ok: false, error: `这类条目不支持${verb}` };
        return { ok: false, error: `${verb}失败，请重试（详情见主进程日志）` };
      }
    } finally {
      this.host.mutatingSessions.delete(sessionId);
    }
  }

  async getImageRetryCandidates(
    sessionId: string,
    failedEntryId: string,
    projectPath?: string,
  ): Promise<{ ok: true; candidates: ContextImageEntry[] } | { ok: false; error: string }> {
    let chat = this.host.findActiveChat(sessionId);
    if (!chat?.session && projectPath) {
      try {
        await this.host.activateSession(sessionId, projectPath);
        chat = this.host.findActiveChat(sessionId);
      } catch {
        return { ok: false, error: "会话加载失败，请重新打开后重试" };
      }
    }
    const session = chat?.session;
    if (!session) return { ok: false, error: "会话未加载，请重新打开后重试" };
    const branch = session.sessionManager.getBranch();
    const failedIndex = branch.findIndex((entry) => entry.id === failedEntryId && entry.type === "message" && entry.message.role === "user");
    if (failedIndex < 0) return { ok: false, error: "失败的提问已不在当前对话分支上" };
    const SM = await getSessionManagerClass();
    const preview = SM.inMemory(session.sessionManager.getCwd(), undefined, [session.sessionManager.getHeader()!, ...branch.slice(0, failedIndex)]);
    const candidates = contextImageEntries(preview.buildSessionProjection().entries);
    return { ok: true, candidates };
  }

  async getContextImageStats(sessionId: string, projectPath?: string): Promise<{ ok: true; candidates: ContextImageEntry[]; encodedBytes: number; maxRequestBytes?: number } | { ok: false; error: string }> {
    const active = this.host.findActiveChat(sessionId);
    if (active?.session) {
      try {
        const candidates = contextImageEntries(active.session.sessionManager.buildSessionProjection().entries);
        return {
          ok: true,
          candidates,
          encodedBytes: candidates.reduce((total, entry) => total + entry.encodedBytes, 0),
          maxRequestBytes: active.session.model?.inputLimits?.maxRequestBytes,
        };
      } catch { /* 落到磁盘读 */ }
    }
    if (!projectPath) return { ok: false, error: "会话未加载" };
    try {
      const stats = await readSessionImageStats(projectPath, sessionId, this.contextImageCache);
      return stats ? { ok: true, ...stats } : { ok: false, error: "会话未加载" };
    } catch {
      return { ok: false, error: "会话加载失败" };
    }
  }

  async removeContextImages(sessionId: string, selectedEntryIds: string[], projectPath?: string): Promise<ImageMutationResult> {
    if (this.host.mutatingSessions.has(sessionId) || this.host.startingSessions.has(sessionId)) return { ok: false, error: "会话正在处理另一项操作，请稍后重试" };
    this.host.mutatingSessions.add(sessionId);
    let rollback: { session: AgentSession; leaf: string | null } | null = null;
    try {
      let chat = this.host.findActiveChat(sessionId);
      if (!chat?.session && projectPath) {
        try {
          await this.host.activateSession(sessionId, projectPath);
          chat = this.host.findActiveChat(sessionId);
        } catch {
          return { ok: false, error: "会话加载失败" };
        }
      }
      const session = chat?.session;
      if (!session) return { ok: false, error: "会话未加载" };
      if (this.host.isSessionRunning(sessionId) || session.isCompacting) return { ok: false, error: "当前回答或压缩尚未结束，请稍后再整理" };
      const selected = new Set(selectedEntryIds);
      if (selected.size === 0 || selected.size !== selectedEntryIds.length) return { ok: false, error: "请至少选择一条历史图片消息" };
      const projection = session.sessionManager.buildSessionProjection();
      const candidates = contextImageEntries(projection.entries);
      const chosen = candidates.filter((entry) => selected.has(entry.entryId));
      if (chosen.length !== selected.size) return { ok: false, error: "图片记录已变化，请重新打开整理窗口" };
      rollback = { session, leaf: session.sessionManager.getLeafId() };
      for (const candidate of chosen) {
        const entry = projection.entries.find((item) => item.sourceEntry.id === candidate.entryId)!;
        const content = contentWithoutImages((entry.messages[0] as { content?: unknown }).content);
        session.sessionManager.appendContextEdit(candidate.entryId, { content: content as Array<{ type: "text"; text: string }> });
      }
      session.refreshContext();
      await this.host.sourceChanged(sessionId, chat!.projectPath, session.sessionManager.getEntries());
      rollback = null;
      return { ok: true, removedBytes: chosen.reduce((total, entry) => total + entry.encodedBytes, 0), removedImages: chosen.reduce((total, entry) => total + entry.imageCount, 0) };
    } catch (error) {
      console.error("[agent] 预先整理历史图片失败:", error);
      if (rollback) {
        const restored = rollbackImageContextBranch(rollback.session, rollback.leaf);
        return restored
          ? { ok: false, error: "整理未完成，原会话已恢复，请重试" }
          : { ok: false, error: "整理未完成，请重新加载会话以核对当前内容", reloadRequired: true };
      }
      return { ok: false, error: "整理历史图片失败，请重试" };
    } finally {
      this.host.mutatingSessions.delete(sessionId);
    }
  }

  async prepareImageRetry(
    sessionId: string,
    failedEntryId: string,
    selectedEntryIds: string[],
    omitCurrentImages: boolean,
    projectPath?: string,
  ): Promise<ImageMutationResult> {
    if (this.host.mutatingSessions.has(sessionId) || this.host.startingSessions.has(sessionId)) {
      return { ok: false, error: "会话正在处理另一项操作，请稍后重试" };
    }
    this.host.mutatingSessions.add(sessionId);
    let rollback: { session: AgentSession; leaf: string | null } | null = null;
    try {
      let chat = this.host.findActiveChat(sessionId);
      if (!chat?.session && projectPath) {
        try {
          await this.host.activateSession(sessionId, projectPath);
          chat = this.host.findActiveChat(sessionId);
        } catch {
          return { ok: false, error: "会话加载失败，请重新打开后重试" };
        }
      }
      const session = chat?.session;
      if (!session) return { ok: false, error: "会话未加载" };
      if (this.host.isSessionRunning(sessionId) || session.isCompacting) {
        return { ok: false, error: "当前回答或压缩尚未结束，请稍后重试" };
      }
      const mgr = session.sessionManager;
      const branch = mgr.getBranch();
      const failedIndex = branch.findIndex((entry) => entry.id === failedEntryId && entry.type === "message" && entry.message.role === "user");
      if (failedIndex < 0) return { ok: false, error: "失败的提问已不在当前对话分支上" };
      const laterUser = branch.slice(failedIndex + 1).some((entry) => entry.type === "message" && entry.message.role === "user");
      if (laterUser) return { ok: false, error: "此后已有新提问，请重新打开会话后整理图片" };
      const selected = new Set(selectedEntryIds);
      if ((!omitCurrentImages && selected.size === 0) || selected.size !== selectedEntryIds.length) {
        return { ok: false, error: "请选择历史图片，或改为按文件路径重试" };
      }
      const SM = await getSessionManagerClass();
      const preview = SM.inMemory(mgr.getCwd(), undefined, [mgr.getHeader()!, ...branch.slice(0, failedIndex)]);
      const projection = preview.buildSessionProjection();
      const candidates = contextImageEntries(projection.entries);
      const chosen = candidates.filter((entry) => selected.has(entry.entryId));
      if (chosen.length !== selected.size) return { ok: false, error: "图片记录已变化，请重新打开整理窗口" };
      const replacements = chosen.map((candidate) => {
        const projected = projection.entries.find((entry) => entry.sourceEntry.id === candidate.entryId)!;
        return { candidate, content: contentWithoutImages((projected.messages[0] as { content?: unknown }).content) };
      });
      rollback = { session, leaf: mgr.getLeafId() };
      const rewind = await this.rewindBranchTo(session, failedEntryId);
      if (!rewind.ok) {
        rollback = null;
        return rewind;
      }
      for (const { candidate, content } of replacements) {
        mgr.appendContextEdit(candidate.entryId, { content: content as Array<{ type: "text"; text: string }> });
      }
      session.refreshContext();
      await this.host.sourceChanged(sessionId, chat!.projectPath, session.sessionManager.getEntries());
      rollback = null;
      return {
        ok: true,
        removedBytes: chosen.reduce((total, entry) => total + entry.encodedBytes, 0),
        removedImages: chosen.reduce((total, entry) => total + entry.imageCount, 0),
      };
    } catch (error) {
      console.error("[agent] 整理历史图片失败:", error);
      if (rollback) {
        const restored = rollbackImageContextBranch(rollback.session, rollback.leaf);
        return restored
          ? { ok: false, error: "整理未完成，原会话已恢复，请重试" }
          : { ok: false, error: "整理未完成，请重新加载会话以核对当前内容", reloadRequired: true };
      }
      return { ok: false, error: "整理历史图片失败，请重试" };
    } finally {
      this.host.mutatingSessions.delete(sessionId);
    }
  }

  /** 手动压缩上下文。 */
  async compact(sessionId: string, instructions?: string): Promise<void> {
    const chat = this.host.findActiveChat(sessionId);
    console.log(`[compact] sessionId=${sessionId} chat=${!!chat} session=${!!chat?.session}`);
    if (!chat?.session) {
      console.error(`[compact] 未找到活跃会话: ${sessionId}（activeChats=${this.host.activeChatCount()}）`);
      return;
    }
    if (this.host.startingSessions.has(sessionId) || this.host.startingSessions.has(chat.sessionId) || this.host.mutatingSessions.has(chat.sessionId) || chat.session.isCompacting) {
      throw new Error("会话正在处理另一项操作，请稍后重试");
    }
    this.host.mutatingSessions.add(chat.sessionId);
    broadcast("agent:context-summarizing", { chatId: chat.chatId, sessionId, type: "compact" });
    const unsub = chat.session.subscribe((event: AgentSessionEvent) => {
      try {
        if (event.type === "compaction_start") {
          broadcast("agent:stream", { type: "compacting", sessionId, chatId: chat.chatId });
        } else if (event.type === "compaction_end") {
          if (!event.aborted && !event.errorMessage && event.result) {
            const summary = event.result.summary;
            broadcast("agent:stream", {
              type: "compacted", sessionId, chatId: chat.chatId,
              summary,
              ...compactionCardFields(summary),
            });
            this.host.broadcastPostCompactionUsage(chat, event.result.estimatedTokensAfter);
          } else if (!event.aborted && event.errorMessage) {
            console.error(`[agent] compact failed: ${event.errorMessage}`);
            broadcast("agent:stream", {
              type: "error", sessionId, chatId: chat.chatId,
              message: event.errorMessage || "上下文压缩失败，请稍后重试",
              canRetry: true, operation: "compaction",
            });
          }
          broadcast("agent:stream", { type: "compaction_finished", sessionId, chatId: chat.chatId });
        }
      } catch (e) {
        console.error("[agent] compact bridge error:", e);
      }
    });
    let compactTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (chat.session.isStreaming && !this.host.activePromptSessions.has(sessionId)) {
        console.warn(`[compact] session ${sessionId} isStreaming 残留，强制复位后再压缩`);
        if (!await settleSessionIdle(chat.session, this.abortSettlementTimeoutMs)) {
          throw new Error("会话停止等待 timed out (8s)");
        }
      }
      console.log(`[compact] 调用 SDK compact（chatId=${chat.chatId}）…`);
      await Promise.race([
        chat.session.compact([
          "保留用户原始目标、最新确认的约束和决定、当前阶段、复核证据、尚待处理的事项与相关文件路径。区分用户确认与推测。",
          instructions,
        ].filter(Boolean).join("\n\n")),
        new Promise((_, reject) => { compactTimer = setTimeout(() => {
          chat.session!.abortCompaction();
          reject(new Error("Compaction timed out (120s)"));
        }, 120_000); }),
      ]);
      console.log(`[compact] SDK compact 返回（chatId=${chat.chatId}）`);
    } catch (e) {
      const errMsg = (e as Error).message;
      if (errMsg.includes("timed out")) {
        console.error(`[agent] compact 超时: chatId=${chat.chatId}`);
        broadcast("agent:stream", {
          type: "error", sessionId, chatId: chat.chatId,
          message: errMsg.includes("8s") ? "会话尚未停止，请稍后重试或关闭会话后重新打开" : "上下文压缩超时（120s），请稍后重试", canRetry: true, operation: "compaction",
        });
      } else {
        console.error(`[agent] compact failed: chatId=${chat.chatId}`, errMsg);
      }
    } finally {
      if (compactTimer) clearTimeout(compactTimer);
      unsub();
      this.host.mutatingSessions.delete(chat.sessionId);
      broadcast("agent:context-summarizing", { chatId: chat.chatId, sessionId, type: "done" });
    }
  }
}
