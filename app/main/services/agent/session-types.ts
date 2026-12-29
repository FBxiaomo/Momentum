import fs from "node:fs";
import path from "node:path";
import { emHome } from "../../utils/paths";
import type { PiChatEvent } from "../event-bridge";
import type { AgentSession } from "../pi-sdk";
import type { LastModelRequest } from "../../../shared/context-composition";

export interface ActiveRun {
  runId: string;
  projectPath: string;
  session: AgentSession | null;
  abortController: AbortController;
  completion?: Promise<void>;
  abortDone?: Promise<void>;
}

export interface ActiveChat {
  executionPath?: string;
  /** 最近一次创建、流事件或回合收尾的时间，随会话实例释放。 */
  lastActiveAt?: number;
  prediction?: { id: string; expires: number; leaf: string; model: string; provider: string };
  waitingForUser?: boolean;
  chatId: string;
  /** 对外 sessionId（Pi 真实 ID；前端迁移/权限/统计都用它） */
  sessionId: string;
  /** 新建会话时的 EM 临时 ID（task 工具绑定此 ID，findActiveChat 双键匹配） */
  tempSessionId?: string;
  session: AgentSession | null;
  abortController: AbortController;
  projectPath: string;
  currentModel?: string;
  /** 本轮提示发出前的分支 leaf id——用户打断且本轮无产出时用它把分支退回（撤回这条消息，见 abort） */
  leafBeforePrompt?: string | null;
  /** 本轮 prompt 的完整生命周期；停止须等预处理和落盘结束，才能判定是否撤回用户消息。 */
  promptDone?: Promise<void>;
  /** 本会话用户选择的思考等级（切模型后由 SDK 按模型能力推导默认值，需用它恢复用户意图） */
  thinkingLevel?: string;
  /** 与 currentModel 共同确定会话请求使用的供应商和模型 */
  provider?: string;
  agentType?: "mint" | "builder" | "evaluator" | "designer";
  firstUserMessage: string;
  assistantUuid: string;
  eventBuffer: PiChatEvent[];
  /** 按需激活的历史操作会话（压缩/撤回/移出上下文；无工具/系统提示）——发消息时需重建 */
  minimal?: boolean;
  /** 从只读放宽后需要重建工具集，才能安全地按需加载此前未连接的 MCP。 */
  rebuildToolsOnNextMessage?: boolean;
  /** 本会话压缩次数（用于日志统计） */
  compactCount: number;
  /** 本次激活后的首个 API usage 已记录（只记数量，不记录提示词和参数内容）。 */
  firstUsageLogged?: boolean;
  lastModelRequest?: LastModelRequest;
}

/** 记录各 session 的 agent 类型 */
export const sessionAgentTypes = new Map<string, string>();
const SESSION_TYPES_PATH = path.join(emHome(), "session-types.json");

function loadSessionTypes(): Map<string, string> {
  try {
    if (fs.existsSync(SESSION_TYPES_PATH)) {
      const data = JSON.parse(fs.readFileSync(SESSION_TYPES_PATH, "utf-8"));
      const map = new Map<string, string>();
      for (const [k, v] of Object.entries(data)) {
        if (typeof v === "string") map.set(k, v);
      }
      return map;
    }
  } catch (e) { console.warn("[agent] 读取 session-types.json 失败:", (e as Error).message); }
  return new Map();
}

export function saveSessionTypes(map: Map<string, string>): void {
  try {
    const dir = path.dirname(SESSION_TYPES_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(SESSION_TYPES_PATH, JSON.stringify(Object.fromEntries(map), null, 2));
  } catch (e) { console.warn("[agent] 保存 session-types.json 失败:", (e as Error).message); }
}

const loaded = loadSessionTypes();
for (const [k, v] of loaded) sessionAgentTypes.set(k, v);

export function getDesignSessionIds(): string[] {
  const ids: string[] = [];
  for (const [id, type] of sessionAgentTypes) {
    if (type === "designer") ids.push(id);
  }
  return ids;
}

/** 删除项目时清除其会话的 agent 类型记录（内存 + 磁盘） */
export function removeSessionTypes(sids: string[]): void {
  let changed = false;
  for (const sid of sids) {
    if (sessionAgentTypes.delete(sid)) changed = true;
  }
  if (changed) saveSessionTypes(sessionAgentTypes);
}
