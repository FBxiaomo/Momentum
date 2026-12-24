import { uiText } from "../lib/i18n";
import type { StatusSignal } from "../stores/status-store";
import type { ChatMessage } from "./chat-utils";
import { knowledgeToolLabel, toolActivity, type ToolAction } from "./tool-activity";

const latestSignal = (signals: readonly StatusSignal[] | undefined, id: string): StatusSignal | undefined =>
  (signals ?? []).reduce<StatusSignal | undefined>(
    (last, signal) => signal.id === id && (!last || signal.seq > last.seq) ? signal : last, undefined);

/** 本轮（最后一次真实用户消息之后）是否已有助手输出；对齐 Kimi 的 requesting/working 切换判据。 */
export function turnHasOutput(messages: readonly ChatMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === "user" && !msg.customType) break;
    if (msg.role !== "ai" || msg.customType) continue;
    if (msg.text?.trim()) return true;
    if (msg.entries?.some(entry =>
      entry.kind === "thinking" || entry.kind === "tool_use" ||
      (entry.kind === "text" && typeof entry.text === "string" && entry.text.trim().length > 0))) return true;
  }
  return false;
}

/**
 * 底部 xMo 状态标签（对齐 Kimi Code WorkingIndicator）：
 * - 空闲 / 压缩中 / 用户停止：不显示标签，只保留头像；
 * - 默认界面：停止中 / 重试中沿用对应状态信号文案；运行中已有输出显示「工作中…」，尚未输出显示「请求中…」；
 * - 实验室新版页面：与上方状态栏分工，状态栏展示命令、路径与耗时等细节；
 *   底部标签就是当前状态本身——有具体动作时由 {@link workingIndicatorDetail} 展示工具及其实际参数；
 *   没有具体动作时显示概括阶段：本轮尚无输出显示「启动中」，已有输出显示「进行中」，始终不留空；
 *   只有等待用户回复时由提问卡片与状态栏接管，底部标签隐藏。
 */
export function workingIndicatorLabel(input: {
  busy: boolean;
  stopped?: boolean;
  compacting?: boolean;
  hasOutput: boolean;
  signals?: readonly StatusSignal[];
  labsNewUi?: boolean;
  waitingUser?: boolean;
}): string {
  if (input.compacting || input.stopped || !input.busy) return "";
  if (input.labsNewUi) {
    if (input.waitingUser) return "";
    // turn_end precedes the exit notification; do not display "starting/working"
    // after a confirmed terminal outcome unless a new request has actually started.
    const outcome = latestSignal(input.signals, "outcome");
    if (outcome && !input.signals?.some(signal =>
      signal.seq > outcome.seq && (signal.id === "request" || signal.id.startsWith("tool:")))) return "";
    return uiText(input.hasOutput ? "ui.ChatPanel.liveWorking" : "ui.ChatPanel.liveStarting");
  }
  const stopping = latestSignal(input.signals, "stopping");
  if (stopping) return stopping.text || uiText("pi.stopping");
  const retry = latestSignal(input.signals, "retry");
  if (retry) return retry.text || uiText("ui.chat-utils.connecting");
  return uiText(input.hasOutput ? "ui.ChatPanel.working" : "ui.ChatPanel.requesting");
}

const LIVE_ACTION_KEYS: Record<ToolAction, string> = {
  read: "ui.ChatPanel.liveActionRead",
  edit: "ui.ChatPanel.liveActionEdit",
  write: "ui.ChatPanel.liveActionWrite",
  search: "ui.ChatPanel.liveActionSearch",
  list: "ui.ChatPanel.liveActionList",
  find: "ui.ChatPanel.liveActionFind",
  command: "ui.ChatPanel.liveActionCommand",
  fetch: "ui.ChatPanel.liveActionFetch",
  webSearch: "ui.ChatPanel.liveActionWebSearch",
  skill: "ui.ChatPanel.liveActionSkill",
  delegate: "ui.ChatPanel.liveActionDelegate",
  ask: "ui.ChatPanel.liveActionAsk",
  image: "ui.ChatPanel.liveActionImage",
  script: "ui.ChatPanel.liveActionScript",
  external: "ui.ChatPanel.liveActionExternal",
};

/** 状态栏优先级高于工具的阻塞信号：它们出现时底部只保留概括状态，不再并列动作短句。 */
const BLOCKING_SIGNAL_IDS = new Set(["stopping", "dialog", "compact", "retry"]);

/** 父工具正在等待子工具时，以实际执行的子工具为准，避免重复计算并行数量。 */
function activeToolSignals(signals: readonly StatusSignal[]): StatusSignal[] {
  const tools = signals.filter(signal => signal.id.startsWith("tool:") && signal.tool);
  return tools.filter(tool => !tools.some(child => child.id.startsWith(tool.id + "/")));
}

/** 通用 request 信号只表达模型侧阶段，转成不带省略号的短句；等待模型响应期间返回空串，让「启动中」直接显示。 */
function requestActionDetail(signal: StatusSignal): string {
  if (signal.phase === "text" || signal.text === uiText("pi.responding")) return uiText("ui.ChatPanel.liveActionReplying");
  if (signal.text === uiText("ui.ChatPanel.thinking")) return uiText("ui.ChatPanel.liveActionThinking");
  if (signal.text === uiText("ui.ChatPanel.processing")) return uiText("ui.ChatPanel.liveActionProcessing");
  return "";
}

/**
 * 实验室新版页面底部状态的动作短句：
 * - 正在执行的工具 → 使用实际命令、路径、搜索词等参数，参数缺失时显示通用动作；
 * - 模型侧阶段 → 「正在思考」「正在回复」「正在处理」；等待模型响应时不猜测动作，回落到「启动中」；
 * - 停止、重试、压缩、错误等其他状态由上方状态栏承担，返回空串。
 */
export interface WorkingIndicatorDetail {
  text: string;
  fullText: string;
}

export function workingIndicatorDetail(input: { signals?: readonly StatusSignal[] }): WorkingIndicatorDetail | undefined {
  const signals = input.signals ?? [];
  if (signals.some(signal => BLOCKING_SIGNAL_IDS.has(signal.id))) return undefined;
  const activeTools = activeToolSignals(signals);
  const tool = activeTools.reduce<StatusSignal | undefined>((latest, signal) =>
    !latest || signal.seq > latest.seq ? signal : latest, undefined);
  if (tool?.tool) {
    const { name, args } = tool.tool;
    const knowledge = knowledgeToolLabel(name, args);
    const activity = toolActivity(name, args);
    const generic = knowledge
      ? uiText("ui.ChatPanel.liveActionKnowledge", { v0: knowledge })
      : uiText(LIVE_ACTION_KEYS[activity.action]);
    const text = activity.hasTarget ? activity.text : generic;
    const fullText = activity.hasTarget ? activity.fullText : generic;
    if (activeTools.length <= 1) return { text, fullText };
    const parallel = uiText("ui.ChatPanel.liveParallelTools", { count: activeTools.length });
    return { text: parallel + " · " + text, fullText: parallel + " · " + fullText };
  }
  const request = latestSignal(signals, "request");
  if (!request) return undefined;
  // 没有工具时，若状态栏还在展示其他具体信号（错误、沙箱准备等），动作短句让位。
  if (signals.some(signal => signal.id !== "request" && signal.id !== "outcome")) return undefined;
  const text = requestActionDetail(request);
  return text ? { text, fullText: text } : undefined;
}
