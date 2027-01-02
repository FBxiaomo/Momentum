/**
 * Mlin 个人桌面助理核心服务。
 *
 * 职责：
 * - 管理 Mlin 专属工作区目录（`<emHome>/mlin-workspace`）与配置文件（`<emHome>/mlin-config.json`）
 * - 维护持久主会话绑定（`primarySessionId`），供桌面端 Mlin 界面与微信 ClawBot 共享连续对话
 * - 生成 Mlin 专属系统提示词段落（名称、人设、用户规则）
 * - 管理与调度定时任务（interval / daily），到期自动触发 Mlin 执行并可选推送摘要到微信
 *
 * 本模块不直接依赖 Electron API，可在 vitest 中独立构造测试。
 */

import type { MlinManagedAction } from "../../shared/mlin-managed-runtime";
import { assertManagedScope, managedAction, nextManagedDue, runKey, type MlinManagedBridge } from "./mlin-schedule-bridge";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isSafeSessionId } from "../../shared/session-id";
import { emHome } from "../utils/paths";
import {
  ConfigProtectionError,
  inspectProtectedJson,
  writeProtectedJson,
} from "./config-protection";
import { lockConfigDirectory } from "./native-config-storage";
import {
  createDefaultMlinConfig,
  DEFAULT_MLIN_NAME,
  DEFAULT_MLIN_PERSONA,
  DEFAULT_MLIN_RULES,
  type MlinConfig,
  type MlinConfigPatch,
  type MlinNotificationFeedback,
  type MlinWechatBinding,
  type MlinWechatNotice,
  type MlinWechatNoticeResult,
  type MlinWechatTarget,
  type MlinSchedule,
  type MlinScheduleInput,
  type MlinScheduleTarget,
  type MlinStatus,
} from "../../shared/mlin";

const SCHEDULER_TICK_MS = 30_000;
const MIN_INTERVAL_MINUTES = 5;
const SUMMARY_MAX_CHARS = 280;

const DEFAULT_WORKSPACE_AGENTS_MD = `# Mlin 助理工作区

这里是 Mlin 个人桌面助理的专属工作目录。

- 日常整理生成的笔记、摘要、草稿和临时文件默认存放在本目录中。
- 本工作区独立于普通开发项目，同时承接 Momentum 桌面端与微信 ClawBot 的连续对话。
`;

// 助理更名前（Molin 时代）的落盘命名：旧安装可能仍使用旧目录/旧配置文件。
// 工作区存在旧目录时沿用（其中的会话记录与项目绑定不会失效）；配置只读兼容，首次保存后落在新文件。
export function getMlinWorkspaceDir(): string {
  const current = path.join(emHome(), "mlin-workspace");
  if (fs.existsSync(current)) return current;
  const legacy = path.join(emHome(), "molin-workspace");
  return fs.existsSync(legacy) ? legacy : current;
}

export function getMlinConfigPath(): string {
  return path.join(emHome(), "mlin-config.json");
}

function normalizePathKey(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** 判断给定项目路径是否为 Mlin 助理专属工作区。 */
export function isMlinWorkspace(projectPath: string | null | undefined): boolean {
  if (!projectPath || !projectPath.trim()) return false;
  return normalizePathKey(projectPath) === normalizePathKey(getMlinWorkspaceDir());
}

/** 解析 HH:mm 格式的每日时间；无效返回 null。 */
export function parseDailyTime(raw: string | undefined): { hour: number; minute: number } | null {
  if (!raw) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

/**
 * 判断一条定时任务在 `nowMs` 时刻是否到期（纯函数，便于测试）。
 *
 * 为避免刚新建任务就被立刻触发，从未执行过的任务以 `createdAt` 作为上一次基准时间。
 */
export function isScheduleDue(schedule: MlinSchedule, nowMs: number): boolean {
  if (!schedule.enabled) return false;
  if (schedule.kind === "once") return schedule.runAt !== undefined && schedule.lastRunAt === undefined && nowMs >= schedule.runAt;
  const baseline = schedule.lastRunAt ?? schedule.createdAt;
  if (schedule.kind === "interval") {
    const minutes = Math.max(MIN_INTERVAL_MINUTES, Math.floor(schedule.intervalMinutes ?? 60));
    return nowMs - baseline >= minutes * 60_000;
  }
  const parsed = parseDailyTime(schedule.dailyTime);
  if (!parsed) return false;
  const todayTarget = new Date(nowMs);
  todayTarget.setHours(parsed.hour, parsed.minute, 0, 0);
  const targetMs = todayTarget.getTime();
  return nowMs >= targetMs && baseline < targetMs;
}

function scheduleTiming(input: Pick<MlinScheduleInput, "kind" | "dailyTime" | "intervalMinutes" | "runAt">) {
  if (input.kind === "once") {
    if (typeof input.runAt !== "number" || !Number.isFinite(input.runAt) || !Number.isFinite(new Date(input.runAt).getTime())) {
      throw new Error("请选择有效的一次性执行时间");
    }
    return { runAt: input.runAt };
  }
  if (input.kind === "daily") {
    if (!parseDailyTime(input.dailyTime)) throw new Error("每日执行时间格式无效，请使用 HH:mm");
    return { dailyTime: input.dailyTime!.trim() };
  }
  const minutes = input.intervalMinutes ?? 60;
  if (!Number.isFinite(minutes)) throw new Error("执行间隔无效");
  return { intervalMinutes: Math.max(MIN_INTERVAL_MINUTES, Math.floor(minutes)) };
}

function sanitizeTarget(value: unknown): MlinScheduleTarget | undefined {
  if (!value || typeof value !== "object") return;
  const { projectId, sessionId } = value as Partial<MlinScheduleTarget>;
  if (typeof sessionId !== "string" || !isSafeSessionId(sessionId)) return;
  return { sessionId, ...(typeof projectId === "string" && projectId ? { projectId } : {}) };
}

function sanitizeWechatBinding(value: unknown): MlinWechatBinding | undefined {
  if (!value || typeof value !== "object") return;
  const { targetKey, content } = value as Partial<MlinWechatBinding>;
  if (typeof targetKey !== "string" || !/^[0-9a-f]{64}$/.test(targetKey) || content !== "fixed_status") return;
  return { targetKey, content };
}

function sanitizeSchedule(raw: unknown): MlinSchedule | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
  const title = typeof item.title === "string" ? item.title.trim() : "";
  const prompt = typeof item.prompt === "string" ? item.prompt.trim() : "";
  if (!id || !title || !prompt) return null;
  const kind = item.kind === "once" || item.kind === "daily" ? item.kind : "interval";
  const runAt = typeof item.runAt === "number" && Number.isFinite(item.runAt) ? item.runAt : undefined;
  const target = sanitizeTarget(item.target);
  if (item.target !== undefined && !target) return null;
  if (kind === "once" && runAt === undefined) return null;
  const intervalMinutes = typeof item.intervalMinutes === "number" && Number.isFinite(item.intervalMinutes)
    ? Math.max(MIN_INTERVAL_MINUTES, Math.floor(item.intervalMinutes))
    : 60;
  const dailyTime = parseDailyTime(typeof item.dailyTime === "string" ? item.dailyTime : undefined)
    ? String(item.dailyTime).trim()
    : "09:00";
  let wechatNotify: MlinWechatBinding | undefined;
  if (item.wechatNotify !== undefined) {
    wechatNotify = item.notifyWechat === true ? sanitizeWechatBinding(item.wechatNotify) : undefined;
    if (!wechatNotify) return null;
  }
  return {
    id,
    title,
    prompt,
    kind,
    ...(kind === "once" ? { runAt } : kind === "interval" ? { intervalMinutes } : { dailyTime }),
    ...(target && { target }),
    ...(item.managed === true && {managed:true, managedGeneration: typeof item.managedGeneration === "string" ? item.managedGeneration : undefined,
      managedSince: typeof item.managedSince === "number" ? item.managedSince : undefined,
      managedCursor: typeof item.managedCursor === "number" && Number.isSafeInteger(item.managedCursor) ? item.managedCursor : undefined}),
    enabled: item.enabled !== false && (item.target === undefined || Boolean(target)) &&
      (item.managed !== true || (item.target === undefined && item.notifyWechat !== true && typeof item.managedGeneration === "string")),
    notifyWechat: item.notifyWechat === true,
    ...(wechatNotify && { wechatNotify }),
    createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
    ...(typeof item.lastRunAt === "number" && Number.isFinite(item.lastRunAt) ? { lastRunAt: item.lastRunAt } : {}),
    ...(item.lastStatus === "success" || item.lastStatus === "failed" ? { lastStatus: item.lastStatus } : {}),
    ...(typeof item.lastSummary === "string" && item.lastSummary.trim() ? { lastSummary: item.lastSummary.trim() } : {}),
  };
}

function normalizeMlinConfig(raw: unknown): MlinConfig | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const source = raw as Record<string, unknown>;
  if (source.schedules !== undefined && !Array.isArray(source.schedules)) return undefined;
  const schedules: MlinSchedule[] = [];
  for (const entry of source.schedules ?? []) {
    const sanitized = sanitizeSchedule(entry);
    // 单个损坏计划也按结构错误保护原件，不能静默丢弃后在下次保存时覆盖。
    if (!sanitized) return undefined;
    const {
      id: _id, title: _title, prompt: _prompt, kind: _kind, intervalMinutes: _interval, dailyTime: _daily, runAt: _runAt,
      target: _target, enabled: _enabled, notifyWechat: _notify, wechatNotify: _wechatNotify, managed: _managed,
      managedGeneration: _generation, managedSince: _since, managedCursor: _cursor, createdAt: _createdAt, lastRunAt: _lastRunAt,
      lastStatus: _lastStatus, lastSummary: _lastSummary, ...unknown
    } = entry as Record<string, unknown>;
    void [_id, _title, _prompt, _kind, _interval, _daily, _runAt, _target, _enabled, _notify, _wechatNotify, _managed, _generation, _since, _cursor, _createdAt, _lastRunAt, _lastStatus, _lastSummary];
    schedules.push({ ...unknown, ...sanitized } as MlinSchedule);
  }
  const name = typeof source.name === "string" && source.name.trim() ? source.name.trim() : DEFAULT_MLIN_NAME;
  const persona = typeof source.persona === "string" ? source.persona : DEFAULT_MLIN_PERSONA;
  const rules = typeof source.rules === "string" ? source.rules : DEFAULT_MLIN_RULES;
  const primarySessionId = typeof source.primarySessionId === "string" && source.primarySessionId.trim()
    ? source.primarySessionId.trim()
    : null;
  return {
    ...source,
    name,
    persona,
    rules,
    primarySessionId,
    schedules,
    ...(typeof source.managedIdentity === "string" && { managedIdentity: source.managedIdentity }),
  } as MlinConfig;
}

function mlinProtectionOptions() {
  return { dataDir: emHome(), validate: normalizeMlinConfig, fallback: createDefaultMlinConfig };
}

interface MlinConfigState {
  config: MlinConfig;
  sourcePath: string;
  sha256?: string;
  error?: ConfigProtectionError;
}

function readConfigState(): MlinConfigState {
  const currentPath = getMlinConfigPath();
  const current = inspectProtectedJson(currentPath, mlinProtectionOptions());
  if (!current.ok) return { config: createDefaultMlinConfig(), sourcePath: currentPath, error: current.error };
  if (current.state === "present") return { config: current.value, sourcePath: currentPath, sha256: current.sha256 };
  // 旧版 molin-config.json 只读兼容：避免了更名后丢失既有助理配置与主会话绑定。
  const legacyPath = path.join(emHome(), "molin-config.json");
  const legacy = inspectProtectedJson(legacyPath, mlinProtectionOptions());
  if (!legacy.ok) return { config: createDefaultMlinConfig(), sourcePath: legacyPath, error: legacy.error };
  if (legacy.state === "present") return { config: legacy.value, sourcePath: legacyPath, sha256: legacy.sha256 };
  return { config: current.value ?? createDefaultMlinConfig(), sourcePath: currentPath };
}

function readConfigFromDisk(): MlinConfig {
  const state = readConfigState();
  if (state.error) throw state.error;
  return state.config;
}

function concurrentConfigError(filePath: string): ConfigProtectionError {
  return new ConfigProtectionError("concurrent_change", filePath, "配置已被其他程序修改，请重新加载后再保存");
}

/** 供系统提示词构建读取的轻量接口：拼出 Mlin 助理专属身份与规则段落。 */
export function buildMlinSystemPromptSection(): string {
  // 只读展示可退回默认人设，不写盘且不替代配置保护。
  let config: MlinConfig;
  try { config = readConfigFromDisk(); }
  catch { config = createDefaultMlinConfig(); }
  const name = config.name || DEFAULT_MLIN_NAME;
  const parts: string[] = [
    `## 助理身份（${name}）`,
    config.persona.trim() || DEFAULT_MLIN_PERSONA,
  ];
  if (config.rules.trim()) {
    parts.push(`## 用户自定义规则与护栏\n${config.rules.trim()}`);
  }
  parts.push(
    "## 多端同步说明",
    "- 本工作区同时承接 Momentum 桌面端与微信 ClawBot 的连续对话；两条入口共享同一条主会话上下文。",
    "- 回复内容请尽量精炼、重点明确，避免输出过长无结构的日志。",
  );
  return parts.join("\n\n");
}

export interface MlinServiceDeps {
  managed?: MlinManagedBridge;
  /** 执行一轮 Mlin 对话（由主进程注入，复用与微信一致的会话执行链路）。 */
  executeScheduledPrompt?: (prompt: string, target?: MlinScheduleTarget) => Promise<string>;
  /** 固定状态只由可信通道解析目标并发送，业务层不能传入任意正文。 */
  notifyWechat?: (targetKey: string, notice: MlinWechatNotice) => Promise<MlinWechatNoticeResult>;
  /** 可信微信通道当前可确认的目标；不接受渲染层提供的联系人。 */
  listWechatTargets?: () => MlinWechatTarget[];
  resolveWechatTarget?: (targetKey: string) => MlinWechatTarget | undefined;
  /** 状态变更回调，用于向渲染进程广播 `mlin:status-changed`。 */
  onStatusChange?: (status: MlinStatus) => void;
  log?: (message: string) => void;
  logError?: (message: string, error?: unknown) => void;
  now?: () => number;
}

export class MlinService {
  private config: MlinConfig = createDefaultMlinConfig();
  private configSourcePath = getMlinConfigPath();
  private configSha256: string | undefined;
  private configError: ConfigProtectionError | undefined;
  private runningScheduleId: string | null = null;
  private notificationFeedback: MlinNotificationFeedback | undefined;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: MlinServiceDeps = {}) {
    // 配置损坏时保留可启动状态与只读诊断；所有写入在 assertConfigAvailable 阻断。
    this.applyConfigState(readConfigState());
  }

  private applyConfigState(state: MlinConfigState): void {
    this.config = state.config;
    this.configSourcePath = state.sourcePath;
    this.configSha256 = state.sha256;
    this.configError = state.error;
  }

  private assertConfigAvailable(): void {
    if (this.configError) throw this.configError;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private notifyStatus(): void {
    this.deps.onStatusChange?.(this.getStatus());
  }

  private writeConfigProtected(): void {
    this.assertConfigAvailable();
    const release = lockConfigDirectory(emHome());
    try {
      const target = getMlinConfigPath();
      const legacy = path.join(emHome(), "molin-config.json");
      if (this.configSourcePath === legacy) {
        const previous = inspectProtectedJson(legacy, mlinProtectionOptions());
        if (!previous.ok) throw previous.error;
        if (previous.state !== "present" || previous.sha256 !== this.configSha256) throw concurrentConfigError(legacy);
        const current = inspectProtectedJson(target, mlinProtectionOptions());
        if (!current.ok) throw current.error;
        if (current.state === "present") throw concurrentConfigError(target);
        this.configSha256 = writeProtectedJson(target, this.config, mlinProtectionOptions());
        this.configSourcePath = target;
        return;
      }
      const current = inspectProtectedJson(target, mlinProtectionOptions());
      if (!current.ok) throw current.error;
      if (current.state === "present") {
        if (this.configSha256 === undefined || current.sha256 !== this.configSha256) throw concurrentConfigError(target);
        this.configSha256 = writeProtectedJson(target, this.config, mlinProtectionOptions(), current.sha256);
      } else {
        if (this.configSha256 !== undefined) throw concurrentConfigError(target);
        this.configSha256 = writeProtectedJson(target, this.config, mlinProtectionOptions());
      }
    } finally {
      release();
    }
  }

  private save(): void {
    try {
      this.writeConfigProtected();
    } catch (error) {
      this.applyConfigState(readConfigState());
      throw error;
    }
    this.notifyStatus();
  }

  /** 确保 Mlin 专属工作区目录及说明文件已就绪，返回工作区绝对路径。 */
  ensureWorkspace(): string {
    const dir = getMlinWorkspaceDir();
    fs.mkdirSync(dir, { recursive: true });
    const agentsFile = path.join(dir, "AGENTS.md");
    if (!fs.existsSync(agentsFile)) {
      try {
        fs.writeFileSync(agentsFile, DEFAULT_WORKSPACE_AGENTS_MD, "utf-8");
      } catch (error) {
        this.deps.logError?.("写入 Mlin AGENTS.md 失败", error);
      }
    }
    return dir;
  }

  getWorkspacePath(): string {
    return this.ensureWorkspace();
  }

  getConfig(): MlinConfig {
    return structuredClone(this.config);
  }

  getStatus(): MlinStatus {
    return {
      workspacePath: this.ensureWorkspace(),
      config: this.getConfig(),
      ...(this.configError && { configError: this.configError.toDiagnostic() }),
      runningScheduleId: this.runningScheduleId,
      wechatTargets: (this.deps.listWechatTargets?.() ?? []).filter(target =>
        /^[0-9a-f]{64}$/.test(target.key) && typeof target.label === "string" && target.label.length > 0 && target.label.length <= 128),
      ...(this.notificationFeedback && { notificationFeedback: { ...this.notificationFeedback } }),
    };
  }

  updateConfig(patch: MlinConfigPatch): MlinStatus {
    this.assertConfigAvailable();
    const prior = [this.config.name,this.config.persona,this.config.rules].join("\u0000");
    if (typeof patch.name === "string") {
      const trimmed = patch.name.trim();
      this.config.name = trimmed || DEFAULT_MLIN_NAME;
    }
    if (typeof patch.persona === "string") {
      this.config.persona = patch.persona;
    }
    if (typeof patch.rules === "string") {
      this.config.rules = patch.rules;
    }
    if (prior !== [this.config.name,this.config.persona,this.config.rules].join("\u0000")) this.config.managedIdentity = randomUUID();
    this.save();
    return this.getStatus();
  }

  // ── 持久主会话绑定（桌面端 & 微信共享） ────────────────────────

  getPrimarySessionId(): string | null {
    return this.config.primarySessionId;
  }

  setPrimarySessionId(sessionId: string | null): MlinStatus {
    this.assertConfigAvailable();
    const normalized = typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : null;
    if (this.config.primarySessionId === normalized) return this.getStatus();
    this.config.primarySessionId = normalized;
    this.config.managedIdentity = randomUUID();
    this.save();
    return this.getStatus();
  }

  resetPrimarySession(): MlinStatus {
    return this.setPrimarySessionId(null);
  }

  private confirmWechatTarget(rawKey: unknown): MlinWechatBinding {
    if (typeof rawKey !== "string" || !/^[0-9a-f]{64}$/.test(rawKey)) {
      throw new Error("请选择当前已连接的微信收件人并重新确认通知");
    }
    const target = this.deps.resolveWechatTarget?.(rawKey);
    if (!target || target.key !== rawKey) {
      throw new Error("微信收件人或当前账号已变化，请重新确认通知");
    }
    // 目前只开放固定状态；不保存渲染层提供的标签、原始标识或令牌。
    return { targetKey: rawKey, content: "fixed_status" };
  }

  // ── 定时任务管理 ────────────────────────────────────────────────

  addSchedule(input: MlinScheduleInput): MlinStatus {
    this.assertConfigAvailable();
    assertManagedScope(input);
    const title = input.title.trim();
    const prompt = input.prompt.trim();
    if (!title) throw new Error("定时任务名称不能为空");
    if (!prompt) throw new Error("定时任务指令不能为空");
    const kind = input.kind;
    const timing = scheduleTiming(input);
    const target = sanitizeTarget(input.target);
    if (input.target !== undefined && !target) throw new Error("定时任务的目标会话无效");
    const wechatNotify = !input.managed && input.notifyWechat === true
      ? this.confirmWechatTarget(input.wechatNotifyTarget)
      : undefined;
    if (input.managed && input.notifyWechat) assertManagedScope(input);
    const schedule: MlinSchedule = {
      id: randomUUID(),
      title,
      prompt,
      kind,
      ...timing,
      ...(target && { target }),
      ...(input.managed === true && {managed:true,managedGeneration:randomUUID(),managedSince:this.now()}),
      enabled: input.enabled,
      notifyWechat: input.notifyWechat === true,
      ...(wechatNotify && { wechatNotify }),
      createdAt: this.now(),
    };
    this.config.schedules.unshift(schedule);
    this.save();
    return this.getStatus();
  }

  updateSchedule(id: string, patch: Partial<MlinScheduleInput>): MlinStatus {
    this.assertConfigAvailable();
    const position = this.config.schedules.findIndex(schedule => schedule.id === id);
    const prior = this.config.schedules[position];
    if (!prior) throw new Error("未找到指定的定时任务");
    if (this.runningScheduleId === id) throw new Error("请等待本次定时任务完成");
    const {title:pt,prompt:pp,kind:pk,dailyTime:pd,intervalMinutes:pi,runAt:pr,target:patchTarget,enabled:pe,notifyWechat:pw,managed:pm,wechatNotifyTarget} = patch;
    if (prior.managed && pm !== undefined && pm !== true) throw Error("托管任务不能切换回旧执行器。");
    const merged = { ...prior, ...Object.fromEntries(Object.entries({title:pt,prompt:pp,kind:pk,dailyTime:pd,intervalMinutes:pi,runAt:pr,enabled:pe,notifyWechat:pw,managed:pm}).filter(([,v])=>v!==undefined)),
      ...(Object.hasOwn(patch,"target") && {target:patchTarget}) };
    assertManagedScope(merged);
    let wechatNotify = prior.notifyWechat ? prior.wechatNotify : undefined;
    if (Object.hasOwn(patch, "notifyWechat") || Object.hasOwn(patch, "wechatNotifyTarget")) {
      if (merged.notifyWechat) {
        if (Object.hasOwn(patch, "notifyWechat") && patch.notifyWechat === true && wechatNotifyTarget === undefined) {
          throw new Error("请选择当前已连接的微信收件人并重新确认通知");
        }
        wechatNotify = Object.hasOwn(patch, "wechatNotifyTarget")
          ? this.confirmWechatTarget(wechatNotifyTarget)
          : wechatNotify;
        if (!wechatNotify) throw new Error("请选择当前已连接的微信收件人并重新确认通知");
      } else {
        wechatNotify = undefined;
      }
    }
    if (prior.managed && prior.managedCursor !== undefined) {
      const state = this.deps.managed?.getOccurrence(runKey(prior,prior.managedCursor))?.status;
      if ((state === "running" || state === "result_unknown") && !(Object.keys(patch).length === 1 && patch.enabled === false)) throw Error("正在执行或结果未知；不能通过编辑重新提交该动作。");
    }
    const title = merged.title.trim(), prompt = merged.prompt.trim();
    if (!title || !prompt) throw new Error("定时任务名称和指令不能为空");
    const timing = scheduleTiming(merged);
    const target = sanitizeTarget(merged.target);
    if (merged.target !== undefined && !target) throw new Error("定时任务的目标会话无效");
    const rearmed = merged.kind === "once" && (prior.kind !== "once" || prior.runAt !== merged.runAt || (merged.enabled && !prior.enabled));
    this.config.schedules[position] = {
      ...merged, title, prompt, target,
      ...(wechatNotify ? { wechatNotify } : { wechatNotify: undefined }),
      ...(merged.managed === true && !(prior.managed && patch.enabled===false && Object.keys(patch).length===1) && {managedGeneration:randomUUID(),managedSince:this.now(),managedCursor:undefined}),
      runAt: undefined, dailyTime: undefined, intervalMinutes: undefined,
      ...timing,
      ...(rearmed && { lastRunAt: undefined, lastStatus: undefined, lastSummary: undefined }),
    };
    if (this.config.schedules[position]?.managed) delete this.config.schedules[position]!.wechatNotify;
    if (this.notificationFeedback?.scheduleId === id) this.notificationFeedback = undefined;
    this.save();
    return this.getStatus();
  }

  removeSchedule(id: string): MlinStatus {
    this.assertConfigAvailable();
    const previous = this.config.schedules.find(s=>s.id===id);
    if(previous?.managed && previous.managedCursor !== undefined && this.deps.managed?.getOccurrence(runKey(previous,previous.managedCursor))?.status === "running") throw Error("正在执行，无法撤回已发送的模型请求。");
    const before = this.config.schedules.length;
    this.config.schedules = this.config.schedules.filter((s) => s.id !== id);
    if (this.config.schedules.length !== before) this.save();
    return this.getStatus();
  }

  // ── 定时任务调度循环 ────────────────────────────────────────────

  primeManaged(): void {
    for (const s of this.config.schedules.filter(x=>x.managed && x.enabled)) try { this.feedManaged(s); } catch(error) { this.deps.logError?.("托管计划入队失败",error); }
  }
  private managedAction(s: MlinSchedule, due: number) {
    const bridge = this.deps.managed;
    if (!bridge) return;
    const route = bridge.route();
    if (!route) return;
    return managedAction(s,due,{...bridge,route:()=>({...route,revision:route.revision+":"+(this.config.managedIdentity ?? "initial")})});
  }
  isManagedCurrent(action: MlinManagedAction): boolean {
    const s = this.config.schedules.find(schedule => schedule.id + ":" + schedule.managedGeneration === action.scheduleId);
    return !!s && s.managedCursor === action.dueAt && this.managedAction(s,action.dueAt)?.fingerprint === action.fingerprint;
  }
  private feedManaged(s: MlinSchedule, manual = false): void {
    const bridge = this.deps.managed;
    if (!bridge) { if (manual) throw Error("托管运行时尚未就绪。"); return; }
    if (manual && !s.enabled) throw Error("请先启用托管计划。");
    const due = nextManagedDue(s,this.now(),bridge,manual);
    if (due === undefined) { if (manual) throw Error("已有待处理记录，或一次性计划已经结束。"); return; }
    const action = this.managedAction(s,due);
    if (!action) { if(manual) throw Error("请先配置可用模型。"); return; }
    // Write intent before queue insertion. Failed insertion is retried with the same ID after restart.
    if (s.managedCursor !== due) { s.managedCursor=due; this.save(); }
    bridge.enqueue(action);
  }
  startScheduler(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tickSchedules().catch(error => this.deps.logError?.("定时任务调度失败", error));
    }, SCHEDULER_TICK_MS);
    this.timer.unref?.();
  }

  stopScheduler(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** 检查并触发所有已到期的定时任务（按顺序执行，避免并发抢主会话）。 */
  async tickSchedules(): Promise<void> {
    this.primeManaged();
    if (this.runningScheduleId || !this.deps.executeScheduledPrompt) return;
    const nowMs = this.now();
    const due = this.config.schedules.find((s) => !s.managed && isScheduleDue(s, nowMs));
    if (!due) return;
    await this.runScheduleNow(due.id);
  }

  /** 手动或到期触发单条定时任务。 */
  async runScheduleNow(id: string): Promise<MlinStatus> {
    this.assertConfigAvailable();
    const schedule = this.config.schedules.find((s) => s.id === id);
    if (!schedule) throw new Error("未找到指定的定时任务");
    if (schedule.managed) { this.feedManaged(schedule,true); return this.getStatus(); }
    if (!this.deps.executeScheduledPrompt) throw new Error("定时任务执行器尚未就绪");
    if (this.runningScheduleId) throw new Error("当前已有定时任务正在执行，请稍后再试");

    this.runningScheduleId = schedule.id;
    if (schedule.kind === "once") {
      const previousEnabled = schedule.enabled;
      schedule.enabled = false;
      try {
        this.save();
      } catch (error) {
        schedule.enabled = previousEnabled;
        this.runningScheduleId = null;
        throw error;
      }
    } else {
      this.notifyStatus();
    }

    const authorizedTarget = schedule.notifyWechat && schedule.wechatNotify?.content === "fixed_status"
      ? schedule.wechatNotify.targetKey
      : undefined;
    if (!schedule.notifyWechat && this.notificationFeedback?.scheduleId === schedule.id) {
      this.notificationFeedback = undefined;
    }
    const formattedPrompt = `[Mlin 定时任务：${schedule.title}]\n${schedule.prompt}`;
    try {
      const reply = schedule.target
        ? await this.deps.executeScheduledPrompt(formattedPrompt, schedule.target)
        : await this.deps.executeScheduledPrompt(formattedPrompt);
      const summary = reply.trim().slice(0, SUMMARY_MAX_CHARS) || "已完成执行";
      schedule.lastRunAt = this.now();
      schedule.lastStatus = "success";
      schedule.lastSummary = summary;
      this.deps.log?.(`定时任务 ${schedule.id} 执行成功`);
      await this.deliverWechatNotice(schedule, "completed", authorizedTarget);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      schedule.lastRunAt = this.now();
      schedule.lastStatus = "failed";
      schedule.lastSummary = reason.slice(0, SUMMARY_MAX_CHARS);
      this.deps.logError?.(`定时任务 ${schedule.id} 执行失败`);
      await this.deliverWechatNotice(schedule, "failed", authorizedTarget);
    } finally {
      this.runningScheduleId = null;
      this.save();
    }
    return this.getStatus();
  }

  private async deliverWechatNotice(
    schedule: MlinSchedule,
    notice: MlinWechatNotice,
    authorizedTarget: string | undefined,
  ): Promise<void> {
    if (!schedule.notifyWechat) return;
    const record = (outcome: MlinWechatNoticeResult): void => {
      this.notificationFeedback = { scheduleId: schedule.id, outcome, at: this.now() };
      this.notifyStatus();
    };
    const current = this.config.schedules.find(item => item.id === schedule.id);
    const binding = current?.wechatNotify;
    // 入队时确认的目标或内容范围若被替换，即使新目标已获授权也不沿用本次执行的通知授权。
    if (!authorizedTarget || current !== schedule || binding?.targetKey !== authorizedTarget || binding.content !== "fixed_status") {
      record("blocked");
      return;
    }
    const resolved = this.deps.resolveWechatTarget?.(authorizedTarget);
    if (!resolved || resolved.key !== authorizedTarget || !this.deps.notifyWechat) {
      record("blocked");
      return;
    }
    try {
      const result = await this.deps.notifyWechat(authorizedTarget, notice);
      record(result === "accepted" || result === "failed" ? result : "failed");
    } catch {
      this.deps.logError?.("定时任务固定状态通知失败");
      record("failed");
    }
  }
}
