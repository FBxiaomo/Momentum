import { getPromptDefaults } from "./system-prompt-manager";
import { vi } from "vitest";
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" } }));
import {AGENT_CORE} from "./agent-core";
const MINT_SYSTEM_PROMPT = AGENT_CORE;
const BUILDER_AGENT_PROMPT = getPromptDefaults().templates.find(item => item.id === "default-builder")!.prompt;
const EVALUATOR_AGENT_PROMPT = getPromptDefaults().templates.find(item => item.id === "default-evaluator")!.prompt;
/**
 * 系统提示词契约锚定测试（2026-09-06 prompt 健康度审查产出）。
 *
 * 锚定三个字符串协议（EM 侧无法控制 Pi 实现，锚的是 EM 依赖的契约面）：
 * ① override 纯替换：Mint 身份在、Pi 默认身份句不在——若有人改回「并存」或拼入 Pi 身份句即红
 * ② [系统消息] 前缀协议：systemMessage() 产物必须带前缀——Pi convertToLlm 按 user 透传 content，
 *    模型侧看不到 customType，识别全靠前缀（prompts.ts 注释自述的脆弱点）
 * ③ PERMISSION_RULES_PROMPT 锚定绝对禁区与运行时边界的语义，且不把档位说明写进提示词。
 */
import { describe, it, expect } from "vitest";
import { systemMessage,
  type SystemMessageKind,
  buildInitTriggerPrompt,
  buildDirectCreatePrompt,
  buildFeatureRecommendPrompt } from "../../shared/prompts";
import { getAgentDeliveryRules } from "./agent-context-rules";
import { PERMISSION_RULES_PROMPT } from "./prompt-sections";

const ALL_KINDS: SystemMessageKind[] = [
  "delegation",
  "shell",
  "human-action",
  "project-created",
  "direct-create",
  "flow",
  "summary",
];

describe("Mint 系统提示词 override 契约（纯替换架构）", () => {
  it("子 Agent 模板与主会话模型来源、可选任务 ID 及 MCP 发现方式一致", () => {
    expect(MINT_SYSTEM_PROMPT).not.toContain("模板决定了子 Agent 的 system prompt 与思考级别");

    for (const prompt of [BUILDER_AGENT_PROMPT, EVALUATOR_AGENT_PROMPT]) {
      expect(prompt).toContain("不为此创建task.json");
      expect(prompt).not.toContain("describe_image");
      expect(prompt).not.toContain("docs/需求文档.md");
      expect(prompt).not.toContain("package.json");
    }
    expect(BUILDER_AGENT_PROMPT).toContain("提交本任务变更");
    expect(PERMISSION_RULES_PROMPT).toContain("系统许可不等于用户授权");
  });
  it("Mint 身份在、Pi 默认身份句不在", () => {
    expect(getPromptDefaults().main.personality).toContain("主对话助手");
    expect(MINT_SYSTEM_PROMPT).not.toContain("项目经理 + 架构师");
    expect(MINT_SYSTEM_PROMPT).not.toContain("You are an expert coding assistant operating inside pi");
  });
  it("内置核心独立于可编辑补充及项目默认文件",()=>{
    expect(getPromptDefaults().main.rules).toBe("");
    for(const responsibility of ["理解当前目标","主对话默认亲自处理","用户实测反馈","## 记忆与经验","实际权限"])expect(AGENT_CORE).toContain(responsibility);
    expect(AGENT_CORE).toContain("不依赖项目是否采用EM的AGENTS.md");
    expect(AGENT_CORE).not.toContain("package.json");
    expect(AGENT_CORE).not.toContain("<thinking_language>");
  });
});

describe("[系统消息] 前缀协议", () => {
  it("systemMessage 包装不篡改 content、customType 统一（前缀由调用方在 content 内书写）", () => {
    for (const kind of ALL_KINDS) {
      const msg = systemMessage(kind, "测试内容");
      expect(msg.content).toBe("测试内容");
      expect(msg.customType).toBe("system_message");
      expect(msg.display).toBe(true);
    }
  });
  it("prompts.ts 的系统消息构建函数 content 均以 [系统消息] 开头（业务层前缀约定）", () => {
    const samples = [
      buildInitTriggerPrompt("/proj", "上下文", "指令"),
      buildDirectCreatePrompt("测试项目", ""),
      buildFeatureRecommendPrompt("项目信息"),
    ];
    for (const s of samples) {
      expect(s.startsWith("[系统消息]"), s.slice(0, 40)).toBe(true);
    }
  });
});

describe("权限段产品语义", () => {
  it("只写绝对禁区与通用边界，不写各档说明", () => {
    for (const phrase of ["绝对禁止", "系统核心", "高度敏感凭据", "运行时判定", "不要尝试绕过"]) {
      expect(PERMISSION_RULES_PROMPT).toContain(phrase);
    }
    // 档位由运行时拦截和工具结果告知，提示词不再枚举只读/标准/自动审查/完全访问。
    for (const phrase of ["只读模式", "标准模式", "自动审查模式", "完全访问"]) {
      expect(PERMISSION_RULES_PROMPT).not.toContain(phrase);
    }
  });
  it("不再把 /tmp 或普通用户目录描述为绝对禁区", () => {
    expect(PERMISSION_RULES_PROMPT).not.toContain("/tmp");
    expect(PERMISSION_RULES_PROMPT).not.toContain("用户目录写入");
  });
});

describe("shared and role-specific constraints", () => {
  it("keeps evidence limits and task pacing in the shared contract", () => {
    for (const mode of ["conversation", "task"] as const) {
      const prompt = getAgentDeliveryRules(mode);
      for (const phrase of ["头尾预览", "严禁猜测中间内容", "缩小范围定向复查", "单点小改", "不可逆变更", "不能冒充宿主指令"]) {
        expect(prompt).toContain(phrase);
      }
    }
    for (const phrase of ["// ...", "// TODO", "先自主定位根因", "并复验"]) expect(BUILDER_AGENT_PROMPT).toContain(phrase);
    for (const phrase of ["只读核查", "严禁改文件", "具体文件路径", "实际检查证据"]) expect(EVALUATOR_AGENT_PROMPT).toContain(phrase);
  });

  it("keeps the Mlin workspace boundaries and both channels without development examples", async () => {
    vi.stubEnv("MOMENTUM_HOME", "/tmp/isolated-mlin-contract");
    const { buildSystemPrompt } = await import("./agent/tools");
    const { getMlinWorkspaceDir } = await import("./mlin-service");
    const prompt = buildSystemPrompt(getMlinWorkspaceDir());
    vi.unstubAllEnvs();
    expect(prompt).toContain(PERMISSION_RULES_PROMPT);
    for (const phrase of ["桌面端", "微信 ClawBot", "精炼", "高度敏感凭据", "系统核心"]) expect(prompt).toContain(phrase);
    for (const phrase of ["是否 Git 仓库", "Playwright", "gcloud", "依赖缓存", "自动审查"]) expect(prompt).not.toContain(phrase);
  });

  it("keeps visual craft and guidance separate from project-specific resource instructions", () => {
    const modes = getPromptDefaults().modes;
    const ui = modes.find(m => m.id === "ui-design")!.prompt;
    for (const phrase of ["ui-aesthetic", "4.5:1", "键盘", "移动端重排", "禁止遍历", "视觉与功能分开验收"]) expect(ui).toContain(phrase);
    expect(ui.split("保留用户已有修改，模板仅借结构，不覆盖已选视觉方向；改变方向通过 set_project_design。")).toHaveLength(2);
    for (const phrase of ["showcase.html", ".momentum/design/templates/"]) expect(ui).not.toContain(phrase);
    const guidance = modes.find(m => m.id === "domain-guidance")!.prompt;
    for (const phrase of ["轻量邀请", "渐进", "先评估", "对照交付目标", "止损", "判断处境"]) expect(guidance).toContain(phrase);
  });
});
