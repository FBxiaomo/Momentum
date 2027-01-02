/**
 * Mlin 协调层共享契约（P2 只读协调）。
 *
 * 严格限定主体上下文、窄工具白名单、分层只读授权、审批/撤销状态、最小审计条目、
 * 无副作用投影输出与展示事件白名单。
 *
 * 安全边界：
 * - P2 仅开放只读查询（mlin_projects / mlin_sessions / mlin_progress / mlin_excerpt），且全部须经独立窗显式授权。
 * - 设置提案只能通过桌面宿主独立确认。缺少执行器时保持关闭。
 */

import { z } from "zod";

/** 允许出现在 Mlin 协调边界的主体来源。 */
export const MLIN_PRINCIPAL_KINDS = [
  "desktop-tab",
  "desktop-window",
  "mobile-app",
] as const;

export const mlinPrincipalKindSchema = z.enum(MLIN_PRINCIPAL_KINDS);
export type MlinPrincipalKind = z.infer<typeof mlinPrincipalKindSchema>;

const safeRefSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);
const safeDeviceIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);

/** 项目或会话结构化引用（严禁裸文件路径、盘符、斜杠或上级目录遍历）。 */
export const mlinTargetRefSchema = z.string().regex(/^(?:prj|ses)_[a-f0-9]{12}$/);
export type MlinTargetRef = z.infer<typeof mlinTargetRefSchema>;

/** 调用主体上下文（严禁携带路径、凭据、正文或客户端自报权限等级）。 */
export const mlinPrincipalSchema = z.object({
  kind: mlinPrincipalKindSchema,
  deviceId: safeDeviceIdSchema.optional(),
  sessionRef: safeRefSchema.optional(),
  issuedAt: z.number().int().nonnegative().optional(),
}).strict();
export type MlinPrincipal = z.infer<typeof mlinPrincipalSchema>;

/** Mlin 协调层唯一允许注册的窄工具白名单。 */
export const MLIN_COORDINATION_TOOLS = [
  "mlin_projects",
  "mlin_sessions",
  "mlin_progress",
  "mlin_excerpt",
  "mlin_model_options",
  "mlin_propose_settings",
  "mlin_operation_status",
] as const;

export const mlinCoordinationToolSchema = z.enum(MLIN_COORDINATION_TOOLS);
export type MlinCoordinationToolName = z.infer<typeof mlinCoordinationToolSchema>;

/** P2 已接通授权控制的只读工具集合。 */
export const MLIN_P2_READONLY_TOOLS = [
  "mlin_projects",
  "mlin_sessions",
  "mlin_progress",
  "mlin_excerpt",
  "mlin_operation_status",
] as const;

/** P3 仍严格关闭的设置/模型提案工具集合。 */
export const MLIN_P3_CLOSED_TOOLS = [
  "mlin_model_options",
  "mlin_propose_settings",
] as const;

const MLIN_COORDINATION_TOOL_SET: ReadonlySet<string> = new Set(MLIN_COORDINATION_TOOLS);

/** 判断工具名是否严格属于 Mlin 窄白名单（区分大小写、拒绝前后空白与原型键）。 */
export function isMlinCoordinationToolName(name: string): name is MlinCoordinationToolName {
  return typeof name === "string" && MLIN_COORDINATION_TOOL_SET.has(name);
}

/** 显式列举 Mlin 绝不允许注册或放行的危险/普通项目工具名（供策略与测试双重校验）。 */
export const MLIN_FORBIDDEN_TOOLS = [
  "grant",
  "approve",
  "setPermission",
  "set_permission",
  "bash",
  "powershell",
  "read",
  "write",
  "edit",
  "grep",
  "find",
  "ls",
  "stop_shell",
  "task",
  "agent_template",
  "stop_agent",
  "list_agents",
  "read_agent_log",
  "computer",
  "skill",
  "manage_skill",
  "install_dependency",
  "environment",
  "memory",
  "experience",
  "other_sessions",
  "todo_write",
  "user_todo",
  "image_generation",
] as const;

/** P2 只读授权能力粒度（只读许可绝不等同于写权限）。 */
export const MLIN_READ_CAPABILITIES = [
  "catalog",
  "sessions",
  "progress",
  "excerpt",
] as const;

export const mlinReadCapabilitySchema = z.enum(MLIN_READ_CAPABILITIES);
export type MlinReadCapability = z.infer<typeof mlinReadCapabilitySchema>;

/** 授权状态。 */
export const mlinGrantStatusSchema = z.enum(["active", "revoked", "expired"]);
export type MlinGrantStatus = z.infer<typeof mlinGrantStatusSchema>;

/** 持久化只读授权记录（严禁保存项目真实路径、会话正文或凭据）。 */
export const mlinReadGrantSchema = z.object({
  id: safeRefSchema,
  revision: z.number().int().min(1),
  capability: mlinReadCapabilitySchema,
  principalKind: mlinPrincipalKindSchema,
  deviceId: safeDeviceIdSchema.optional(),
  projectRef: z.union([z.literal("*"), safeRefSchema]),
  sessionRef: safeRefSchema.optional(),
  includeArchived: z.boolean(),
  includeTitles: z.boolean(),
  maxMessages: z.number().int().min(1).max(8),
  maxChars: z.number().int().min(100).max(4000),
  generation: z.number().int().min(1),
  status: mlinGrantStatusSchema,
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  revokedAt: z.number().int().nonnegative().optional(),
}).strict();
export type MlinReadGrant = z.infer<typeof mlinReadGrantSchema>;

/** 独立窗创建只读授权的请求载荷。 */
export const mlinCreateGrantInputSchema = z.object({
  capability: mlinReadCapabilitySchema,
  principalKind: mlinPrincipalKindSchema.default("desktop-tab"),
  deviceId: safeDeviceIdSchema.optional(),
  projectRef: z.union([z.literal("*"), safeRefSchema]),
  sessionRef: safeRefSchema.optional(),
  includeArchived: z.boolean().default(false),
  includeTitles: z.boolean().default(false),
  maxMessages: z.number().int().min(1).max(8).default(4),
  maxChars: z.number().int().min(100).max(4000).default(2000),
  ttlMinutes: z.number().int().min(1).max(1440).default(30),
}).strict();
export type MlinCreateGrantInput = z.infer<typeof mlinCreateGrantInputSchema>;

/** 独立窗撤销单条授权的请求载荷。 */
export const mlinRevokeGrantInputSchema = z.object({
  id: safeRefSchema,
}).strict();
export type MlinRevokeGrantInput = z.infer<typeof mlinRevokeGrantInputSchema>;

/** 审批作用域分类（只描述能力域，绝不承载正文、路径或命令）。 */
export const mlinScopeKindSchema = z.enum([
  "projects",
  "sessions",
  "progress",
  "excerpt",
  "model",
  "settings",
  "status",
]);
export type MlinScopeKind = z.infer<typeof mlinScopeKindSchema>;

/** 审批状态枚举。 */
export const mlinApprovalStatusSchema = z.enum([
  "pending",
  "approved",
  "denied",
  "revoked",
  "expired",
]);
export type MlinApprovalStatus = z.infer<typeof mlinApprovalStatusSchema>;

/** 独立窗管理员可执行的状态决策。 */
export const mlinApprovalDecisionSchema = z.enum([
  "approve",
  "deny",
  "revoke",
]);
export type MlinApprovalDecision = z.infer<typeof mlinApprovalDecisionSchema>;

/** 脱敏审批请求记录（禁止包含正文、命令、凭据、绝对路径或异常堆栈）。 */
export const mlinApprovalRequestSchema = z.object({
  id: safeRefSchema,
  revision: z.number().int().min(1),
  tool: mlinCoordinationToolSchema,
  scopeKind: mlinScopeKindSchema,
  targetRef: safeRefSchema,
  requestedBy: mlinPrincipalKindSchema,
  status: mlinApprovalStatusSchema,
  generation: z.number().int().min(1),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  decidedAt: z.number().int().nonnegative().optional(),
}).strict();
export type MlinApprovalRequest = z.infer<typeof mlinApprovalRequestSchema>;

/** 独立窗提交审批决定的请求载荷。 */
export const mlinApprovalDecideInputSchema = z.object({
  id: safeRefSchema,
  revision: z.number().int().min(1),
  decision: mlinApprovalDecisionSchema,
}).strict();
export type MlinApprovalDecideInput = z.infer<typeof mlinApprovalDecideInputSchema>;

/** 脱敏撤销记录。 */
export const mlinRevocationRecordSchema = z.object({
  id: safeRefSchema,
  generation: z.number().int().min(1),
  scope: z.enum(["all", "tool", "approval", "grant"]),
  targetRef: safeRefSchema.optional(),
  revokedAt: z.number().int().nonnegative(),
  reasonCode: z.enum(["manual_revoke", "revoke_all", "policy_reset", "expired"]),
}).strict();
export type MlinRevocationRecord = z.infer<typeof mlinRevocationRecordSchema>;

/** 最小审计结果枚举。 */
export const mlinAuditOutcomeSchema = z.enum([
  "allowed",
  "denied",
  "revoked",
  "unavailable",
]);
export type MlinAuditOutcome = z.infer<typeof mlinAuditOutcomeSchema>;

/** 最小审计动作枚举。 */
export const mlinAuditActionSchema = z.enum([
  "tool_call",
  "read_query",
  "approval_request",
  "approval_decide",
  "grant_create",
  "grant_revoke",
  "revoke",
  "revoke_all",
  "policy_check",
  "settings_preview",
  "settings_queued",
  "settings_apply",
  "settings_result",
]);
export type MlinAuditAction = z.infer<typeof mlinAuditActionSchema>;

/** 最小审计原因码（杜绝任意自由文本进入审计库）。 */
export const mlinAuditReasonCodeSchema = z.enum([
  "ok",
  "p1_not_enabled",
  "p3_not_enabled",
  "invalid_principal",
  "privileged_window_required",
  "self_approval_denied",
  "tool_not_allowed",
  "forged_param",
  "bare_path_denied",
  "ambiguous_target",
  "scope_denied",
  "grant_revoked",
  "grant_expired",
  "audit_unavailable",
  "read_failed",
  "invalid_state",
  "stale_revision",
  "not_found",
  "manual_revoke",
  "revoke_all",
  "denied_by_user",
  "approved_skeleton",
  "grant_created",
  "grant_revoked_manual",
]);
export type MlinAuditReasonCode = z.infer<typeof mlinAuditReasonCodeSchema>;

/** 最小审计日志条目（严格固定字段，不含正文、命令、凭据、路径或原始异常）。 */
export const mlinAuditEntrySchema = z.object({
  id: z.number().int().min(1),
  at: z.number().int().nonnegative(),
  action: mlinAuditActionSchema,
  outcome: mlinAuditOutcomeSchema,
  principalKind: mlinPrincipalKindSchema,
  tool: mlinCoordinationToolSchema.optional(),
  targetRef: safeRefSchema.optional(),
  reasonCode: mlinAuditReasonCodeSchema,
  generation: z.number().int().min(1),
}).strict();
export type MlinAuditEntry = z.infer<typeof mlinAuditEntrySchema>;

/** 共享主窗标签可读取的脱敏摘要（严禁携带请求 ID、目标引用或审计明细）。 */
export const mlinCoordinationSummarySchema = z.object({
  phase: z.enum(["p1-skeleton", "p2-readonly"]),
  available: z.boolean(),
  readonlyAvailable: z.boolean(),
  writeAvailable: z.literal(false),
  generation: z.number().int().min(1),
  pendingCount: z.number().int().nonnegative(),
  activeGrantCount: z.number().int().nonnegative(),
  auditWritable: z.boolean(),
}).strict();
export type MlinCoordinationSummary = z.infer<typeof mlinCoordinationSummarySchema>;

/** 独立窗可读取的项目选项（脱敏：不含真实磁盘绝对路径）。 */
export const mlinGrantableProjectSchema = z.object({
  projectRef: safeRefSchema,
  displayName: z.string().min(1).max(160),
}).strict();
export type MlinGrantableProject = z.infer<typeof mlinGrantableProjectSchema>;

/** 独立窗可读取的协调管理快照。 */
export const mlinCoordinationSnapshotSchema = z.object({
  phase: z.enum(["p1-skeleton", "p2-readonly"]),
  available: z.boolean(),
  readonlyAvailable: z.boolean(),
  writeAvailable: z.literal(false),
  generation: z.number().int().min(1),
  pendingCount: z.number().int().nonnegative(),
  activeGrantCount: z.number().int().nonnegative(),
  auditWritable: z.boolean(),
  auditCount: z.number().int().nonnegative(),
  grants: z.array(mlinReadGrantSchema),
  approvals: z.array(mlinApprovalRequestSchema),
  revocations: z.array(mlinRevocationRecordSchema),
}).strict();
export type MlinCoordinationSnapshot = z.infer<typeof mlinCoordinationSnapshotSchema>;

// ── P2 只读投影输出契约 ─────────────────────────────────

export interface MlinProjectSummary {
  projectRef: string;
  displayName: string;
  alias: string;
  status: string;
}

export interface MlinProjectsResult {
  status: "ok" | "ambiguous" | "denied";
  items: MlinProjectSummary[];
  candidates?: Array<{ projectRef: string; displayName: string }>;
  truncated: boolean;
  observedAt: number;
  generation: number;
}

export type MlinSessionActivityState =
  | "running"
  | "waiting_user"
  | "waiting_approval"
  | "compacting"
  | "interrupted"
  | "failed"
  | "idle"
  | "unknown";

export type MlinTerminalOutcome = "completed" | "cancelled" | "failed" | "unknown";

export interface MlinSessionSummaryItem {
  sessionRef: string;
  displayName: string;
  updatedAt: number;
  state: MlinSessionActivityState;
  pinned: boolean;
  archived: boolean;
}

export interface MlinSessionsSummaryResult {
  status: "ok" | "denied" | "incomplete";
  projectRef: string;
  displayName: string;
  scope: "full" | "partial";
  complete: boolean;
  unarchivedCount: number;
  runningCount: number;
  waitingCount: number;
  /** 仅当授权显式允许 `includeArchived: true` 时返回，杜绝差值泄露。 */
  archivedCount?: number;
  items: MlinSessionSummaryItem[];
  truncated: boolean;
  observedAt: number;
  snapshotVersion: string;
}

export interface MlinTestEvidence {
  status: "passed" | "failed" | "cancelled" | "unverified";
  source: "structured_receipt" | "none";
  observedAt?: number;
}

export interface MlinProgressResult {
  status: "ok" | "denied" | "unverified";
  projectRef: string;
  sessionRef: string;
  displayName: string;
  activityState: MlinSessionActivityState;
  terminalOutcome: MlinTerminalOutcome;
  /** 只输出会话清单已核对项数，绝不推算百分比。 */
  todos: { completed: number; total: number; verified: boolean } | null;
  testEvidence: MlinTestEvidence;
  /** 明确区分模型自述与可信结构化测试回执。 */
  assistantClaim: "mentions_passed" | "none";
  observedAt: number;
  snapshotVersion: string;
}

export interface MlinExcerptEntry {
  role: "user" | "assistant";
  text: string;
  timestamp: number;
}

export interface MlinExcerptResult {
  status: "ok" | "denied" | "incomplete";
  projectRef: string;
  sessionRef: string;
  displayName: string;
  entries: MlinExcerptEntry[];
  truncated: boolean;
  complete: boolean;
  observedAt: number;
  snapshotVersion: string;
}

/** Mlin 展示层唯一允许透出的流式条目类型。 */
export const MLIN_VISIBLE_ENTRY_KINDS = [
  "text",
  "error",
  "user_message",
] as const;

export const mlinVisibleEntryKindSchema = z.enum(MLIN_VISIBLE_ENTRY_KINDS);
export type MlinVisibleEntryKind = z.infer<typeof mlinVisibleEntryKindSchema>;

/** Mlin 展示层必须彻底剥离的技术条目类型。 */
export const MLIN_STRIPPED_ENTRY_KINDS = [
  "thinking",
  "tool_use",
  "tool_result",
  "tool_output",
  "model_change",
  "system",
  "exit",
] as const;

export const mlinStrippedEntryKindSchema = z.enum(MLIN_STRIPPED_ENTRY_KINDS);
export type MlinStrippedEntryKind = z.infer<typeof mlinStrippedEntryKindSchema>;

/** Mlin 展示层白名单事件载荷类型（供主/渲染边界契约复用）。 */
export const mlinPresentationEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("user_message"),
    text: z.string(),
    timestamp: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    kind: z.literal("text"),
    text: z.string(),
    timestamp: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    kind: z.literal("status"),
    label: z.string().max(120),
    timestamp: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    kind: z.literal("result"),
    text: z.string(),
    timestamp: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    kind: z.literal("error"),
    message: z.string().max(400),
    actionable: z.boolean(),
    timestamp: z.number().int().nonnegative(),
  }).strict(),
]);
export type MlinPresentationEvent = z.infer<typeof mlinPresentationEventSchema>;
