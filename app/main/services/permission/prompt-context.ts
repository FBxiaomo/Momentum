import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { continuation } from "../../../shared/continuation";
import { toolPresentation } from "../../../shared/tool-presentation";
import { permissionModeLabel } from "./agent-permission-service";
import { isPermissionModeTightening, type PermissionMode } from "./execution-context";

const modeDescriptions: Record<PermissionMode, string> = {
  readonly: "只读模式（仅允许读取普通内容，禁止执行命令、写入或联网）",
  standard: "标准模式（可写工作区和允许的运行目录，受标准权限策略及适用的沙盒约束）",
  "auto-review": "自动审查模式（使用宿主环境，高风险操作须经自动审查）",
  full: "完全访问（允许直接写入工作区及外部普通路径，无需自动审查，绝对禁区仍适用）",
};

function previousTurnWasBlockedInLowerMode(messages: AgentMessage[], mode: PermissionMode): boolean {
  let inPreviousTurn = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "user" || (message.role === "custom" && message.customType === continuation.customType)) {
      if (inPreviousTurn) break;
      inPreviousTurn = true;
    } else if (inPreviousTurn && message.role === "toolResult" && message.isError) {
      for (const block of message.content) {
        const denial = toolPresentation(block.type === "text" ? block.text : undefined, message.details);
        if (denial?.kind === "permission_denied" && Object.hasOwn(modeDescriptions, denial.mode) &&
            isPermissionModeTightening(mode, denial.mode)) return true;
      }
    }
  }
  return false;
}

/** Append runtime state to the outgoing request without touching the saved transcript or the system prefix. */
export function withCurrentPermissionMode(messages: AgentMessage[], mode: PermissionMode): AgentMessage[] {
  let state = `当前会话权限模式：${modeDescriptions[mode]}`;
  if (previousTurnWasBlockedInLowerMode(messages, mode)) {
    state += `\n用户已将权限切换为「${permissionModeLabel(mode)}」。如果用户仍要求继续，且当前规则已放开此前拦截该操作的限制，可直接重试尚未完成的工具调用，无需再次要求用户切换权限。`;
  }
  // Pi sends custom messages as conversation input. A system message here would
  // be folded into the head for providers that only accept a leading system prompt.
  return [...messages, {
    role: "custom",
    customType: "momentum_permission_state",
    content: `[系统消息] ${state}`,
    display: false,
    timestamp: 0,
  }];
}
