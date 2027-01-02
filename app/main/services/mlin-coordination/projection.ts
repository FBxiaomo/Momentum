/**
 * Mlin P2 无副作用只读投影模块。
 *
 * 严格约束：
 * - 不调用 `session-service.ts`（规避 `completeLegacyFallbackTitles` 写回副作用）。
 * - 不调用 `getPiSessionDir()`（规避 `mkdirSync` 写副作用）。
 * - 使用稳定不可逆哈希 `projectRef`（`prj_<12位>`）与 `sessionRef`（`ses_<12位>`），绝不对外暴露裸路径。
 * - 拒绝同名未消歧项目（仅在已授权范围内返回候选），零未授权项目存在性泄露。
 * - `mlin_progress` 严格分离活动状态、可靠终态、会话清单计数、结构化测试回执与模型自述，禁止猜测百分比。
 * - `mlin_excerpt` 仅返回授权范围内清洗后的纯文本摘录，剥离凭据/敏感路径/原始堆栈/工具与思考块。
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { emHome } from "../../utils/paths";
import { getSessionManagerClassLite } from "../pi-sdk";
import { isSafeSessionId } from "../../../shared/session-id";
import { isHiddenMessage } from "../../../shared/continuation";
import type {
  MlinExcerptEntry,
  MlinExcerptResult,
  MlinGrantableProject,
  MlinProgressResult,
  MlinProjectSummary,
  MlinProjectsResult,
  MlinReadGrant,
  MlinSessionActivityState,
  MlinSessionSummaryItem,
  MlinSessionsSummaryResult,
  MlinTerminalOutcome,
  MlinTestEvidence,
} from "../../../shared/mlin-coordination";

const MAX_PROJECTS_PAGE = 50;
const MAX_SESSIONS_PAGE = 20;
const MAX_EXCERPT_MESSAGES = 8;
const MAX_EXCERPT_CHARS = 4000;
const HEADER_PROBE_BYTES = 4096;

/** 注册项目最小只读形状（避免直接耦合 Store / ProjectService 写接口）。 */
export interface ProjectionProjectRecord {
  id: string;
  name: string;
  path: string;
  status?: string;
}

/** 运行态探针返回形状（对齐 `agentService.getBusyState`）。 */
export interface ProjectionRuntimeState {
  busy: boolean;
  running: boolean;
  compacting?: boolean;
  waiting?: boolean;
  pendingAsks?: unknown[];
}

/** 可信结构化测试回执（默认无回执，绝不把助手文本当测试通过）。 */
export interface ProjectionTestReceipt {
  status: "passed" | "failed" | "cancelled";
  observedAt: number;
}

export interface MlinCoordinationProjectionOptions {
  getProjects: () => ProjectionProjectRecord[];
  /** 可选自定义会话目录解析（供测试隔离，缺省只读查询 Pi SDK 内存方法，不创建目录）。 */
  resolveSessionDir?: (projectPath: string) => Promise<string | undefined>;
  /** 可选实时运行态探针。 */
  getSessionRuntimeState?: (sessionId: string) => ProjectionRuntimeState | undefined;
  /** 可选结构化测试回执读取器（未接通时默认返回 unverified）。 */
  getTestReceipt?: (projectId: string, sessionId: string) => ProjectionTestReceipt | undefined;
  /** 可选时钟注入。 */
  now?: () => number;
}

interface ParsedTranscriptSummary {
  sessionId: string;
  filePath: string;
  createdAt: number;
  updatedAt: number;
  headerTitle?: string;
  terminalOutcome: MlinTerminalOutcome;
  lastAssistantText?: string;
}

/** 生成不泄露真实路径与内部 UUID 的稳定项目引用。 */
export function makeProjectRef(projectId: string): string {
  const digest = createHash("sha256").update(`project\0${projectId}`).digest("hex").slice(0, 12);
  return `prj_${digest}`;
}

/** 生成绑定项目作用域的稳定会话引用。 */
export function makeSessionRef(projectId: string, sessionId: string): string {
  const digest = createHash("sha256").update(`session\0${projectId}\0${sessionId}`).digest("hex").slice(0, 12);
  return `ses_${digest}`;
}

function readJsonReadonly<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

function sanitizeDisplayText(raw: string, maxLen = 120): string {
  return raw.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, maxLen);
}

/** 剥离凭据、绝对路径、日志路径与原始堆栈，保留自然可读文本。 */
function sanitizeExcerptText(raw: string): string {
  // 先整段清除跨行私钥块，避免后续按行拆分漏掉正文内容。
  const withoutKeys = raw.replace(
    /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,32}PRIVATE KEY-----|$)/gi,
    "[已脱敏私钥]",
  );
  const redactedLines: string[] = [];
  for (const line of withoutKeys.split(/\r?\n/)) {
    // 丢弃堆栈帧与显式日志输出行
    if (/^\s*at\s+(?:async\s+)?(?:[^\s()]+(?:\s+\([^)]*:\d+(?::\d+)?\))|(?:file:\/\/\/|[A-Za-z]:[\\/]|\/).+:\d+(?::\d+)?)\s*$/.test(line)) continue;
    if (/^\s*(?:完整输出|日志路径|日志文件|Full output|Log path|Log file)\s*[:：]\s*\S.*$/i.test(line)) continue;
    let cleaned = line;
    cleaned = cleaned.replace(/\b(?:sk|pk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_-]{8,}\b/g, "[已脱敏令牌]");
    cleaned = cleaned.replace(/\b(api[_-]?key|password|access[_-]?token|secret)\s*[:=]\s*[^\s,;]+/gi, "$1=[已脱敏]");
    cleaned = cleaned.replace(/(?:[A-Za-z]:[\\/]|\/(?:home|Users|tmp|var|etc|opt|usr)\/)[^\s"'`]+/g, "[已脱敏路径]");
    redactedLines.push(cleaned);
  }
  return redactedLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 检测助手自然文本是否声称测试“已通过”（仅用于区分自述，绝不作为可信通过证据）。 */
function assistantMentionsPassed(text: string | undefined): boolean {
  if (!text) return false;
  return /(测试|单测|门禁|用例|全部)\s*(?:已|都|全部)?(?:通过|全绿)|(?:all\s+tests?|unit\s+tests?|tests?)\s+(?:have\s+)?passed/i.test(text);
}

/** 只读读取会话步骤清单（不混用用户待办、不计算百分比）。 */
function readVerifiedSessionTodos(projectPath: string, sessionId: string): { completed: number; total: number; verified: boolean } | null {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return null;
  const todoFile = path.join(projectPath, ".momentum", "session-todos", `${sessionId}.json`);
  try {
    if (!fs.existsSync(todoFile)) return null;
    const stat = fs.lstatSync(todoFile);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const data = JSON.parse(fs.readFileSync(todoFile, "utf-8")) as { todos?: unknown };
    if (!Array.isArray(data.todos) || data.todos.length === 0) return null;
    const valid = data.todos.filter((item): item is { status: string } => (
      !!item && typeof item === "object" && ["pending", "in_progress", "completed"].includes(String((item as { status?: unknown }).status))
    ));
    if (valid.length === 0) return null;
    const completed = valid.filter(item => item.status === "completed").length;
    return { completed, total: valid.length, verified: true };
  } catch {
    return null;
  }
}

function normalizePathEqual(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function readBoundTranscript(file: string, cwd: string, id: string, previous?: fs.Stats): string {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024 ||
      (previous && (previous.ino !== stat.ino || previous.dev !== stat.dev))) throw Error("Session unavailable");
  const fd = fs.openSync(file, "r");
  try {
    const opened = fs.fstatSync(fd);
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size) throw Error("Session changed");
    const raw = fs.readFileSync(fd, "utf-8");
    const head = JSON.parse(raw.split("\n", 1)[0]!) as { type?: string; id?: string; cwd?: string };
    if (head.type !== "session" || head.id !== id || !head.cwd || !path.isAbsolute(head.cwd) || !normalizePathEqual(head.cwd, cwd)) throw Error("Session changed");
    return raw;
  } finally { fs.closeSync(fd); }
}

function extractPlainText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const rec = block as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
      parts.push(rec.text);
    }
  }
  return parts.join("\n").trim();
}

export class MlinCoordinationProjection {
  private readonly getProjects: () => ProjectionProjectRecord[];
  private readonly resolveSessionDir?: (projectPath: string) => Promise<string | undefined>;
  private readonly getSessionRuntimeState?: (sessionId: string) => ProjectionRuntimeState | undefined;
  private readonly getTestReceipt?: (projectId: string, sessionId: string) => ProjectionTestReceipt | undefined;
  private readonly now: () => number;

  constructor(options: MlinCoordinationProjectionOptions) {
    this.getProjects = options.getProjects;
    this.resolveSessionDir = options.resolveSessionDir;
    this.getSessionRuntimeState = options.getSessionRuntimeState;
    this.getTestReceipt = options.getTestReceipt;
    this.now = options.now ?? Date.now;
  }

  /** 供独立窗管理界面列出可选授权项目（脱敏：只返回 projectRef 与 displayName）。 */
  listGrantableProjects(): MlinGrantableProject[] {
    return this.getProjects()
      .filter(project => !!project.id && !!project.name)
      .map(project => ({
        projectRef: makeProjectRef(project.id),
        displayName: sanitizeDisplayText(project.name, 160) || "project",
      }));
  }

  /** 按只读授权范围查询项目列表，支持按别名/名称精确匹配与同名消歧。 */
  listProjects(params: {
    authorizedProjectRefs: ReadonlySet<string> | "*";
    query?: string;
    generation: number;
  }): MlinProjectsResult {
    const observedAt = this.now();
    const allProjects = this.getProjects().filter(project => !!project.id && !!project.name && !!project.path);
    const visible = allProjects.filter(project => (
      params.authorizedProjectRefs === "*" || params.authorizedProjectRefs.has(makeProjectRef(project.id))
    ));

    const trimmedQuery = params.query?.trim().toLowerCase();
    const matched = trimmedQuery
      ? visible.filter(project => project.name.toLowerCase().includes(trimmedQuery) || makeProjectRef(project.id).toLowerCase() === trimmedQuery)
      : visible;

    const toSummary = (project: ProjectionProjectRecord): MlinProjectSummary => ({
      projectRef: makeProjectRef(project.id),
      displayName: sanitizeDisplayText(project.name, 160),
      alias: sanitizeDisplayText(project.name, 60),
      status: project.status ?? "active",
    });

    // 同名或模糊多命中时绝不猜选第一个，直接返回仅包含已授权候选的结构化歧义提示。
    if (trimmedQuery && matched.length > 1) {
      return {
        status: "ambiguous",
        items: [],
        candidates: matched.slice(0, MAX_PROJECTS_PAGE).map(project => ({
          projectRef: makeProjectRef(project.id),
          displayName: sanitizeDisplayText(project.name, 160),
        })),
        truncated: matched.length > MAX_PROJECTS_PAGE,
        observedAt,
        generation: params.generation,
      };
    }

    const slice = matched.slice(0, MAX_PROJECTS_PAGE);
    return {
      status: "ok",
      items: slice.map(toSummary),
      truncated: matched.length > MAX_PROJECTS_PAGE,
      observedAt,
      generation: params.generation,
    };
  }

  private resolveProjectByRef(projectRef: string): ProjectionProjectRecord | undefined {
    const matches = this.getProjects().filter(project => project.id && project.path && makeProjectRef(project.id) === projectRef);
    return matches.length === 1 ? matches[0] : undefined;
  }

  /** 只读定位项目会话目录（严禁创建目录）。 */
  private async getReadonlySessionDir(projectPath: string): Promise<string | undefined> {
    if (this.resolveSessionDir) {
      return this.resolveSessionDir(projectPath);
    }
    try {
      const SM = await getSessionManagerClassLite();
      // Pi 1.8 中 SM.create(cwd) 延迟创建目录，不会触发磁盘写入。
      const dir = SM.create(projectPath).getSessionDir();
      return fs.existsSync(dir) ? dir : undefined;
    } catch {
      return undefined;
    }
  }

  /** 仅读取单个 `.jsonl` 的元数据、头部及尾部终态（不写回、不触发标题补全、跳过符号链接）。 */
  private inspectTranscriptReadonly(filePath: string, expectedCwd: string, inspect?: (id: string) => boolean): ParsedTranscriptSummary | "skip" | "corrupt" {
    try {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink()) return "skip";

      const fd = fs.openSync(filePath, "r");
      let headBuf: Buffer;
      try {
        headBuf = Buffer.allocUnsafe(Math.min(HEADER_PROBE_BYTES, stat.size));
        if (headBuf.length === 0) return "skip";
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) return "corrupt";
        if (fs.readSync(fd, headBuf, 0, headBuf.length, 0) !== headBuf.length) return "corrupt";
      } finally {
        fs.closeSync(fd);
      }
      const lineEnd = headBuf.indexOf(10);
      const firstLine = headBuf.toString("utf8", 0, lineEnd < 0 ? headBuf.length : lineEnd).trim();
      if (!firstLine) return "skip";
      const header = JSON.parse(firstLine) as Record<string, unknown>;
      if (header.type !== "session" || typeof header.id !== "string" || !isSafeSessionId(header.id)) return "corrupt";
      if (typeof header.cwd !== "string" || !path.isAbsolute(header.cwd)) return "corrupt";
      if (!normalizePathEqual(header.cwd, expectedCwd)) {
        return "skip";
      }
      const createdAt = typeof header.timestamp === "string" && Number.isFinite(Date.parse(header.timestamp))
        ? Date.parse(header.timestamp)
        : stat.birthtimeMs || stat.mtimeMs;

      // 默认目录只读头部。按需解析指定会话，重开时再次核对文件身份。
      if (!inspect?.(header.id)) return { sessionId: header.id, filePath, createdAt, updatedAt: stat.mtimeMs, terminalOutcome: "unknown" };
      const content = readBoundTranscript(filePath, expectedCwd, header.id, stat);
      const lines = content.split(/\r?\n/);
      let headerTitle: string | undefined;
      let terminalOutcome: MlinTerminalOutcome = "unknown";
      let lastAssistantText: string | undefined;
      let latestMsgTs = stat.mtimeMs;

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        let row: Record<string, unknown>;
        try {
          row = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return "corrupt";
        }
        if (row.type === "session_info" && typeof row.name === "string" && row.name.trim()) {
          headerTitle = sanitizeDisplayText(row.name, 120);
        } else if (row.type === "message" && row.message && typeof row.message === "object") {
          const msg = row.message as Record<string, unknown>;
          if (typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp)) {
            latestMsgTs = Math.max(latestMsgTs, msg.timestamp);
          }
          if (msg.role === "user") { terminalOutcome = "unknown"; lastAssistantText = undefined; }
          if (msg.role === "assistant") {
            const stopReason = typeof msg.stopReason === "string" ? msg.stopReason : undefined;
            if (stopReason === "stop") terminalOutcome = "completed";
            else if (stopReason === "aborted") terminalOutcome = "cancelled";
            else if (stopReason === "error") terminalOutcome = "failed";
            else terminalOutcome = "unknown";
            const plain = extractPlainText(msg.content);
            if (plain) lastAssistantText = plain;
          }
        }
      }

      return {
        sessionId: header.id,
        filePath,
        createdAt,
        updatedAt: latestMsgTs,
        ...(headerTitle ? { headerTitle } : {}),
        terminalOutcome,
        ...(lastAssistantText ? { lastAssistantText } : {}),
      };
    } catch {
      return "corrupt";
    }
  }

  private async scanProjectSessions(project: ProjectionProjectRecord, inspect?: (id: string) => boolean): Promise<{
    sessions: ParsedTranscriptSummary[];
    complete: boolean;
  }> {
    const dir = await this.getReadonlySessionDir(project.path);
    if (!dir) return { sessions: [], complete: false };
    if (!this.getProjects().some(p => p.id === project.id && normalizePathEqual(p.path, project.path))) return { sessions: [], complete: false };
    let entries: string[];
    try {
      entries = fs.readdirSync(dir).filter(name => name.endsWith(".jsonl")).sort();
    } catch {
      return { sessions: [], complete: false };
    }
    const byId = new Map<string, ParsedTranscriptSummary>();
    const duplicate = new Set<string>();
    let complete = true;
    for (const name of entries) {
      const parsed = this.inspectTranscriptReadonly(path.join(dir, name), project.path, inspect);
      if (parsed === "skip") continue;
      if (parsed === "corrupt") {
        complete = false;
        continue;
      }
      if (duplicate.has(parsed.sessionId) || byId.has(parsed.sessionId)) {
        duplicate.add(parsed.sessionId);
        byId.delete(parsed.sessionId);
        // 发现重复 sessionId 时标为不完整，拒绝静默覆盖或误报精确总数。
        complete = false;
        continue;
      }
      byId.set(parsed.sessionId, parsed);
    }
    return { sessions: [...byId.values()], complete };
  }

  private computeActivityState(sessionId: string, terminalOutcome: MlinTerminalOutcome): MlinSessionActivityState {
    const runtime = this.getSessionRuntimeState?.(sessionId);
    if (runtime) {
      if (runtime.compacting) return "compacting";
      if (runtime.waiting || (runtime.pendingAsks && runtime.pendingAsks.length > 0)) return "waiting_user";
      if (runtime.running || runtime.busy) return "running";
    }
    if (terminalOutcome === "cancelled") return "interrupted";
    if (terminalOutcome === "failed") return "failed";
    if (terminalOutcome === "completed") return "idle";
    return "unknown";
  }

  private loadReadonlyMeta(): {
    pinned: Record<string, number>;
    archived: Record<string, number>;
    titles: Record<string, string>;
  } {
    const home = emHome();
    return {
      pinned: readJsonReadonly<Record<string, number>>(path.join(home, "pinned-sessions.json"), {}),
      archived: readJsonReadonly<Record<string, number>>(path.join(home, "archived-sessions.json"), {}),
      titles: readJsonReadonly<Record<string, string>>(path.join(home, "session-titles.json"), {}),
    };
  }

  /** 只读会话列表与统计（严格按 `includeArchived` 与 `includeTitles` 过滤，零副作用）。 */
  async listSessions(params: {
    projectRef: string;
    grant: MlinReadGrant;
    query?: string;
    mode?: "summary" | "list";
  }): Promise<MlinSessionsSummaryResult> {
    const observedAt = this.now();
    const project = this.resolveProjectByRef(params.projectRef);
    if (!project) {
      return {
        status: "denied",
        projectRef: params.projectRef,
        displayName: "",
        scope: "partial",
        complete: false,
        unarchivedCount: 0,
        runningCount: 0,
        waitingCount: 0,
        items: [],
        truncated: false,
        observedAt,
        snapshotVersion: `v${params.grant.generation}-${observedAt}`,
      };
    }

    const { sessions, complete } = await this.scanProjectSessions(project, id => params.grant.includeTitles && (!params.grant.sessionRef || makeSessionRef(project.id, id) === params.grant.sessionRef));
    const meta = this.loadReadonlyMeta();
    const trimmedQuery = params.query?.trim().toLowerCase();

    const scoped = params.grant.sessionRef
      ? sessions.filter(s => makeSessionRef(project.id, s.sessionId) === params.grant.sessionRef)
      : sessions;

    const unarchived = scoped.filter(s => !meta.archived[s.sessionId]);
    const archived = scoped.filter(s => !!meta.archived[s.sessionId]);

    let runningCount = 0;
    let waitingCount = 0;
    const mapped: MlinSessionSummaryItem[] = [];
    const sorted = [...unarchived].sort((a, b) => {
      const pa = meta.pinned[a.sessionId] ?? 0;
      const pb = meta.pinned[b.sessionId] ?? 0;
      if (pa !== pb) return pb - pa;
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return a.sessionId.localeCompare(b.sessionId);
    });

    sorted.forEach((s, idx) => {
      const state = this.computeActivityState(s.sessionId, s.terminalOutcome);
      if (state === "running" || state === "compacting") runningCount++;
      if (state === "waiting_user" || state === "waiting_approval") waitingCount++;
      const sessionRef = makeSessionRef(project.id, s.sessionId);
      const displayName = params.grant.includeTitles
        ? sanitizeDisplayText(meta.titles[s.sessionId] || s.headerTitle || `session-${idx + 1}`, 120)
        : `session-${idx + 1}`;
      mapped.push({
        sessionRef,
        displayName,
        updatedAt: s.updatedAt,
        state,
        pinned: !!meta.pinned[s.sessionId],
        archived: false,
      });
    });

    if (params.grant.includeArchived) {
      archived.forEach((s, idx) => {
        const sessionRef = makeSessionRef(project.id, s.sessionId);
        const displayName = params.grant.includeTitles
          ? sanitizeDisplayText(meta.titles[s.sessionId] || s.headerTitle || `archived-${idx + 1}`, 120)
          : `archived-${idx + 1}`;
        mapped.push({
          sessionRef,
          displayName,
          updatedAt: s.updatedAt,
          state: this.computeActivityState(s.sessionId, s.terminalOutcome),
          pinned: !!meta.pinned[s.sessionId],
          archived: true,
        });
      });
    }

    const filtered = trimmedQuery
      ? mapped.filter(item => item.displayName.toLowerCase().includes(trimmedQuery) || item.sessionRef.toLowerCase() === trimmedQuery)
      : mapped;
    const isSummary = params.mode === "summary";
    const limit = isSummary ? MAX_SESSIONS_PAGE : MAX_SESSIONS_PAGE;
    const items = filtered.slice(0, limit);

    return {
      status: complete ? "ok" : "incomplete",
      projectRef: params.projectRef,
      displayName: sanitizeDisplayText(project.name, 160),
      scope: params.grant.sessionRef ? "partial" : (params.grant.includeArchived ? "full" : "partial"),
      complete,
      unarchivedCount: unarchived.length,
      runningCount,
      waitingCount,
      // 仅当授权显式允许查看归档时才输出归档计数，防止通过差值泄露隐藏记录。
      ...(params.grant.includeArchived ? { archivedCount: archived.length } : {}),
      items,
      truncated: filtered.length > limit,
      observedAt,
      snapshotVersion: `v${params.grant.generation}-${observedAt}`,
    };
  }

  /** 仅向宿主返回实际 ID，拒绝归档、重复身份、重新注册或文件替换。 */
  async resolveSettingsTarget(projectRef: string, sessionRef: string, grant: MlinReadGrant) {
    const project = this.resolveProjectByRef(projectRef);
    if (!project || grant.projectRef !== projectRef || (grant.sessionRef && grant.sessionRef !== sessionRef)) return;
    const { sessions, complete } = await this.scanProjectSessions(project);
    const matches = sessions.filter(row => makeSessionRef(project.id, row.sessionId) === sessionRef);
    if (!complete || matches.length !== 1) return;
    const hit = matches[0]!;
    const original = fs.lstatSync(hit.filePath);
    const projectPath = path.resolve(project.path);
    const valid = () => {
      try {
        const now = this.resolveProjectByRef(projectRef);
        if (!now || !normalizePathEqual(now.path, projectPath)) return false;
        const stat = fs.lstatSync(hit.filePath);
        if (stat.ino !== original.ino || stat.dev !== original.dev || !stat.isFile()) return false;
        const current = this.inspectTranscriptReadonly(hit.filePath, projectPath);
        if (typeof current === "string" || current.sessionId !== hit.sessionId) return false;
        const file = path.join(emHome(), "archived-sessions.json");
        if (!fs.existsSync(file)) return true;
        const archive = readJsonReadonly<Record<string, number> | null>(file, null);
        return !!archive && typeof archive === "object" && !Array.isArray(archive) && !archive[hit.sessionId];
      } catch { return false; }
    };
    if (!valid()) return;
    const title = grant.includeTitles ? this.loadReadonlyMeta().titles[hit.sessionId] : undefined;
    const label = sanitizeDisplayText(project.name) + " / " + (title ? sanitizeDisplayText(title) + " · " : "") + sessionRef;
    return { projectPath, sessionId: hit.sessionId, label, valid };
  }

  /** 进度与可信证据投影（严格区分真实终态与助手文本自述，绝不猜百分比）。 */
  async getProgress(params: {
    projectRef: string;
    sessionRef: string;
    grant: MlinReadGrant;
  }): Promise<MlinProgressResult> {
    const observedAt = this.now();
    const fallback: MlinProgressResult = {
      status: "denied",
      projectRef: params.projectRef,
      sessionRef: params.sessionRef,
      displayName: "",
      activityState: "unknown",
      terminalOutcome: "unknown",
      todos: null,
      testEvidence: { status: "unverified", source: "none" },
      assistantClaim: "none",
      observedAt,
      snapshotVersion: `v${params.grant.generation}-${observedAt}`,
    };

    const project = this.resolveProjectByRef(params.projectRef);
    if (!project) return fallback;
    const { sessions, complete } = await this.scanProjectSessions(project, id => makeSessionRef(project.id, id) === params.sessionRef);
    const hit = sessions.find(s => makeSessionRef(project.id, s.sessionId) === params.sessionRef);
    if (!hit) return { ...fallback, status: complete ? "denied" : "unverified" };

    const meta = this.loadReadonlyMeta();
    if (!params.grant.includeArchived && meta.archived[hit.sessionId]) return fallback;
    const activityState = this.computeActivityState(hit.sessionId, hit.terminalOutcome);
    const isBusy = activityState === "running" || activityState === "compacting" || activityState === "waiting_user" || activityState === "waiting_approval";
    const terminalOutcome: MlinTerminalOutcome = isBusy ? "unknown" : hit.terminalOutcome;
    const todos = readVerifiedSessionTodos(project.path, hit.sessionId);

    const receipt = this.getTestReceipt?.(project.id, hit.sessionId);
    const testEvidence: MlinTestEvidence = receipt
      ? { status: receipt.status, source: "structured_receipt", observedAt: receipt.observedAt }
      : { status: "unverified", source: "none" };

    const displayName = params.grant.includeTitles
      ? sanitizeDisplayText(meta.titles[hit.sessionId] || hit.headerTitle || params.sessionRef, 120)
      : params.sessionRef;

    return {
      status: complete ? "ok" : "unverified",
      projectRef: params.projectRef,
      sessionRef: params.sessionRef,
      displayName,
      activityState,
      terminalOutcome,
      todos,
      testEvidence,
      assistantClaim: assistantMentionsPassed(hit.lastAssistantText) ? "mentions_passed" : "none",
      observedAt,
      snapshotVersion: `v${params.grant.generation}-${observedAt}`,
    };
  }

  /** 受限安全摘录：仅返回授权会话内可见自然纯文本，剥离敏感信息、工具块、思考链与附件。 */
  async getExcerpt(params: {
    projectRef: string;
    sessionRef: string;
    grant: MlinReadGrant;
    maxMessages?: number;
    maxChars?: number;
  }): Promise<MlinExcerptResult> {
    const observedAt = this.now();
    const empty = (status: MlinExcerptResult["status"]): MlinExcerptResult => ({
      status,
      projectRef: params.projectRef,
      sessionRef: params.sessionRef,
      displayName: "",
      entries: [],
      truncated: false,
      complete: false,
      observedAt,
      snapshotVersion: `v${params.grant.generation}-${observedAt}`,
    });

    const project = this.resolveProjectByRef(params.projectRef);
    if (!project) return empty("denied");
    const { sessions, complete } = await this.scanProjectSessions(project, id => makeSessionRef(project.id, id) === params.sessionRef);
    const hit = sessions.find(s => makeSessionRef(project.id, s.sessionId) === params.sessionRef);
    if (!hit) return empty(complete ? "denied" : "incomplete");

    if (!params.grant.includeArchived && this.loadReadonlyMeta().archived[hit.sessionId]) return empty("denied");
    const maxMessages = Math.max(1, Math.min(MAX_EXCERPT_MESSAGES, params.grant.maxMessages, params.maxMessages ?? params.grant.maxMessages));
    const maxChars = Math.max(100, Math.min(MAX_EXCERPT_CHARS, params.grant.maxChars, params.maxChars ?? params.grant.maxChars));

    const visible: MlinExcerptEntry[] = [];
    let corrupt = !complete;
    try {
      const content = readBoundTranscript(hit.filePath, project.path, hit.sessionId);
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        let row: Record<string, unknown>;
        try {
          row = JSON.parse(line) as Record<string, unknown>;
        } catch {
          corrupt = true;
          continue;
        }
        if (row.type !== "message" || !row.message || typeof row.message !== "object") continue;
        const msg = row.message as Record<string, unknown>;
        const role = msg.role;
        if (role !== "user" && role !== "assistant") continue;
        if (isHiddenMessage(msg as { customType?: string })) continue;
        if (msg.customType === "system_message") continue;
        const plain = sanitizeExcerptText(extractPlainText(msg.content));
        if (!plain) continue;
        const timestamp = typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp) ? msg.timestamp : hit.updatedAt;
        visible.push({ role, text: plain, timestamp });
      }
    } catch {
      return empty("incomplete");
    }

    const tail = visible.slice(-maxMessages);
    let truncated = visible.length > tail.length;
    let remaining = maxChars;
    const bounded: MlinExcerptEntry[] = [];
    for (let i = tail.length - 1; i >= 0; i--) {
      const item = tail[i]!;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      if (item.text.length > remaining) {
        bounded.unshift({ ...item, text: item.text.slice(-remaining) });
        remaining = 0;
        truncated = true;
        break;
      }
      bounded.unshift(item);
      remaining -= item.text.length;
    }

    const meta = this.loadReadonlyMeta();
    const displayName = params.grant.includeTitles
      ? sanitizeDisplayText(meta.titles[hit.sessionId] || hit.headerTitle || params.sessionRef, 120)
      : params.sessionRef;

    return {
      status: corrupt ? "incomplete" : "ok",
      projectRef: params.projectRef,
      sessionRef: params.sessionRef,
      displayName,
      entries: bounded,
      truncated,
      complete: !corrupt,
      observedAt,
      snapshotVersion: `v${params.grant.generation}-${observedAt}`,
    };
  }
}
