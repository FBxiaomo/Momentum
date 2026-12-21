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
 *   底部标签就是当前状态本身——有具体动作时由 {@link workingIndicatorDetail} 给出「正在查看文件」这类短句并直接显示；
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

const latestToolSignal = (signals: readonly StatusSignal[] | undefined): StatusSignal | undefined =>
  (signals ?? []).reduce<StatusSignal | undefined>((latest, signal) => {
    if (!signal.id.startsWith("tool:") || !signal.tool) return latest;
    return !latest || signal.seq > latest.seq ? signal : latest;
  }, undefined);

/** 通用 request 信号只表达模型侧阶段，转成不带省略号的短句；等待模型响应期间返回空串，让「启动中」直接显示。 */
function requestActionDetail(signal: StatusSignal): string {
  if (signal.phase === "text" || signal.text === uiText("pi.responding")) return uiText("ui.ChatPanel.liveActionReplying");
  if (signal.text === uiText("ui.ChatPanel.thinking")) return uiText("ui.ChatPanel.liveActionThinking");
  if (signal.text === uiText("ui.ChatPanel.processing")) return uiText("ui.ChatPanel.liveActionProcessing");
  return "";
}

/**
 * 实验室新版页面底部状态的动作短句（不重复上方状态栏里的命令、路径与重试耗时）：
 * - 正在执行的工具 → 「正在查看文件」「正在搜索网页」「正在运行命令」等；
 * - 模型侧阶段 → 「正在思考」「正在回复」「正在处理」；等待模型响应时不猜测动作，回落到「启动中」；
 * - 停止、重试、压缩、错误等其他状态由上方状态栏承担，返回空串。
 */
export function workingIndicatorDetail(input: { signals?: readonly StatusSignal[] }): string {
  const signals = input.signals ?? [];
  if (signals.some(signal => BLOCKING_SIGNAL_IDS.has(signal.id))) return "";
  const tool = latestToolSignal(signals);
  if (tool?.tool) {
    const { name, args } = tool.tool;
    const knowledge = knowledgeToolLabel(name, args);
    if (knowledge) return uiText("ui.ChatPanel.liveActionKnowledge", { v0: knowledge });
    return uiText(LIVE_ACTION_KEYS[toolActivity(name, args).action]);
  }
  const request = latestSignal(signals, "request");
  if (!request) return "";
  // 没有工具时，若状态栏还在展示其他具体信号（错误、沙箱准备等），动作短句让位。
  if (signals.some(signal => signal.id !== "request" && signal.id !== "outcome")) return "";
  return requestActionDetail(request);
}
