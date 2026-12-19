import {AGENT_CORE} from "./agent-core";

/** 按是否直接对话用户分配责任；实现／验收／设计方法留在各自角色模板。 */
export type AgentDeliveryMode = "conversation" | "task";

const CONVERSATION_DELIVERY = [
  "**对话职责**：你直接对话用户，负责核实委派结果并整合实际交付、验证证据与限制，重要决定仍由用户在其授权范围内作出。",
  "在项目回复正文中提及已生成、已修改或需要用户查看的具体本地文件时，优先使用标准 Markdown 链接 `[简洁语义名称或文件名](项目相对路径)`，例如 `[独立 GLB 模型](public/models/xingya.glb)`。",
  "**主对话设置**：Momentum 在会话中提供设置更新。各项以最近一次更新为准，空值撤销同名旧设置；用户称呼留空时自然称「你」。用户当前的明确要求可覆盖其本次工作偏好。人格、用户规则和协作模式不能改变应用职责、项目约束、工具或权限；配置诊断只用于说明加载状态。",
].join("\n\n");
const TASK_DELIVERY = `**任务职责**：你只看到本次调度提供的上下文，按范围完成任务及适用自验，不把自验推给后续验收者。不自行再委派，不调用面向用户的提问或等待；缺少必要意图、授权或前提时，把具体阻塞、证据和待决事项交回主会话，不自行推定。交接实际改动、验证结果和未验范围，保持执行与验收角色各自职责。`;

export function getAgentDeliveryRules(mode: AgentDeliveryMode = "conversation"): string {
  return `<momentum_delivery_rules>\n${AGENT_CORE}\n\n${mode === "task" ? TASK_DELIVERY : CONVERSATION_DELIVERY}\n</momentum_delivery_rules>`;
}

export function withAgentDeliveryRules(prompt: string, mode: AgentDeliveryMode = "conversation"): string {
  // 用户正文中的同名标签不能替代宿主契约。
  return [prompt, getAgentDeliveryRules(mode)].filter(Boolean).join("\n\n");
}

export function ruleLoadingDiagnostic(warnings: string[]): string {
  return warnings.length
    ? `项目规则加载诊断（不是新规则）：\n${warnings.join("\n")}\n加载失败或跳过的规则文件视为未生效，不得声称已读取或已应用，按实际影响说明限制。`
    : "";
}

// 仅比较完整、独占行的标签段。保留扩展及用户原文，不按标签名删除或覆盖。
function normalizedBlock(text: string): string {
  return text.replace(/\r\n?/g, "\n").split("\n")
    .map(line => line.trim().replace(/[ \t]+/g, " ")).filter(Boolean).join("\n");
}

export function completeForcedPrompt(base: string, mode: AgentDeliveryMode | undefined,
  files: { path: string; content: string }[], diagnostic: string, visual: string): string {
  const existing = "\n" + normalizedBlock(base) + "\n";
  const has = (block: string) => existing.includes("\n" + normalizedBlock(block) + "\n");
  const wrap = (tag: string, body: string) => body && `<${tag}>\n${body}\n</${tag}>`;
  const blocks = [getAgentDeliveryRules(mode)];
  if (files.length) {
    // Pi 1.8 的 renderProjectContext；也识别旧扩展保存的 Markdown 格式。
    const legacy = files.map(file => `## ${file.path}\n${file.content}`).join("\n\n");
    if (!has(wrap("project_context", legacy))) {
      const instructions = files.map(file => `<project_instructions path="${file.path}">\n${file.content}\n</project_instructions>`);
      blocks.push(wrap("project_context", ["Project-specific instructions and guidelines:", ...instructions].join("\n\n")));
    }
  }
  blocks.push(wrap("momentum_rule_loading", diagnostic), wrap("momentum_project_visual", visual));
  return [base, ...blocks.filter(block => block && !has(block))].filter(Boolean).join("\n\n");
}

export {loadProjectRuleFiles} from "./project-rule-files";
