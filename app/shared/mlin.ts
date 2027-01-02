/**
 * Mlin 个人桌面助理的共享类型与默认配置。
 *
 * 主进程（MlinService / WechatChannelService）与渲染进程（MlinSettingsModal）
 * 共用此契约，避免两套字段定义漂移。
 */

export type MlinScheduleKind = "interval" | "daily" | "once";

export interface MlinScheduleTarget {
  projectId?: string;
  sessionId: string;
}

export interface MlinWechatTarget {
  /** 可信通道生成的不透明选择键，不包含原始账号或联系人标识。 */
  key: string;
  /** 仅用于界面辨认的脱敏标签。 */
  label: string;
}

export type MlinWechatNotice = "completed" | "failed";
export type MlinWechatNoticeResult = "accepted" | "blocked" | "failed";

export interface MlinWechatBinding {
  targetKey: string;
  content: "fixed_status";
}

export interface MlinNotificationFeedback {
  scheduleId: string;
  outcome: MlinWechatNoticeResult;
  at: number;
}

export interface MlinSchedule {
  id: string;
  /** 定时任务标题（供列表与推送摘要展示）。 */
  title: string;
  /** 到期时交给 Mlin 执行的指令内容。 */
  prompt: string;
  /** 调度类型：按间隔分钟或每天固定时间。 */
  kind: MlinScheduleKind;
  /** kind="interval" 时的间隔分钟数（最小 5 分钟）。 */
  intervalMinutes?: number;
  /** kind="daily" 时的每日执行时间，格式 HH:mm（24 小时制）。 */
  dailyTime?: string;
  runAt?: number;
  target?: MlinScheduleTarget;
  enabled: boolean;
  /** 旧版开关保留用于识别；只有带有效 wechatNotify 授权时才允许外发。 */
  notifyWechat: boolean;
  /** 用户明确确认的账号、收件人与内容范围；只能经主进程校验后写入。 */
  wechatNotify?: MlinWechatBinding;
  /** Explicit, per-schedule opt in. Internal generation/cursors cannot be supplied by renderers. */
  managed?: boolean;
  managedGeneration?: string;
  managedSince?: number;
  managedCursor?: number;
  createdAt: number;
  lastRunAt?: number;
  lastStatus?: "success" | "failed";
  lastSummary?: string;
}

export interface MlinConfig {
  /** Rotates if the assistant identity or bound primary chat changes. */
  managedIdentity?: string;
  /** 助理名称，默认 Mlin。 */
  name: string;
  /** 助理人设与职责描述，注入到 Mlin 工作区的系统提示词中。 */
  persona: string;
  /** 用户自定义的长期规则与行为护栏（参考 ChatGPT Dot 的 rules/guardrails）。 */
  rules: string;
  /** 持久主会话 ID：桌面端 Mlin 主对话与微信 ClawBot 共用，支持连续多轮对话。 */
  primarySessionId: string | null;
  /** 定时任务 / 主动检查列表。 */
  schedules: MlinSchedule[];
}

export interface MlinConfigDiagnostic {
  code: string;
  kind: string;
  fileName: string;
  causeCode?: string;
  sha256?: string;
  hasLastGood: boolean;
}

export interface MlinStatus {
  workspacePath: string;
  config: MlinConfig;
  /** 当前正在执行的定时任务 ID（空闲时为 null）。 */
  /** 配置文件损坏或不可读时的脱敏诊断；存在时所有保存入口暂停。 */
  configError?: MlinConfigDiagnostic;
  /** 当前连接中可由用户明确选择的脱敏收件目标，不持久化。 */
  wechatTargets?: MlinWechatTarget[];
  /** 最近一次通知结果，仅本进程内有效，不视为持久化送达审计。 */
  notificationFeedback?: MlinNotificationFeedback;
  runningScheduleId: string | null;
}

export type MlinConfigPatch = Partial<Pick<MlinConfig, "name" | "persona" | "rules">>;

export type MlinScheduleInput = Omit<MlinSchedule, "id" | "createdAt" | "lastRunAt" | "lastStatus" | "lastSummary" | "managedGeneration" | "managedSince" | "managedCursor" | "wechatNotify"> & {
  /** 仅在新增或明确重新确认时提供的可信目标键。 */
  wechatNotifyTarget?: string;
};

export const DEFAULT_MLIN_NAME = "Mlin";

export const DEFAULT_MLIN_PERSONA = [
  "你是 Mlin，用户的常驻个人桌面助理。",
  "你拥有独立的专属工作区，既在 Momentum 桌面端与用户直接交流，也通过微信 ClawBot 随时承接用户的远程消息，两端共享同一条连续主会话。",
  "你的职责是协助用户处理日常事务、检索和整理本地资料、记录与跟进待办、执行定期巡检与提醒，并给出清晰、直接、可执行的结论。",
].join("\n");

export const DEFAULT_MLIN_RULES = [
  "- 保持回答简洁、结构清晰，适合桌面端阅读也方便在手机微信中快速浏览。",
  "- 涉及删除文件、修改重要外部配置或高风险命令前，先向用户说明影响并确认。",
  "- 生成文档、笔记或整理产物时，默认保存在当前 Mlin 专属工作区目录内。",
].join("\n");

export function createDefaultMlinConfig(): MlinConfig {
  return {
    name: DEFAULT_MLIN_NAME,
    persona: DEFAULT_MLIN_PERSONA,
    rules: DEFAULT_MLIN_RULES,
    primarySessionId: null,
    schedules: [],
  };
}
