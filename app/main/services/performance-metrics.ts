import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { classifyApiError } from "../../shared/api-errors";
import type { ContextProjectionStats, LastModelRequest } from "../../shared/context-composition";
import { emHome } from "../utils/paths";

// Never pass an error, tool arguments, model message, or environment to the writer.
const codes = [
  "TOOL_ARGUMENT_INVALID", "TOOL_UNAVAILABLE_IN_MODE", "PERMISSION_DENIED", "REVIEW_TIMEOUT",
  "REVIEW_PARSE_ERROR", "REVIEW_UNAVAILABLE", "SHELL_SYNTAX_ERROR", "PROCESS_SPAWN_FAILED",
  "PROCESS_EXIT_NONZERO", "PROCESS_TIMEOUT", "PROCESS_ABORTED", "POWERSHELL_ERROR",
  "SANDBOX_PREPARE_FAILED", "EDIT_MATCH_FAILED", "MODEL_RATE_LIMIT", "MODEL_REQUEST_TIMEOUT",
  "MODEL_REQUEST_FAILED", "MODEL_EMPTY_REPLY", "MODEL_REQUEST_ABORTED", "TOOL_EXECUTION_FAILED",
] as const;
export type MetricErrorCode = typeof codes[number];
export const elapsed = (start: number) => performance.now() - start;
export const opaqueId = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 32);

export function modelError(error: unknown, aborted = false, status?: number): MetricErrorCode {
  const code = classifyApiError(error).code;
  if (aborted || code === "stopped") return "MODEL_REQUEST_ABORTED";
  if (code === "empty_reply") return "MODEL_EMPTY_REPLY";
  if (status === 429 || code === "rate_limit") return "MODEL_RATE_LIMIT";
  if (status === 408 || code === "timeout") return "MODEL_REQUEST_TIMEOUT";
  return "MODEL_REQUEST_FAILED";
}

export function toolError(error: unknown, aborted = false): MetricErrorCode {
  if (aborted) return "PROCESS_ABORTED";
  const message = (error instanceof Error ? error.message : typeof error === "string" ? error : "").slice(0, 8192);
  if (/没有注册|unknown tool|tool [^\r\n]+ not found|tool (?:is )?(?:not available|disabled)|仅在完全访问模式/i.test(message)) return "TOOL_UNAVAILABLE_IN_MODE";
  if (/validation failed|invalid (?:tool )?arguments|arguments may be truncated|invalid json|invalid parameters|missing required|请提供 command/i.test(message)) return "TOOL_ARGUMENT_INVALID";
  if (/could not find (?:the )?exact text|^could not find edits\[\d+\] in |old text (?:was )?not found|no changes made|匹配失败/i.test(message)) return "EDIT_MATCH_FAILED";
  if (/^Operation aborted\b/i.test(message)) return "PROCESS_ABORTED";
  if (/^Tool execution was blocked\b|^操作被阻止|^操作被拒绝/i.test(message)) return "PERMISSION_DENIED";
  if (/ParserError|syntax error|UnexpectedToken/i.test(message)) return "SHELL_SYNTAX_ERROR";
  return "TOOL_EXECUTION_FAILED";
}

export interface MetricIds { sessionId?: string; turnId?: string; requestId?: string; toolCallId?: string }
export interface TurnMetrics extends MetricIds {
  started: number;
  memoryLoadMs: number | null;
  contextTransformMs?: number;
  projection?: ContextProjectionStats;
  reportRequest?: (stats: LastModelRequest) => void;
  toolRequests: Map<string, string | undefined>;
  toolReviews: Map<string, { reviewMs: number; errorCode?: MetricErrorCode }>;
  wrappedTools: Set<string>;
}

export function createTurnMetrics(sessionId: string): TurnMetrics {
  return { sessionId: sessionId ? opaqueId(sessionId) : undefined, turnId: randomUUID(),
    started: performance.now(), memoryLoadMs: null, toolRequests: new Map(), toolReviews: new Map(), wrappedTools: new Set() };
}

export function toolIds(turn: TurnMetrics | undefined, toolCallId: string): MetricIds {
  return { sessionId: turn?.sessionId, turnId: turn?.turnId,
    requestId: turn?.toolRequests.has(toolCallId) ? turn.toolRequests.get(toolCallId) : turn?.requestId,
    toolCallId: opaqueId(toolCallId) };
}

export interface ToolMetrics {
  ids: MetricIds;
  startedAt: number;
  background?: boolean;
  errorCode?: MetricErrorCode;
  permissionCheckMs?: number;
  reviewMs?: number;
  environmentBuildMs?: number;
  sandboxPrepareMs?: number;
  spawnMs?: number;
  firstOutputMs?: number;
  executionMs?: number;
  totalMs?: number;
  stdoutBytes?: number;
  stderrBytes?: number;
  exitCode?: number | null;
  timedOut?: boolean;
  truncated?: boolean;
}
export const activeToolMetrics = new AsyncLocalStorage<ToolMetrics>();

export function measure<T>(target: ToolMetrics | undefined, field: "environmentBuildMs" | "sandboxPrepareMs", run: () => T): T {
  if (!target) return run();
  const started = performance.now();
  try { return run(); } finally { target[field] = (target[field] ?? 0) + elapsed(started); }
}

export async function measureSandbox<T>(target: ToolMetrics | undefined, run: () => Promise<T>, includesSpawn = false): Promise<T> {
  if (!target) return run();
  const started = performance.now();
  try { return await run(); }
  finally { target.sandboxPrepareMs = (target.sandboxPrepareMs ?? 0) + Math.max(0, elapsed(started) - (includesSpawn ? target.spawnMs ?? 0 : 0)); }
}

const fields = {
  model_attempt_metrics: ["attempt", "connectMs", "sendStartMs", "bodySentMs", "wireHeadersMs", "headersMs", "requestBytes", "uncompressedBytes",
    "firstTokenMs", "maxIdleMs", "totalMs", "httpStatus", "outputTokens", "reasoningTokens"],
  model_request_metrics: ["queueMs", "contextBuildMs", "memoryLoadMs", "firstTokenMs", "generationMs", "tokensPerSecond",
    "inputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens", "retryCount", "contextWindow",
    "foldedImages", "foldedToolResults", "toolBytesSaved"],
  tool_execution_metrics: ["permissionCheckMs", "reviewMs", "environmentBuildMs", "sandboxPrepareMs", "spawnMs", "firstOutputMs",
    "executionMs", "totalMs", "stdoutBytes", "stderrBytes", "exitCode", "timedOut", "truncated"],
  renderer_metrics: ["streamEventsPerSecond", "ipcBytesPerSecond", "markdownParseMs", "reactCommitMs", "paintLagMs", "longTaskCount"],
  review_metrics: ["ms", "shared"],
} as const;
type MetricEvent = keyof typeof fields;
const idFields = ["sessionId", "turnId", "requestId", "toolCallId", "reviewId"] as const;

export function metricRecord(event: MetricEvent, input: Record<string, unknown>) {
  const out: Record<string, unknown> = { event, at: Date.now() };
  for (const field of idFields) {
    const value = input[field];
    if (typeof value === "string" && /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.test(value)) out[field] = value;
  }
  for (const field of fields[event]) {
    const value = input[field];
    out[field] = typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER
      ? Math.round(value * 1000) / 1000 : typeof value === "boolean" && ["timedOut", "truncated", "shared"].includes(field) ? value : null;
  }
  if (codes.includes(input.errorCode as MetricErrorCode)) out.errorCode = input.errorCode;
  if (event === "model_attempt_metrics" && ["connect", "headers", "firstOutput", "idle", "budget"].includes(input.timeoutStage as string)) {
    out.timeoutStage = input.timeoutStage;
  }
  if (event === "model_attempt_metrics") {
    if (["direct", "proxy", "custom"].includes(input.route as string)) out.route = input.route;
    if (input.requestEncoding === "gzip" || input.requestEncoding === "zstd") out.requestEncoding = input.requestEncoding;
    if (typeof input.localEndpoint === "boolean") out.localEndpoint = input.localEndpoint;
    if (typeof input.interrupted === "boolean") out.interrupted = input.interrupted;
    if (["tlsReset", "reset", "dns", "refused", "tls", "offline"].includes(input.transportFailure as string)) {
      out.transportFailure = input.transportFailure;
    }
  }
  if (event === "review_metrics" && ["allow", "deny", "unparsed", "timeout", "failed"].includes(input.outcome as string)) out.outcome = input.outcome;
  return out;
}

// Bounded async spool; an unwritable or stalled filesystem cannot block a turn.
const lines: { file: string; line: string }[] = [];
let writing = false;
let pendingWrite: Promise<void> | undefined;
async function drain() {
  writing = true;
  try {
    while (lines.length) {
      const { file, line } = lines.shift()!;
      let batch = line;
      while (lines[0]?.file === file) batch += lines.shift()!.line;
      try {
        const dir = path.dirname(file);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        if (!(await lstat(dir)).isDirectory()) continue;
        const info = await lstat(file).catch(error => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw error;
        });
        if (info && (!info.isFile() || info.nlink !== 1)) continue;
        if (path.basename(file) !== "history.jsonl" && (info?.size ?? 0) >= 16 * 1024 * 1024) continue;
        await appendFile(file, batch, { mode: 0o600 });
      } catch { /* Best effort, with no raw error or path emitted. */ }
    }
  } finally { writing = false; }
}

export async function flushMetrics(): Promise<void> {
  while (writing) await pendingWrite;
}

export function writeMetric(event: MetricEvent, input: Record<string, unknown>): void {
  try {
    // Test fixtures opt in with their own temporary data directory.
    if (process.env.VITEST && !process.env.MOMENTUM_HOME) return;
    if (lines.length >= 256) return;
    const file = event === "review_metrics" ? path.join(emHome(), "auto-review", "history.jsonl")
      : path.join(emHome(), "metrics", new Date().toISOString().slice(0, 10) + ".jsonl");
    lines.push({ file, line: JSON.stringify(metricRecord(event, input)) + "\n" });
    if (!writing) pendingWrite = drain().catch(() => {});
  } catch { /* Telemetry cannot alter tool, review, or model outcomes. */ }
}
