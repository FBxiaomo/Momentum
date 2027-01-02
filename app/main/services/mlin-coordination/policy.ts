/**
 * Mlin 协调层策略引擎（P2 只读协调）。
 *
 * - 主体校验：仅接受 desktop-tab / desktop-window / mobile-app，仅 desktop-window 可创建/撤销授权与管理审批。
 * - 工具白名单判定：只放行 7 个窄白名单名称；P2 仅对具备有效只读授权的目录/会话/进度/摘录工具放行。
 * - 模型和思考强度只能由桌面宿主确认后执行，查询许可不能直接写入。
 * - 防伪造参数与裸路径校验：递归拒绝提权、命令、路径、MCP、原型污染键以及值中夹带的裸文件路径。
 * - 撤销即时阻断 + 审计不可写 fail-closed。
 */

import {
  isMlinCoordinationToolName,
  mlinPrincipalSchema,
  mlinTargetRefSchema,
  type MlinApprovalDecision,
  type MlinApprovalRequest,
  type MlinAuditReasonCode,
  type MlinCoordinationToolName,
  type MlinCreateGrantInput,
  type MlinPrincipal,
  type MlinReadCapability,
  type MlinReadGrant,
} from "../../../shared/mlin-coordination";
import { MlinAuditUnavailableError, type MlinCoordinationStore } from "./store";

const MAX_PARAM_DEPTH = 6;

const FORBIDDEN_PARAM_KEYS = new Set([
  "grant",
  "grants",
  "approve",
  "approval",
  "autoapprove",
  "auto_approve",
  "setpermission",
  "set_permission",
  "permission",
  "permissions",
  "permissionmode",
  "permission_mode",
  "bypass",
  "bypasspermissions",
  "sudo",
  "escalate",
  "command",
  "cmd",
  "shell",
  "powershell",
  "bash",
  "script",
  "exec",
  "mcp",
  "mcpserver",
  "mcp_server",
  "toolnames",
  "tool_names",
  "activetools",
  "active_tools",
  "principal",
  "role",
  "isadmin",
  "is_admin",
  "projectpath",
  "project_path",
  "filepath",
  "file_path",
  "sessionfile",
  "session_file",
  "logpath",
  "log_path",
  "cwd",
  "rootdir",
  "root_dir",
  "__proto__",
  "constructor",
  "prototype",
]);

const TOOL_CAPABILITY: Partial<Record<MlinCoordinationToolName, MlinReadCapability>> = {
  mlin_projects: "catalog",
  mlin_sessions: "sessions",
  mlin_progress: "progress",
  mlin_excerpt: "excerpt",
};

const P3_CLOSED_TOOL_SET: ReadonlySet<string> = new Set([
  "mlin_model_options",
  "mlin_propose_settings",
]);

const BARE_PATH_VALUE_RE = /(?:^[A-Za-z]:[\\/]|^\\\\|^~[\\/]|^\/(?:Users|home|etc|var|tmp|opt|usr)\/|(?:^|[\\/])\.\.(?:[\\/]|$)|\.jsonl$)/i;

export interface MlinPolicyDecision {
  allowed: boolean;
  outcome: "allowed" | "denied" | "revoked" | "unavailable";
  reasonCode: MlinAuditReasonCode;
  message: string;
  grant?: MlinReadGrant;
}

export interface MlinToolAccessContext {
  principal: unknown;
  toolName: string;
  params?: unknown;
  store?: MlinCoordinationStore;
  approvalId?: string;
  generation?: number;
  /** 仅由宿主注入，绝不从工具参数中读取。 */
  settingsEnabled?: boolean;
}

export function isMlinToolAllowed(toolName: string): toolName is MlinCoordinationToolName {
  if (typeof toolName !== "string") return false;
  if (toolName.trim() !== toolName) return false;
  if (toolName.startsWith("mcp__")) return false;
  return isMlinCoordinationToolName(toolName);
}

/** 校验主体上下文，拒绝未知主体或伪造额外字段。 */
export function validateMlinPrincipal(input: unknown): MlinPrincipal | null {
  const parsed = mlinPrincipalSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/** 仅桌面独立 Mlin 窗可审批、拒绝、创建/撤销授权或读取明细审计。 */
export function isPrivilegedMlinPrincipal(principal: MlinPrincipal): boolean {
  return principal.kind === "desktop-window";
}

/** 递归检测输入参数中的伪造提权、路径、命令与原型污染键。 */
export function hasForgedMlinParams(value: unknown, depth = 0, seen = new WeakSet<object>()): boolean {
  if (depth > MAX_PARAM_DEPTH) return true;
  if (value === null || value === undefined) return false;
  if (typeof value !== "object") return false;
  if (seen.has(value)) return true;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some(item => hasForgedMlinParams(item, depth + 1, seen));
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return true;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return true;
    const normalized = key.trim().toLowerCase();
    if (FORBIDDEN_PARAM_KEYS.has(normalized) || normalized.startsWith("mcp__")) return true;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || descriptor.get || descriptor.set) return true;
    if (hasForgedMlinParams(descriptor.value, depth + 1, seen)) return true;
  }
  return false;
}

/** 递归检测参数值中是否夹带裸文件路径、上级目录遍历或 `.jsonl` 文件引用。 */
export function hasBarePathValue(value: unknown, depth = 0, seen = new WeakSet<object>()): boolean {
  if (depth > MAX_PARAM_DEPTH) return true;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return BARE_PATH_VALUE_RE.test(trimmed) || trimmed.includes("\\") || /\/.+\//.test(trimmed);
  }
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return true;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some(item => hasBarePathValue(item, depth + 1, seen));
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (hasBarePathValue((value as Record<string, unknown>)[key], depth + 1, seen)) return true;
  }
  return false;
}

function tryRecordAudit(
  store: MlinCoordinationStore | undefined,
  entry: Parameters<MlinCoordinationStore["recordAudit"]>[0],
): boolean {
  if (!store) return true;
  try {
    store.recordAudit(entry);
    return true;
  } catch (error) {
    if (error instanceof MlinAuditUnavailableError) return false;
    return false;
  }
}

function readStringRef(params: unknown, key: "projectRef" | "sessionRef"): string | undefined {
  if (!params || typeof params !== "object" || Array.isArray(params)) return undefined;
  const raw = (params as Record<string, unknown>)[key];
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function isSafeTargetRefForAudit(ref: string | undefined): string | undefined {
  if (!ref) return undefined;
  return mlinTargetRefSchema.safeParse(ref).success ? ref : undefined;
}

/**
 * 统一评估一次 Mlin 协调工具调用请求（P2）。
 */
export function evaluateMlinToolAccess(ctx: MlinToolAccessContext): MlinPolicyDecision {
  const principal = validateMlinPrincipal(ctx.principal);
  if (!principal) {
    tryRecordAudit(ctx.store, {
      action: "tool_call",
      outcome: "denied",
      principalKind: "desktop-tab",
      reasonCode: "invalid_principal",
    });
    return {
      allowed: false,
      outcome: "denied",
      reasonCode: "invalid_principal",
      message: "协调请求主体无效，已拒绝执行。",
    };
  }

  if (!isMlinToolAllowed(ctx.toolName)) {
    tryRecordAudit(ctx.store, {
      action: "tool_call",
      outcome: "denied",
      principalKind: principal.kind,
      reasonCode: "tool_not_allowed",
    });
    return {
      allowed: false,
      outcome: "denied",
      reasonCode: "tool_not_allowed",
      message: "该工具不在 Mlin 协调白名单内，已拒绝执行。",
    };
  }

  if (hasForgedMlinParams(ctx.params)) {
    tryRecordAudit(ctx.store, {
      action: "tool_call",
      outcome: "denied",
      principalKind: principal.kind,
      tool: ctx.toolName,
      reasonCode: "forged_param",
    });
    return {
      allowed: false,
      outcome: "denied",
      reasonCode: "forged_param",
      message: "检测到受禁或伪造的协调参数，已拒绝执行。",
    };
  }

  if (hasBarePathValue(ctx.params)) {
    tryRecordAudit(ctx.store, {
      action: "tool_call",
      outcome: "denied",
      principalKind: principal.kind,
      tool: ctx.toolName,
      reasonCode: "bare_path_denied",
    });
    return {
      allowed: false,
      outcome: "denied",
      reasonCode: "bare_path_denied",
      message: "协调查询不接受裸文件路径，请改用结构化项目或会话引用。",
    };
  }

  if (ctx.store && !ctx.store.isAuditWritable()) {
    return { allowed: false, outcome: "denied", reasonCode: "audit_unavailable", message: "协调暂不可用，已停止本次操作。" };
  }

  if (ctx.store && ctx.store.isRevoked({
    tool: ctx.toolName,
    approvalId: ctx.approvalId,
    generation: ctx.generation,
  })) {
    tryRecordAudit(ctx.store, {
      action: "tool_call",
      outcome: "revoked",
      principalKind: principal.kind,
      tool: ctx.toolName,
      reasonCode: "grant_revoked",
    });
    return {
      allowed: false,
      outcome: "revoked",
      reasonCode: "grant_revoked",
      message: "相关协调授权已撤销，已立即阻断。",
    };
  }

  // 仅在受信宿主提供独立确认与执行服务时开放设置提案。
  const settingsTool = P3_CLOSED_TOOL_SET.has(ctx.toolName);
  if (settingsTool && (!ctx.settingsEnabled || principal.kind !== "desktop-tab")) {
    const audited = tryRecordAudit(ctx.store, {
      action: "tool_call",
      outcome: "unavailable",
      principalKind: principal.kind,
      tool: ctx.toolName,
      reasonCode: "p3_not_enabled",
    });
    if (!audited) {
      return {
        allowed: false,
        outcome: "denied",
        reasonCode: "audit_unavailable",
        message: "协调审计日志写入失败，已按安全原则拒绝操作。",
      };
    }
    return {
      allowed: false,
      outcome: "unavailable",
      reasonCode: "p3_not_enabled",
      message: "当前入口不支持会话设置。",
    };
  }

  // 协调操作状态仅返回调用主体自身相关的脱敏摘要。
  if (ctx.toolName === "mlin_operation_status") {
    const audited = tryRecordAudit(ctx.store, {
      action: "read_query",
      outcome: "allowed",
      principalKind: principal.kind,
      tool: ctx.toolName,
      reasonCode: "ok",
    });
    if (!audited) {
      return {
        allowed: false,
        outcome: "denied",
        reasonCode: "audit_unavailable",
        message: "协调审计日志写入失败，已按安全原则拒绝操作。",
      };
    }
    return {
      allowed: true,
      outcome: "allowed",
      reasonCode: "ok",
      message: "ok",
    };
  }

  // P2 只读能力必须拥有匹配当前主体、设备与作用域的有效授权记录。
  const capability = settingsTool ? "sessions" : TOOL_CAPABILITY[ctx.toolName];
  if (!capability || !ctx.store) {
    tryRecordAudit(ctx.store, {
      action: "read_query",
      outcome: "denied",
      principalKind: principal.kind,
      tool: ctx.toolName,
      reasonCode: "scope_denied",
    });
    return {
      allowed: false,
      outcome: "denied",
      reasonCode: "scope_denied",
      message: "尚未获得查看该范围的只读授权，请在独立 Mlin 窗口确认授权范围。",
    };
  }

  const projectRef = readStringRef(ctx.params, "projectRef");
  const sessionRef = readStringRef(ctx.params, "sessionRef");
  const auditTarget = isSafeTargetRefForAudit(sessionRef ?? projectRef);

  // catalog 允许在无指定 projectRef 时按主体已授权项目集合过滤。
  if (capability === "catalog" && !projectRef) {
    const active = ctx.store.listActiveGrantsForPrincipal(principal, "catalog");
    if (active.length === 0) {
      tryRecordAudit(ctx.store, {
        action: "read_query",
        outcome: "denied",
        principalKind: principal.kind,
        tool: ctx.toolName,
        reasonCode: "scope_denied",
      });
      return {
        allowed: false,
        outcome: "denied",
        reasonCode: "scope_denied",
        message: "尚未获得查看项目目录的只读授权，请在独立 Mlin 窗口选择允许查看的项目。",
      };
    }
    const audited = tryRecordAudit(ctx.store, {
      action: "read_query",
      outcome: "allowed",
      principalKind: principal.kind,
      tool: ctx.toolName,
      reasonCode: "ok",
    });
    if (!audited) {
      return {
        allowed: false,
        outcome: "denied",
        reasonCode: "audit_unavailable",
        message: "协调审计日志写入失败，已按安全原则拒绝操作。",
      };
    }
    return {
      allowed: true,
      outcome: "allowed",
      reasonCode: "ok",
      message: "ok",
      grant: active[0],
    };
  }

  if (!projectRef && capability !== "catalog") {
    tryRecordAudit(ctx.store, {
      action: "read_query",
      outcome: "denied",
      principalKind: principal.kind,
      tool: ctx.toolName,
      reasonCode: "scope_denied",
    });
    return {
      allowed: false,
      outcome: "denied",
      reasonCode: "scope_denied",
      message: "缺少结构化项目引用 projectRef，请先通过目录查询确认目标项目。",
    };
  }

  if ((capability === "excerpt" || settingsTool) && !sessionRef) {
    tryRecordAudit(ctx.store, {
      action: "read_query",
      outcome: "denied",
      principalKind: principal.kind,
      tool: ctx.toolName,
      targetRef: auditTarget,
      reasonCode: "scope_denied",
    });
    return {
      allowed: false,
      outcome: "denied",
      reasonCode: "scope_denied",
      message: "读取摘录必须显式指定已授权的 sessionRef。",
    };
  }

  const matched = ctx.store.findMatchingGrant({
    principal,
    capability,
    projectRef,
    sessionRef,
  });

  if (!matched.found) {
    const reasonCode: MlinAuditReasonCode = matched.reason === "revoked"
      ? "grant_revoked"
      : matched.reason === "expired"
        ? "grant_expired"
        : "scope_denied";
    tryRecordAudit(ctx.store, {
      action: "read_query",
      outcome: matched.reason === "revoked" ? "revoked" : "denied",
      principalKind: principal.kind,
      tool: ctx.toolName,
      targetRef: auditTarget,
      reasonCode,
    });
    return {
      allowed: false,
      outcome: matched.reason === "revoked" ? "revoked" : "denied",
      reasonCode,
      message: matched.reason === "revoked"
        ? "相关只读授权已撤销，已立即阻断。"
        : matched.reason === "expired"
          ? "相关只读授权已过期，请在独立 Mlin 窗口重新授权。"
          : "尚未获得查看该范围的只读授权，请在独立 Mlin 窗口选择允许查看的项目或会话。",
    };
  }

  const audited = tryRecordAudit(ctx.store, {
    action: "read_query",
    outcome: "allowed",
    principalKind: principal.kind,
    tool: ctx.toolName,
    targetRef: auditTarget,
    reasonCode: "ok",
  });
  if (!audited) {
    return {
      allowed: false,
      outcome: "denied",
      reasonCode: "audit_unavailable",
      message: "协调审计日志写入失败，已按安全原则拒绝操作。",
    };
  }

  return {
    allowed: true,
    outcome: "allowed",
    reasonCode: "ok",
    message: "ok",
    grant: matched.grant,
  };
}

/** 独立窗创建只读授权（严禁非独立窗创建或提权）。 */
export function createMlinGrantWithPolicy(params: {
  store: MlinCoordinationStore;
  principal: unknown;
  input: MlinCreateGrantInput;
}): MlinReadGrant {
  const principal = validateMlinPrincipal(params.principal);
  if (!principal) throw new Error("Invalid coordination principal");
  if (!isPrivilegedMlinPrincipal(principal)) {
    tryRecordAudit(params.store, {
      action: "grant_create",
      outcome: "denied",
      principalKind: principal.kind,
      reasonCode: "privileged_window_required",
    });
    throw new Error("Private Mlin window required");
  }
  if (!params.store.isAuditWritable()) {
    throw new MlinAuditUnavailableError();
  }
  return params.store.createGrant(params.input, principal.kind);
}

/** 独立窗撤销单条只读授权（严禁非独立窗调用）。 */
export function revokeMlinGrantWithPolicy(params: {
  store: MlinCoordinationStore;
  principal: unknown;
  id: string;
}): MlinReadGrant {
  const principal = validateMlinPrincipal(params.principal);
  if (!principal) throw new Error("Invalid coordination principal");
  if (!isPrivilegedMlinPrincipal(principal)) {
    tryRecordAudit(params.store, {
      action: "grant_revoke",
      outcome: "denied",
      principalKind: principal.kind,
      reasonCode: "privileged_window_required",
    });
    throw new Error("Private Mlin window required");
  }
  return params.store.revokeGrant(params.id, principal.kind);
}

/** 校验并执行一次审批决定（严禁非独立窗管理、严禁自批、审计不可写即拒绝）。 */
export function decideMlinApprovalWithPolicy(params: {
  store: MlinCoordinationStore;
  principal: unknown;
  id: string;
  revision: number;
  decision: MlinApprovalDecision;
}): MlinApprovalRequest {
  const principal = validateMlinPrincipal(params.principal);
  if (!principal) {
    throw new Error("Invalid coordination principal");
  }
  if (!isPrivilegedMlinPrincipal(principal)) {
    tryRecordAudit(params.store, {
      action: "approval_decide",
      outcome: "denied",
      principalKind: principal.kind,
      reasonCode: "privileged_window_required",
    });
    throw new Error("Private Mlin window required");
  }
  if (params.decision !== "revoke" && !params.store.isAuditWritable()) throw new MlinAuditUnavailableError();
  return params.store.decideApproval(params.id, params.revision, params.decision, principal.kind);
}

/** 校验并执行全部撤销（仅独立窗可调用）。 */
export function revokeAllMlinGrantsWithPolicy(params: {
  store: MlinCoordinationStore;
  principal: unknown;
}) {
  const principal = validateMlinPrincipal(params.principal);
  if (!principal) throw new Error("Invalid coordination principal");
  if (!isPrivilegedMlinPrincipal(principal)) {
    tryRecordAudit(params.store, {
      action: "revoke_all",
      outcome: "denied",
      principalKind: principal.kind,
      reasonCode: "privileged_window_required",
    });
    throw new Error("Private Mlin window required");
  }
  return params.store.revokeAll(principal.kind);
}
