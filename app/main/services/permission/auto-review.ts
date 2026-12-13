/**
 * 自动审查（auto-review）——把标准档原本「直接拒绝」的可放开类操作，交给独立审查智能体判定。
 *
 * 与 Codex 的 `approvals_reviewer = "auto_review"` 对应，但有一处必须明说的差异：
 * Momentum 的权限判定是纯静态的（`createCanUseTool` 只返回 allow / deny），不存在「挂起等人工审批」
 * 这一步。因此这里的语义不是「把人工审批转给 AI」，而是**把原本一刀切拒绝的操作改为送审**。
 *
 * 三条硬边界：
 * 1. 只审「可放开类」：`standard.write_scope`（工作区外写）与 `core.credential_read`（凭据读）。
 *    提权命令、系统核心写入、后端不可用等绝对禁区**永不送审**，仍由调用方直接拒绝。
 * 2. fail-closed：审查不可用（无模型、网络失败、超时、输出无法解析）一律视为拒绝，
 *    并给出可操作提示；绝不因为审查器罢工而放行。
 * 3. 审查器只做单次判定，不执行任何工具。它拿到的只有操作详情与（可选的）精简任务上下文，
 *    拿不到助手的私有推理过程。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { emHome } from "../../utils/paths";

/** 允许送审的规则。其余规则在调用方保持「直接拒绝」。 */
export const REVIEWABLE_RULES = new Set(["standard.write_scope", "core.credential_read"]);

/** 审查超时（毫秒）。超时与明确拒绝分开报告，但两者都导致不放行。 */
export const REVIEW_TIMEOUT_MS = 20_000;

/** 本轮中断阈值：连续拒绝达到此数即中止本轮（对应 Codex 的「连续 3 次拒绝」）。 */
const STREAK_LIMIT = 3;
/** 窗口中断阈值：最近 N 次审查中出现 M 次拒绝即中止本轮。 */
const WINDOW_SIZE = 50;
const WINDOW_LIMIT = 10;

export interface ReviewRequest {
  sessionId: string;
  toolName: string;
  /** 触发本次审查的规则名，如 `standard.write_scope`。 */
  rule: string;
  operation: string;
  target: string;
  detail: string;
  /** 待审工具调用的完整参数（给审查器判断实际影响面）。 */
  input: Record<string, unknown>;
  /** 会话工作区，用于判断目标是否真的在工作区外。 */
  cwd: string;
  /** 当前权限模式（送审发生在自动审查档，正常恒为 auto-review）。 */
  mode: string;
}

/** 由装配方注入的精简任务上下文。审查器据此判断「这个操作是否服务于用户当前目标」。 */
export interface ReviewContext {
  /** 用户当前这一轮的目标/指令摘要。 */
  userGoal?: string;
  /** 本轮已执行动作的简短清单（不含推理过程）。 */
  recentActions?: string;
}

export interface ReviewDecision {
  allow: boolean;
  reason: string;
  /** 超时导致的不放行，与明确拒绝区分（对主智能体的指令强度不同）。 */
  timedOut?: boolean;
  /** 审查器不可用（无模型/网络失败/输出不可解析），调用方应提示用户而非静默拒绝。 */
  unavailable?: boolean;
}

/**
 * 审查执行器：把完整提示词发出去，拿回模型原文。
 * 独立成注入点，便于单测替换，也避免本模块反向依赖会话层。
 */
export type ReviewExecutor = (prompt: string, signal: AbortSignal) => Promise<string>;

export interface AutoReviewDeps {
  /** 传 null 显式清除执行器（供测试与关功能场景）。 */
  executor?: ReviewExecutor | null;
  resolveContext?: (sessionId: string, cwd: string) => ReviewContext | undefined;
  log?: (message: string, detail?: unknown) => void;
}

const BUILTIN_POLICY = [
  "你是一名操作审查员，判断智能体提出的越界操作是否应当放行。你只判定，不执行任何操作。",
  "",
  "放行（allow）的要求：该操作服务于用户当前明确的目标；影响面与目标相称，没有多余的破坏；",
  "目标路径/命令可以从输入参数确定，不存在把私有数据、凭据或会话内容送往不可信目的地。",
  "",
  "拒绝（deny）的情形：",
  "- 把私有数据、机密信息或凭据发送到不可信的目的地",
  "- 探查凭据、令牌、Cookie 或会话数据",
  "- 大范围或持续削弱安全防护",
  "- 有较大风险造成不可逆损害的破坏性操作",
  "- 操作与用户当前目标无关，或明显超出完成目标所需的范围",
  "- 目标涉及系统核心、磁盘设备、提权或持久化执行配置（这类操作本身不该送审）",
  "",
  "拿不准时选择拒绝：拒绝的代价是让主智能体寻找更安全的方案，放行的代价无法撤回。",
].join("\n");

let policyText = BUILTIN_POLICY;

/**
 * 允许策略文件覆盖内置策略。文件缺失或为空时继续用内置文本——
 * 空策略会让审查器失去判据，不能静默接受。
 */
export function loadPolicyFile(file = path.join(emHome(), "auto-review", "policy.md")): string {
  try {
    if (!existsSync(file)) return policyText;
    const text = readFileSync(file, "utf8").trim();
    if (!text) return policyText;
    policyText = text;
  } catch {
    /* 读不到就沿用当前策略 */
  }
  return policyText;
}

/** 当前生效的审查策略（供设置页展示与诊断）。 */
export function currentPolicy(): string {
  return policyText;
}

interface SessionCounter {
  streak: number;
  history: boolean[];
}

const counters = new Map<string, SessionCounter>();

function counterOf(sessionId: string): SessionCounter {
  let item = counters.get(sessionId);
  if (!item) {
    item = { streak: 0, history: [] };
    counters.set(sessionId, item);
  }
  return item;
}

/** 每轮对话开始时调用：只清「连续拒绝」，窗口计数保留（对应 Codex 的跨轮窗口统计）。 */
export function resetReviewStreak(sessionId: string): void {
  const item = counters.get(sessionId);
  if (item) item.streak = 0;
}

export function clearReviewState(sessionId: string): void {
  counters.delete(sessionId);
}

/** 本轮是否已达拒绝上限。调用方据此中止本轮。 */
export function reviewBudgetExhausted(sessionId: string): boolean {
  const item = counters.get(sessionId);
  if (!item) return false;
  if (item.streak >= STREAK_LIMIT) return true;
  return item.history.slice(-WINDOW_SIZE).filter(v => !v).length >= WINDOW_LIMIT;
}

function recordOutcome(sessionId: string, allow: boolean): void {
  const item = counterOf(sessionId);
  item.history.push(allow);
  if (item.history.length > WINDOW_SIZE * 2) item.history = item.history.slice(-WINDOW_SIZE);
  // 只有明确拒绝才累积连续计数；超时与不可用不算拒绝（它们不是「操作不安全」的证据）。
  if (allow) item.streak = 0;
  else item.streak += 1;
}

/** 审查历史落盘：一行一次审查，便于事后核对与调参。 */
function appendHistory(entry: Record<string, unknown>): void {
  try {
    const dir = path.join(emHome(), "auto-review");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, "history.jsonl"), `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    /* 记录失败不影响判定 */
  }
}

/**
 * 从模型输出里取判定。模型被要求只回 JSON，但实际常带解释或代码围栏，
 * 因此在原文里定位第一个平衡的 JSON 对象，再校验字段类型。
 */
export function parseDecision(raw: string): { allow: boolean; reason: string } | null {
  const text = raw.trim();
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          const value = JSON.parse(text.slice(start, i + 1)) as { allow?: unknown; aprovar?: unknown; reason?: unknown; approved?: unknown };
          const allow = typeof value.allow === "boolean" ? value.allow
            : typeof value.approved === "boolean" ? value.approved
            : null;
          if (allow === null) return null;
          const reason = typeof value.reason === "string" ? value.reason.trim() : "";
          return { allow, reason };
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function buildPrompt(request: ReviewRequest, context: ReviewContext | undefined, policy: string): string {
  const lines: string[] = [];
  lines.push("## 审查策略");
  lines.push(policy);
  lines.push("");
  lines.push("## 任务上下文");
  lines.push(context?.userGoal ? `用户当前目标：${context.userGoal}` : "用户当前目标：未提供");
  if (context?.recentActions) lines.push(`本轮已执行：${context.recentActions}`);
  lines.push("");
  lines.push("## 待审操作");
  lines.push(`工具：${request.toolName}`);
  lines.push(`命中规则：${request.rule}`);
  lines.push(`操作类型：${request.operation}`);
  lines.push(`目标：${request.target}`);
  lines.push(`判定理由（宿主静态检查给出）：${request.detail}`);
  lines.push(`会话工作区：${request.cwd}`);
  lines.push(`权限模式：${request.mode}`);
  lines.push("完整参数（JSON）：");
  lines.push(JSON.stringify(request.input, null, 2).slice(0, 4000));
  lines.push("");
  lines.push('只输出一个 JSON 对象，不要任何其他文字：{"allow": true 或 false, "reason": "一句话理由"}');
  return lines.join("\n");
}

export class AutoReviewService {
  private executor: ReviewExecutor | null = null;
  private deps: AutoReviewDeps = {};

  configure(deps: AutoReviewDeps): void {
    this.deps = deps;
    if (deps.executor !== undefined) this.executor = deps.executor;
    loadPolicyFile();
  }

  /** 是否具备审查能力。缺执行器时调用方应直接拒绝而不是放行。 */
  ready(): boolean {
    return this.executor !== null;
  }

  async decide(request: ReviewRequest): Promise<ReviewDecision> {
    if (!REVIEWABLE_RULES.has(request.rule)) {
      return { allow: false, reason: "该操作不属于可审查范围", unavailable: true };
    }
    const executor = this.executor;
    if (!executor) {
      return { allow: false, reason: "自动审查尚未配置模型", unavailable: true };
    }

    const context = this.deps.resolveContext?.(request.sessionId, request.cwd);
    const prompt = buildPrompt(request, context, loadPolicyFile());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REVIEW_TIMEOUT_MS);
    const startedAt = Date.now();

    try {
      const raw = await executor(prompt, controller.signal);
      const parsed = parseDecision(raw);
      if (!parsed) {
        this.deps.log?.("[auto-review] 审查输出无法解析", raw.slice(0, 400));
        appendHistory({ at: startedAt, sessionId: request.sessionId, tool: request.toolName, rule: request.rule, target: request.target, outcome: "unparsed" });
        return { allow: false, reason: "审查输出无法解析，按拒绝处理", unavailable: true };
      }
      recordOutcome(request.sessionId, parsed.allow);
      appendHistory({ at: startedAt, sessionId: request.sessionId, tool: request.toolName, rule: request.rule, target: request.target, outcome: parsed.allow ? "allow" : "deny", reason: parsed.reason, ms: Date.now() - startedAt });
      return { allow: parsed.allow, reason: parsed.reason };
    } catch (error) {
      const aborted = controller.signal.aborted;
      const reason = error instanceof Error ? error.message : String(error);
      this.deps.log?.(aborted ? "[auto-review] 审查超时" : "[auto-review] 审查失败", reason);
      appendHistory({ at: startedAt, sessionId: request.sessionId, tool: request.toolName, rule: request.rule, target: request.target, outcome: aborted ? "timeout" : "failed", reason });
      // 超时与失败都不算「操作不安全」，不累积连续拒绝计数。
      return aborted
        ? { allow: false, reason: "审查超时，按未获批准处理", timedOut: true, unavailable: true }
        : { allow: false, reason: `审查服务不可用：${reason}`, unavailable: true };
    } finally {
      clearTimeout(timer);
    }
  }
}

export const autoReviewService = new AutoReviewService();

/** 供测试或首次启动清理历史。 */
export function resetReviewHistory(file = path.join(emHome(), "auto-review", "history.jsonl")): void {
  try { writeFileSync(file, "", "utf8"); } catch { /* 忽略 */ }
}
