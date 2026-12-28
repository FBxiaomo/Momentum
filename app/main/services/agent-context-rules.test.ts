vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" } }));
const THINKING_LANGUAGE_PROMPT = "<thinking_language>USER_CUSTOM_LANGUAGE_HINT</thinking_language>";
import { describe, expect, it, vi } from "vitest";
import { completeForcedPrompt, ruleLoadingDiagnostic, getAgentDeliveryRules, withAgentDeliveryRules } from "./agent-context-rules";


const AGENT_DELIVERY_RULES = getAgentDeliveryRules();
describe("public delivery responsibility", () => {
  it("preserves user text literally even when it contains host-looking tags or language markers", () => {
    const before = `CUSTOM_ROLE\n<momentum_delivery_rules>USER_TEXT</momentum_delivery_rules>\n${THINKING_LANGUAGE_PROMPT}`;
    const after = withAgentDeliveryRules(before);
    expect(after).toContain(before);
    expect(after.split(AGENT_DELIVERY_RULES)).toHaveLength(2);
    expect(after).toContain("[独立 GLB 模型](public/models/xingya.glb)");
  });
  it("keeps public progress in the conversation contract without duplicating it in task mode", () => {
    const conversation = getAgentDeliveryRules("conversation");
    const task = getAgentDeliveryRules("task");
    const progress = "多步任务开始时说明当前动作；取得重要发现、出现阻塞或改变方向时，用简短、用户可直接看到的普通回复说明实际进展或下一步，不要只放在内部思考中。重点说明结果、值得介入的决定、关键变化和阻塞，不逐项复述工具流水。用户指定格式及结构化输出协议优先。";
    expect(conversation.split(progress)).toHaveLength(2);
    expect(task).not.toContain(progress);
    expect(task).not.toContain("用户可直接看到的普通回复");
    for (const rules of [conversation, task]) {
      expect(rules).toContain("进度与耗时以实际执行为准，不编造。");
      expect(rules.split("简单问答或单点小改直接完成，不额外列计划")).toHaveLength(2);
      expect(rules).not.toContain("简单问答和单点小改直接完成");
      expect(rules).not.toContain("长任务开始说明当前动作");
    }
    expect(task).toContain("不自行再委派，不调用面向用户的提问或等待");
    expect(task).toContain("交接实际改动、验证结果和未验范围");
    const forced = completeForcedPrompt("JSON-only", "task", [], "", "");
    expect(forced).toContain("JSON-only");
    expect(forced).not.toContain(progress);
  });
  it("provides the task contract without adding a fixed main-role identity or expression style", () => {
    const after = withAgentDeliveryRules("TASK_ONLY", "task");
    expect(after).toContain("TASK_ONLY");
    expect(after).toContain(getAgentDeliveryRules("task"));
    expect(after).not.toContain("momentum_rule_loading");
    expect(after).not.toContain("**对话职责**");
    expect(after).not.toContain("项目经理");
    expect(after).not.toContain("不追加未请求的帮助邀请");
  });
});

describe("forced prompt host sections", () => {
  const files = [{ path: "AGENTS.md", content: "short" }];
  const diagnostic = ruleLoadingDiagnostic(["skipped"]);
  const complete = (base: string) => completeForcedPrompt(base, "task", files, diagnostic, "scene");
  it("compares full blocks independently across line endings, indentation and blank lines", () => {
    const first = complete("BASE");
    const formatted = first.replaceAll("\n", "  \r\n\t\r\n  ");
    expect(complete(formatted)).toBe(formatted);
    for (const tag of ["momentum_delivery_rules", "project_context", "momentum_rule_loading", "momentum_project_visual"]) {
      expect(first.split("<" + tag + ">")).toHaveLength(2);
    }
    const partial = first.slice(0, first.indexOf("<momentum_project_visual>")).trimEnd();
    expect(complete(partial)).toBe(first);
    expect(completeForcedPrompt("BASE", undefined, [], ruleLoadingDiagnostic([]), "")).toBe(withAgentDeliveryRules("BASE"));
  });
  it("preserves literals, rejects substring matches and understands legacy project blocks", () => {
    const literal = "quoted <momentum_project_visual>\nscene\n</momentum_project_visual> suffix\n<momentum_delivery_rules>USER_TEXT</momentum_delivery_rules>";
    const legacy = "<project_context>\n## AGENTS.md\nshort\n</project_context>";
    const base = literal + "\n" + legacy;
    const result = complete(base);
    expect(result.startsWith(base)).toBe(true);
    expect(result).toContain(getAgentDeliveryRules("task"));
    expect(result.split("<project_context>")).toHaveLength(2);
    expect(result.endsWith("\n<momentum_project_visual>\nscene\n</momentum_project_visual>")).toBe(true);
    expect(complete(result)).toBe(result);
  });
});
