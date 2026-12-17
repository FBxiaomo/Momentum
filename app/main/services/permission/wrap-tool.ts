import path from "node:path";
import {markProjectRuleChanged} from "../project-rule-files";
import { permissionErrorText } from "../../../shared/tool-presentation";
import { observeToolFileChanges } from "../turn-file-changes";
/**
 * wrapToolWithPermission — 在每个工具 execute 前做权限拦截
 *
 * 移植自 Proma pi-agent-adapter.ts:721-755
 */

import type { PermissionResult } from "./agent-permission-service";
import { requestScope } from "../request-scheduler";
import { activeToolMetrics, elapsed, toolError, toolIds, writeMetric, type ToolMetrics } from "../performance-metrics";

/** 宿主内部执行策略。Symbol 不会出现在工具 schema，也不能由模型参数伪造。 */
export const EXECUTION_POLICY = Symbol("momentum.executionPolicy");
// Keep the live guard in the host. ExecutionContext itself crosses the Windows IPC boundary.
export const EXECUTION_START_CHECK = Symbol("momentum.executionStartCheck");

export interface ToolWrapOptions {
  changeOwner?: string;
  canUseTool?: (
    toolName: string,
    input: Record<string, unknown>,
    options: { signal: AbortSignal; toolUseID: string; displayName?: string; description?: string },
  ) => Promise<PermissionResult>;
}

function displayToolName(name: string, input: Record<string, unknown>): string {
  if (name === "Bash") {
    const cmd = typeof input.command === "string" ? input.command : "?";
    return cmd.length > 40 ? `Bash(${cmd.slice(0, 40)}…)` : `Bash(${cmd})`;
  }
  if (name === "write" || name === "Write") {
    const fp = typeof input.file_path === "string" ? input.file_path : "?";
    return `Write(${fp})`;
  }
  if (name.startsWith("mcp__")) {
    return name.replace(/^mcp__/, "").split("__").join(" / ");
  }
  return name;
}

export function wrapToolWithPermission<T extends { name: string; label?: string; description?: string; execute: (...args: any[]) => any }>(
  definition: T,
  options: ToolWrapOptions,
): T {
  const { canUseTool } = options;
  if (!canUseTool) return definition;

  const originalExecute = definition.execute as (...args: any[]) => any;

  async function execute(toolCallId: string, params: any, signal: any, onUpdate: any, ctx: any, metrics: ToolMetrics) {
      const rawInput = params as Record<string, unknown>;
      const checkAt = performance.now();
      const previousReviewMs = metrics.reviewMs ?? 0;
      const permission = await canUseTool!(
        definition.name,
        rawInput,
        {
          signal: signal ?? new AbortController().signal,
          toolUseID: toolCallId,
          displayName: displayToolName(definition.name, rawInput),
          description: definition.description,
        },
      ).finally(() => {
        const reviewMs = (metrics.reviewMs ?? 0) - previousReviewMs;
        metrics.permissionCheckMs = Math.max(0, elapsed(checkAt) - reviewMs - (metrics.environmentBuildMs ?? 0));
      });
      if (permission.behavior === "deny") {
        metrics.errorCode ??= signal?.aborted ? "PROCESS_ABORTED" : "PERMISSION_DENIED";
        throw new Error(permission.block ? permissionErrorText(permission.block, permission.message) : permission.message || "操作被拒绝");
      }
      // updatedInput 只承载工具参数修订；运行策略用不可枚举 Symbol 单独传递，模型 schema 不可伪造。
      const updated = (permission as { updatedInput?: Record<string, unknown> }).updatedInput;
      const finalParams = updated ? { ...rawInput, ...updated } : params;
      if (permission.behavior === "allow" && permission.executionPolicy) {
        Object.defineProperty(finalParams, EXECUTION_POLICY, {
          value: permission.executionPolicy,
          enumerable: false,
          configurable: false,
        });
        Object.defineProperty(finalParams, EXECUTION_START_CHECK, { value: permission.assertExecutionCanStart });
      }
      const cwd = permission.executionPolicy?.workspaceRealPath ?? ctx?.cwd;
      let finishChange: ReturnType<typeof observeToolFileChanges>;
      if (typeof cwd === "string") {
        try {
          finishChange = observeToolFileChanges(ctx?.sessionManager?.getSessionId?.(), options.changeOwner, cwd, definition.name, finalParams);
        } catch (error) {
          console.warn("[turn-file-changes] 无法开始记录工具写入", error);
        }
      }
      let result;
      let succeeded = false;
      const executionAt = performance.now();
      try {
        result = await originalExecute.call(definition, toolCallId, finalParams, signal, onUpdate, ctx);
        succeeded = !result?.isError && !signal?.aborted;
        if (!succeeded) metrics.errorCode ??= toolError(result?.content?.[0]?.text, signal?.aborted);
      } finally {
        metrics.executionMs ??= elapsed(executionAt);
        try { finishChange?.(succeeded); }
        catch (error) { console.warn("[turn-file-changes] 无法记录工具写入", error); }
      }
      if(["write","edit","read"].includes(definition.name.toLowerCase())&&!result?.isError){
        const file=finalParams.path ?? finalParams.file_path;
        if(typeof file==="string"&&(path.isAbsolute(file)||typeof cwd==="string"))markProjectRuleChanged(path.resolve(typeof cwd==="string"?cwd:".",file));
      }
      return result;
  }
  return {
    ...definition,
    async execute(toolCallId: string, params: any, signal: any, onUpdate: any, ctx: any) {
      const turn = requestScope.getStore()?.metrics;
      turn?.wrappedTools.add(toolCallId);
      const start = performance.now();
      const metrics: ToolMetrics = { ids: toolIds(turn, toolCallId), startedAt: start, ...turn?.toolReviews.get(toolCallId) };
      try {
        return await activeToolMetrics.run(metrics, () => execute(toolCallId, params, signal, onUpdate, ctx, metrics));
      } catch (error) {
        metrics.errorCode ??= toolError(error, signal?.aborted);
        throw error;
      } finally {
        if (!metrics.background) writeMetric("tool_execution_metrics", { ...metrics, ...metrics.ids, totalMs: elapsed(start) });
      }
    },
  };
}
