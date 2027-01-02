import { androidConversation, type AndroidExecution } from "./remote-android-execution";
import { androidReplyTail } from "./remote-android-reply-tail";
import type { AgentService } from "./agent-service";
import { getPendingAskSnapshots } from "./agent-service";
import type { ProjectService } from "./project-service";
import { listOpenProjectIds } from "./window-manager";
import { isSessionArchived, getSessionInfo, getSessionMessages, listSessions } from "./session-service";
import { readCache } from "./session-cache";
import { ownedSessionRows, sessionGuard } from "./session-permission-gate";
import { ensureSessionManagerClass } from "./pi-session-dir";
import { backgroundShellRegistry } from "./background-shell/registry";
import { getRunningSummary } from "./task/registry";
import { appEventBus } from "./app-event-bus";
import type { RemoteOpenProject, RemoteProject, RemoteThinkingInfo } from "../../shared/remote-protocol";

export class RemoteAccessError extends Error {
  constructor(
    public readonly code: "PROJECT_NOT_FOUND" | "SESSION_NOT_FOUND" | "SESSION_ARCHIVED",
    message: string,
  ) {
    super(message);
    this.name = "RemoteAccessError";
  }
}

export interface RemoteSessionSnapshot {
  execution?: AndroidExecution;
  history?: { hasEarlier: boolean; pageable: true; beforeId?: string };
  session: Awaited<ReturnType<typeof getSessionInfo>>;
  messages: Awaited<ReturnType<typeof getSessionMessages>>;
  cache: ReturnType<typeof readCache>;
  status: string;
  thinking: RemoteThinkingInfo | null;
  pendingAsks: ReturnType<typeof getPendingAskSnapshots>;
  bufferedEvents: unknown[];
  /** 快照构建完成时的应用事件游标，手机据此合并请求期间的实时事件。 */
  eventSequence: number;
  background: {
    shells: Array<{ id: string; command: string; startedAt: number; status: "running" | "stopping"; output: string }>;
    agents: Array<{ delegationId: string; index: number; title: string }>;
  };
}

/**
 * 桌面 IPC 与手机网关共用的会话应用层入口。
 * 此层只接受项目 ID，绝不信任远端传入的文件系统路径。
 */
export class SessionCoordinator {
  constructor(
    private readonly projectService: ProjectService,
    private readonly agentService: AgentService,
  ) {}

  listOpenProjects(): RemoteOpenProject[] {
    const open = new Set(listOpenProjectIds());
    return this.projectService.list()
      .filter((project) => open.has(project.id) && project.exists)
      .map(({ id, name, status }) => ({ id, name, status }));
  }

  /** 手机端「浏览所有项目」：只过滤掉路径不可用的，窗口是否打开作为 open 标记返回。 */
  listProjects(): RemoteProject[] {
    const open = new Set(listOpenProjectIds());
    return this.projectService.list()
      .filter((project) => project.exists)
      .map(({ id, name, status }) => ({ id, name, status, open: open.has(id) }));
  }

  private ensureProject(projectId: string, originalPath: string) {
    if (this.requireProject(projectId).path !== originalPath) {
      throw new RemoteAccessError("PROJECT_NOT_FOUND", "项目已变更，请重新选择");
    }
  }

  private async rows(projectId: string, includePreview: boolean) {
    const projectPath = this.requireProject(projectId).path;
    await ensureSessionManagerClass();
    this.ensureProject(projectId, projectPath);
    const rows = await listSessions(projectPath, { includePreview });
    this.ensureProject(projectId, projectPath);
    try {
      return ownedSessionRows({ projectId, projectPath }, rows, id => this.agentService.findActiveChat(id));
    } catch {
      throw new RemoteAccessError("PROJECT_NOT_FOUND", "项目暂不可用");
    }
  }

  async listProjectSessions(projectId: string, summaryOnly = false) {
    if (summaryOnly) {
      const rows = await this.rows(projectId, false);
      // Mobile drawer/home need only metadata and live status. Exclude archive rows at source and
      // never send preview bodies. Old desktops can still send archivedAt; Android filters too.
      const waiting = new Set(getPendingAskSnapshots().map((ask) => ask.sessionId));
      return rows.filter((row) => !row.archivedAt).map(({ sessionId, title, updatedAt }) => ({
        sessionId, title, updatedAt, status: this.agentService.getChatStatus(sessionId),
        awaitingInput: waiting.has(sessionId),
      }));
    }
    const sessions = await this.rows(projectId, true);
    return sessions.map((session) => ({
      ...session, status: this.agentService.getChatStatus(session.sessionId),
    }));
  }

  /** 归档摘要只在主动展开时读取，绝不把消息预览或文件路径送到手机。 */
  async listArchivedTitles(projectId: string) {
    const rows = await this.rows(projectId, false);
    return rows.filter(row => !!row.archivedAt)
      .sort((left, right) => (right.archivedAt ?? 0) - (left.archivedAt ?? 0))
      .map(({ sessionId, title }) => ({ sessionId, title }));
  }

  async getSessionSnapshot(projectId: string, sessionId: string, androidView = false, historyLimit?: unknown,
    historyAnchor?: unknown, restrictArchived = androidView, page?: { beforeId: string; size: number }): Promise<RemoteSessionSnapshot> {
    const { project, session, check } = await this.requireSession(projectId, sessionId, !androidView && !restrictArchived);
    if ((androidView || restrictArchived) && session.archivedAt) throw new RemoteAccessError("SESSION_ARCHIVED", "此会话已归档，请先恢复");
    const fullMessages = androidView
      ? await getSessionMessages(sessionId, project.path, "activity")
      : await getSessionMessages(sessionId, project.path);
    check();
    if (androidView || restrictArchived) {
      const current = await getSessionInfo(sessionId, project.path, false);
      check();
      if (!current || current.sessionId !== sessionId) throw new RemoteAccessError("SESSION_NOT_FOUND", "会话不可用");
      if (current.archivedAt) throw new RemoteAccessError("SESSION_ARCHIVED", "此会话已归档，请先恢复");
    }
    const buffer = this.agentService.peekBufferedStream(sessionId);
    const status = this.agentService.getChatStatus(sessionId);
    const pendingAsks = getPendingAskSnapshots(sessionId);
    const android = androidView ? androidConversation(fullMessages, status === "running", pendingAsks.length > 0, buffer) : null;
    const visible = android?.visible ?? fullMessages;
    const before = androidView ? page : undefined;
    // 游标是第一条已显示消息的 UUID。只向前取整条可见消息，新追加的内容不会挤动旧页。
    const end = before ? visible.findIndex(entry => entry.uuid === before.beforeId) : visible.length;
    if (end < 0) {
      throw Object.assign(new Error("会话历史已变化，请重新打开后加载更早消息"), { code: "HISTORY_ANCHOR_MISSING" });
    }
    const windowed = androidView && typeof historyLimit === "number" && Number.isSafeInteger(historyLimit) && historyLimit > 0;
    let start = before ? Math.max(0, end - before.size) : windowed ? Math.max(0, end - (historyLimit as number)) : 0;
    if (!before && start && typeof historyAnchor === "string" && historyAnchor) {
      const index = visible.findIndex(entry => entry.uuid === historyAnchor);
      if (index >= 0) start = Math.min(start, index);
    }
    const messages = start || before ? visible.slice(start, end) : visible;
    return {
      session,
      ...(android?.execution ? { execution: android.execution } : {}),
      ...(androidView ? { history: { hasEarlier: start > 0, pageable: true, ...(before ? { beforeId: before.beforeId } : {}) } } : {}),
      // 手机快照与流式 message_end 使用同一套字段；桌面历史读取仍保留 Pi 原生形状。
      messages: messages.map((entry) => {
        if (entry.type !== "assistant" || !entry.message || typeof entry.message !== "object") return entry;
        const message = entry.message as Record<string, unknown>;
        const usage = message.usage;
        if (!usage || typeof usage !== "object") return entry;
        const u = usage as Record<string, unknown>;
        return {
          ...entry,
          message: {
            ...message,
            usage: {
              inputTokens: u.input ?? 0,
              outputTokens: u.output ?? 0,
              cacheReadTokens: u.cacheRead ?? 0,
              cacheWriteTokens: u.cacheWrite ?? 0,
            },
          },
        };
      }),
      cache: readCache(sessionId),
      status,
      thinking: this.agentService.getThinkingInfo(sessionId),
      pendingAsks,
      bufferedEvents: androidView ? androidReplyTail(buffer) : buffer,
      eventSequence: appEventBus.currentSequence(),
      background: androidView ? { shells: [], agents: [] } : {
        shells: backgroundShellRegistry.list()
          .filter((shell) => shell.sessionId === sessionId)
          .map(({ id, command, startedAt, status, output }) => ({ id, command, startedAt, status, output })),
        agents: getRunningSummary().tasks
          .filter((task) => task.sessionId === sessionId)
          .map(({ delegationId, index, title }) => ({ delegationId, index, title })),
      },
    };
  }

  requireProject(projectId: string) {
    // Paired clients may use the same user projects they could previously open.
    // Resolve the ID on every operation, never accept a mobile-supplied path.
    const project = this.projectService.getListed(projectId);
    if (!project) throw new RemoteAccessError("PROJECT_NOT_FOUND", "项目已移除或目录暂不可用");
    return project;
  }

  async requireSession(projectId: string, sessionId: string, includePreview = true) {
    const project = this.requireProject(projectId);
    const projectPath = project.path;
    const deny = (error: unknown): never => {
      if (error instanceof RemoteAccessError) throw error;
      throw new RemoteAccessError("SESSION_NOT_FOUND", "会话不可用");
    };
    const guard = await sessionGuard({ projectId, projectPath }, sessionId,
      () => this.agentService.findActiveChat(sessionId), () => this.ensureProject(projectId, projectPath)).catch(deny);
    const check = () => {
      try { guard(); } catch (error) { deny(error); }
    };
    const session = await getSessionInfo(sessionId, projectPath, includePreview);
    check();
    if (!session || session.sessionId !== sessionId) throw new RemoteAccessError("SESSION_NOT_FOUND", "会话不可用");
    return {
      project, session, check,
      checkActive: () => {
        check();
        if (isSessionArchived(sessionId)) throw new RemoteAccessError("SESSION_ARCHIVED", "此会话已归档，请先恢复");
      },
    };
  }
}
