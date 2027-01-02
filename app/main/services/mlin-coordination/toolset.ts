/**
 * Mlin 隔离工具集工厂（P2 只读协调）。
 *
 * 复用 Pi `ToolDefinition` 契约，仅注册 7 个窄白名单工具：
 * - P2 已开放（需独立窗显式只读授权）：mlin_projects / mlin_sessions / mlin_progress / mlin_excerpt / mlin_operation_status
 * - P3 仍严格关闭：mlin_model_options / mlin_propose_settings
 *
 * 彻底剔除 coding / shell / computer / MCP / 扩展 / skills / other_sessions / 全局记忆写入。
 * 每次查询执行前与异步结果返回前均复核授权代次与有效期，防撤销竞态。
 */

import { randomUUID } from "node:crypto";
import { validSettingsParams, type MlinSettingsCoordinator } from "./settings";
import { getDefineToolFn, type ToolDefinition } from "../pi-sdk";
import type { CanUseToolOptions, PermissionResult } from "../permission/agent-permission-service";
import type {
  MlinAuditOutcome,
  MlinAuditReasonCode,
  MlinCoordinationToolName,
  MlinExcerptResult,
  MlinPrincipal,
  MlinProgressResult,
  MlinProjectsResult,
  MlinSessionsSummaryResult,
} from "../../../shared/mlin-coordination";
import { evaluateMlinToolAccess, isMlinToolAllowed } from "./policy";
import type { MlinCoordinationProjection } from "./projection";
import type { MlinCoordinationStore } from "./store";

type MlinOperationStatusData = {
  phase: "p2-readonly";
  writeAvailable: false;
  generation: number;
  activeGrantCount: number;
};

type MlinToolDetails = {
  available: boolean;
  outcome: MlinAuditOutcome;
  reasonCode: MlinAuditReasonCode;
  data?:
    | MlinOperationStatusData
    | MlinProjectsResult
    | MlinSessionsSummaryResult
    | MlinProgressResult
    | MlinExcerptResult;
};

type MlinToolResult = {
  content: Array<{ type: "text"; text: string }>;
  details: MlinToolDetails;
};

export interface MlinCoordinationToolsetOptions {
  /** 主体上下文解析器（缺省按主窗标签 `desktop-tab` 最小权限处理；聊天模型绝不拿 `desktop-window`）。 */
  getPrincipal?: () => MlinPrincipal;
  /** 协调授权与审计存储。 */
  store?: MlinCoordinationStore;
  /** 无副作用只读投影服务。 */
  projection?: MlinCoordinationProjection;
  settings?: MlinSettingsCoordinator;
  isCurrent?: () => boolean;
}

interface MlinSkeletonToolSpec {
  name: MlinCoordinationToolName;
  label: string;
  description: string;
  promptSnippet: string;
  properties: Record<string, { type: "string" | "number"; description: string }>;
}

const MLIN_TOOL_SPECS: readonly MlinSkeletonToolSpec[] = [
  {
    name: "mlin_projects",
    label: "已授权项目目录",
    description: "仅在已授权范围内按别名或名称查询项目摘要与结构化 projectRef；同名歧义会返回已授权候选，绝不泄露未授权项目。",
    promptSnippet: "查询已授权项目目录（只读）",
    properties: {
      query: { type: "string", description: "可选项目名称或别名筛选词（禁止传文件路径）" },
      projectRef: { type: "string", description: "可选结构化项目引用 prj_..." },
    },
  },
  {
    name: "mlin_sessions",
    label: "会话列表与统计",
    description: "按结构化 projectRef 查询已授权项目的会话数、标题（需单独标题许可）、更新时间与运行态；绝不触发补名或磁盘写回。",
    promptSnippet: "查询已授权项目会话统计（只读）",
    properties: {
      projectRef: { type: "string", description: "结构化项目引用 prj_..." },
      query: { type: "string", description: "可选筛选词" },
      mode: { type: "string", description: "可选 summary 或 list" },
    },
  },
  {
    name: "mlin_progress",
    label: "会话进度与证据",
    description: "按结构化 projectRef 与 sessionRef 查询活动状态、可靠终态、清单项数及可信测试回执；严禁猜测百分比或将助手文本当作测试通过。",
    promptSnippet: "查询已授权会话进度与证据（只读）",
    properties: {
      projectRef: { type: "string", description: "结构化项目引用 prj_..." },
      sessionRef: { type: "string", description: "结构化会话引用 ses_..." },
    },
  },
  {
    name: "mlin_excerpt",
    label: "受限会话摘录",
    description: "仅在获得明确单会话摘录授权时，返回有数量和长度上限的脱敏纯文本摘录；剔除工具、思考、凭据与路径。",
    promptSnippet: "读取受限脱敏会话摘录（只读）",
    properties: {
      projectRef: { type: "string", description: "结构化项目引用 prj_..." },
      sessionRef: { type: "string", description: "结构化会话引用 ses_..." },
      maxMessages: { type: "number", description: "可选条数上限（不超过授权上限）" },
      maxChars: { type: "number", description: "可选总字数上限（不超过授权上限）" },
    },
  },
  {
    name: "mlin_model_options",
    label: "查看会话模型",
    description: "仅在用户明确要求查看或修改指定会话模型时，申请查看可选模型和实际支持档位。",
    promptSnippet: "经电脑确认后查看指定会话模型选项",
    properties: {
      projectRef: { type: "string", description: "已授权项目引用" },
      sessionRef: { type: "string", description: "已选中的会话引用" },
    },
  },
  {
    name: "mlin_propose_settings",
    label: "提议修改会话设置",
    description: "向用户提出单个会话的模型和档位变更。需要独立确认。pending 仅表示已排队，不能声称已生效。",
    promptSnippet: "按精确选项提案，费用和跨供应商路由必须经用户确认",
    properties: {
      projectRef: { type: "string", description: "同一项目引用" },
      sessionRef: { type: "string", description: "同一会话引用" },
      optionRef: { type: "string", description: "本次模型查询返回的临时选项引用" },
      thinkingLevel: { type: "string", description: "所选模型实际支持且用户指定的档位" },
    },
  },
  {
    name: "mlin_operation_status",
    label: "协调状态查询",
    description: "仅返回调用主体自身相关的当前授权代次与有效只读授权数量，不泄露未授权项目或他端数据。",
    promptSnippet: "查看当前授权状态或本会话的设置回执",
    properties: { operation: { type: "string", description: "可选的本次设置操作号" } },
  },
] as const;

export function getMlinSkeletonToolSpecs(): readonly MlinSkeletonToolSpec[] {
  return MLIN_TOOL_SPECS;
}

function asOptionalString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asOptionalNumber(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key];
  return typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : undefined;
}

/** 创建 Mlin 隔离工具集（仅 7 个窄白名单工具，经 Pi `defineTool` 封装）。 */
export async function createMlinCoordinationToolset(
  options: MlinCoordinationToolsetOptions = {},
): Promise<ToolDefinition[]> {
  const defineTool = await getDefineToolFn();
  const resolvePrincipal: () => MlinPrincipal = options.getPrincipal ?? (() => ({ kind: "desktop-tab" as const }));

  const owner = randomUUID();
  return MLIN_TOOL_SPECS.map(spec => defineTool({
    name: spec.name,
    label: spec.label,
    description: spec.description,
    promptSnippet: spec.promptSnippet,
    promptGuidelines: [
      "仅基于工具返回的结构化事实回答；无授权时引导用户在独立 Mlin 窗口授权，绝不猜测项目数量、进度百分比或测试是否通过。",
      options.settings ? "模型改动先查询再提案。只有 applied 表示读回成功。只报告结果，不输出内部引用、工具过程或日志。" : "当前不支持调整设置。",
    ],
    parameters: {
      type: "object" as const,
      properties: spec.properties,
      additionalProperties: false,
    },
    async execute(_toolCallId: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<MlinToolResult> {
      const principal = resolvePrincipal();
      const blocked = (message: string): MlinToolResult => ({ content: [{ type: "text", text: message }],
        details: { available: false, outcome: "denied", reasonCode: "invalid_state" } });
      if (signal?.aborted || options.isCurrent?.() === false) return blocked("当前请求已经失效。");
      const decision = evaluateMlinToolAccess({
        principal,
        toolName: spec.name,
        settingsEnabled: !!options.settings,
        params,
        store: options.store,
      });
      if (!decision.allowed) {
        return {
          content: [{ type: "text" as const, text: decision.message }],
          details: {
            available: decision.outcome !== "unavailable",
            outcome: decision.outcome,
            reasonCode: decision.reasonCode,
          },
        };
      }

      if (spec.name === "mlin_model_options" || spec.name === "mlin_propose_settings") {
        if (!options.settings || !decision.grant || !validSettingsParams(spec.name, params)) return blocked("请选择明确的会话、模型和档位。");
        try {
          const result = spec.name === "mlin_model_options"
            ? await options.settings.options(params, decision.grant, owner, signal)
            : await options.settings.propose(params, decision.grant, owner, signal);
          if (signal?.aborted || options.isCurrent?.() === false || !options.store?.isGrantStillValid(decision.grant.id))
            return blocked("未能核对，请查看目标会话。");
          return { content: [{ type: "text", text: JSON.stringify(result) }],
            details: { available: true, outcome: result.state === "denied" ? "denied" : "allowed", reasonCode: result.state === "denied" ? "denied_by_user" : "ok" } };
        } catch { return blocked("设置未获确认，请先核对目标会话、授权和可用档位。"); }
      }
      if (spec.name === "mlin_operation_status") {
        if (typeof params.operation === "string" && options.settings) {
          const status = options.settings.status(params.operation, owner);
          return { content: [{ type: "text", text: JSON.stringify(status) }], details: { available: true, outcome: "allowed", reasonCode: "ok" } };
        }
        const activeGrants = options.store ? options.store.listActiveGrantsForPrincipal(principal) : [];
        const summary = {
          phase: "p2-readonly" as const,
          writeAvailable: false as const,
          generation: options.store?.getGeneration() ?? 1,
          activeGrantCount: activeGrants.length,
        };
        return {
          content: [{ type: "text" as const, text: JSON.stringify(summary) }],
          details: { available: true, outcome: "allowed", reasonCode: "ok", data: summary },
        };
      }

      if (!options.projection || !options.store || !decision.grant) {
        return {
          content: [{ type: "text" as const, text: "协调只读投影服务暂不可用。" }],
          details: { available: false, outcome: "unavailable", reasonCode: "read_failed" },
        };
      }

      const grant = decision.grant;
      const store = options.store;
      const stillAuthorized = () => {
        const current = resolvePrincipal();
        if (signal?.aborted || options.isCurrent?.() === false || current.kind !== principal.kind || current.deviceId !== principal.deviceId ||
            current.sessionRef !== principal.sessionRef || current.issuedAt !== principal.issuedAt ||
            !store.isGrantStillValid(grant.id) || store.isRevoked({ tool: spec.name })) return false;
        try {
          store.recordAudit({ action: "read_query", outcome: "allowed", principalKind: principal.kind,
            tool: spec.name, reasonCode: "ok", ...(grant.projectRef !== "*" ? { targetRef: grant.projectRef } : {}) });
          return true;
        } catch { return false; }
      };

      if (spec.name === "mlin_projects") {
        const activeCatalogGrants = options.store.listActiveGrantsForPrincipal(principal, "catalog");
        const hasWildcard = activeCatalogGrants.some(g => g.projectRef === "*");
        const authorizedRefs = hasWildcard
          ? "*" as const
          : new Set(activeCatalogGrants.map(g => g.projectRef));
        const result = options.projection.listProjects({
          authorizedProjectRefs: authorizedRefs,
          query: asOptionalString(params, "query") ?? asOptionalString(params, "projectRef"),
          generation: options.store.getGeneration(),
        });
        if (!stillAuthorized() || activeCatalogGrants.some(g => !store.isGrantStillValid(g.id))) {
          return { content: [{ type: "text", text: "本次查询未获确认，结果已丢弃。" }],
            details: { available: false, outcome: "revoked", reasonCode: "grant_revoked" } };
        }
        if (result.status === "ambiguous") {
          options.store.recordAudit({
            action: "read_query",
            outcome: "denied",
            principalKind: principal.kind,
            tool: "mlin_projects",
            reasonCode: "ambiguous_target",
          });
        }
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
          details: {
            available: true,
            outcome: result.status === "ambiguous" ? "denied" : "allowed",
            reasonCode: result.status === "ambiguous" ? "ambiguous_target" : "ok",
            data: result,
          },
        };
      }

      const projectRef = asOptionalString(params, "projectRef");
      if (!projectRef) {
        return {
          content: [{ type: "text" as const, text: "缺少结构化 projectRef。" }],
          details: { available: true, outcome: "denied", reasonCode: "scope_denied" },
        };
      }

      if (spec.name === "mlin_sessions") {
        const rawMode = asOptionalString(params, "mode");
        const mode = rawMode === "summary" || rawMode === "list" ? rawMode : "summary";
        const result = await options.projection.listSessions({
          projectRef,
          grant,
          query: asOptionalString(params, "query"),
          mode,
        });
        // 异步结果返回前再次复核授权未撤销、未过期（防竞态）。
        if (!stillAuthorized()) {
          return {
            content: [{ type: "text" as const, text: "本次查询未获确认，结果已丢弃。" }],
            details: { available: true, outcome: "revoked", reasonCode: "grant_revoked" },
          };
        }
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
          details: {
            available: true,
            outcome: result.status === "denied" ? "denied" : "allowed",
            reasonCode: result.status === "ok" ? "ok" : result.status === "denied" ? "scope_denied" : "read_failed",
            data: result,
          },
        };
      }

      const sessionRef = asOptionalString(params, "sessionRef");
      if (!sessionRef) {
        return {
          content: [{ type: "text" as const, text: "缺少结构化 sessionRef。" }],
          details: { available: true, outcome: "denied", reasonCode: "scope_denied" },
        };
      }

      if (spec.name === "mlin_progress") {
        const result = await options.projection.getProgress({ projectRef, sessionRef, grant });
        if (!stillAuthorized()) {
          return {
            content: [{ type: "text" as const, text: "本次查询未获确认，结果已丢弃。" }],
            details: { available: true, outcome: "revoked", reasonCode: "grant_revoked" },
          };
        }
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
          details: {
            available: true,
            outcome: result.status === "denied" ? "denied" : "allowed",
            reasonCode: result.status === "ok" ? "ok" : result.status === "denied" ? "scope_denied" : "read_failed",
            data: result,
          },
        };
      }

      // mlin_excerpt
      const result = await options.projection.getExcerpt({
        projectRef,
        sessionRef,
        grant,
        maxMessages: asOptionalNumber(params, "maxMessages"),
        maxChars: asOptionalNumber(params, "maxChars"),
      });
      if (!stillAuthorized()) {
        return {
          content: [{ type: "text" as const, text: "本次摘录未获确认，结果已丢弃。" }],
          details: { available: true, outcome: "revoked", reasonCode: "grant_revoked" },
        };
      }
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        details: {
          available: true,
          outcome: result.status === "denied" ? "denied" : "allowed",
          reasonCode: result.status === "ok" ? "ok" : result.status === "denied" ? "scope_denied" : "read_failed",
          data: result,
        },
      };
    },
  }));
}

/** 创建 Mlin 权限回调：拒绝未授权、伪造、已撤销和审计不可写请求。 */
export function createMlinIsolatedCanUseTool(
  options: MlinCoordinationToolsetOptions = {},
): (toolName: string, input: Record<string, unknown>, toolOpts: CanUseToolOptions) => Promise<PermissionResult> {
  const resolvePrincipal: () => MlinPrincipal = options.getPrincipal ?? (() => ({ kind: "desktop-tab" as const }));

  return async (toolName: string, input: Record<string, unknown>): Promise<PermissionResult> => {
    if (options.isCurrent?.() === false || !isMlinToolAllowed(toolName)) {
      return { behavior: "deny", message: "Mlin 隔离会话禁止调用该工具。" };
    }
    const decision = evaluateMlinToolAccess({
      principal: resolvePrincipal(),
      toolName,
      settingsEnabled: !!options.settings,
      params: input,
      store: options.store,
    });
    if (decision.allowed) {
      return { behavior: "allow" };
    }
    return { behavior: "deny", message: decision.message };
  };
}
