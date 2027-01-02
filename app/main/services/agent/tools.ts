import { randomUUID } from "node:crypto";

import { createImportTools } from "../import-tools";
import { evidenceMessages } from "../memory/source";
import { createMemoryTool } from "../tools/memory-tool";
import { createOtherSessionsTool } from "../tools/other-sessions-tool";
import type { MemoryService, MemorySessionContext } from "../memory/service";

import { readCache } from "../session-cache";
import { createProductTools } from "../builtin-mcp";
import { createTaskTool, createAgentTemplateTool } from "../task/tool";
import { resolveParentSessionId } from "../task/registry";
import { permissionService } from "../permission/agent-permission-service";
import type { CanUseToolOptions, PermissionResult } from "../permission/agent-permission-service";
import { getDefineToolFn } from "../pi-sdk";
import type { ToolDefinition } from "../pi-sdk";
import type { Store } from "../store";
import { createSkillTool, createManageSkillTool } from "../tools/skill-tool";
import { createEnvironmentTool } from "../tools/environment-tool";
import { createDependencyTool } from "../tools/dependency-tool";
import { createImageGenerationTool } from "../tools/image-generation-tool";
import { buildProjectEnvSection, PERMISSION_RULES_PROMPT } from "../prompt-sections";
import { buildMlinSystemPromptSection, isMlinWorkspace } from "../mlin-service";
import type { SystemMessageKind } from "../../../shared/prompts";
import type { ActiveChat } from "./session-types";
import { waitForPendingAsk } from "./pending-ask";

export type CanUseToolFn = (toolName: string, input: Record<string, unknown>, options: CanUseToolOptions) => Promise<PermissionResult>;

/** Mint 主动停止委派工具。 */
export async function createStopAgentTool(sessionId: string): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn();
  return defineTool({
    name: "stop_agent",
    label: "停止子 Agent",
    description:
      "停止当前会话正在运行中的子 Agent(委派任务)。子 Agent 会被中止,任务状态回写 aborted。"
      + "指定 delegation_id + index 只停止该任务(先用 list_agents 查看);不指定则停止全部。"
      + "使用场景:① 发现子 Agent 方向错了,要重新委派 ② 子 Agent 卡住/超时 ③ 用户要求停下。",
    promptSnippet: "停止运行中的子 Agent(可精确停单个,缺省停全部)",
    promptGuidelines: [
      "子 Agent 偏离任务方向、卡住或用户要求停时,用此工具停止而不是等待",
      "批量委派时先 list_agents 查看,再用 delegation_id+index 精确停止跑偏的任务,保留正常的",
      "停止后任务状态自动回写 aborted,可重新委派修正后的任务",
    ],
    parameters: {
      type: "object" as const,
      properties: {
        delegation_id: { type: "string" as const, description: "可选:委派 ID(list_agents 返回),指定后只停该委派" },
        index: { type: "number" as const, description: "可选:任务序号(list_agents 返回),与 delegation_id 搭配精确停止单个任务" },
        reason: { type: "string" as const, description: "可选:停止原因(便于记录)" },
      },
    },
    async execute(_tid: string, params: Record<string, unknown>) {
      const { abortDelegations, abortTask } = await import("../task/registry");
      const reason = params.reason ? String(params.reason) : "xMo 主动停止";
      if (params.delegation_id) {
        const did = String(params.delegation_id);
        const { getRunningDelegations } = await import("../task/registry");
        const match = getRunningDelegations(sessionId).find((r) => r.delegationId === did || r.delegationId.startsWith(did));
        if (!match) return { content: [{ type: "text" as const, text: `委派 ${did} 未在运行中` }], details: undefined };
        if (typeof params.index === "number") {
          abortTask(match.delegationId, params.index, "mint");
          return { content: [{ type: "text" as const, text: `已停止任务 ${match.delegationId} 的 #${params.index}${reason ? `(${reason})` : ""}` }], details: undefined };
        }
        match.abort("mint");
        return { content: [{ type: "text" as const, text: `已停止委派 ${match.delegationId}${reason ? `(${reason})` : ""}` }], details: undefined };
      }
      const count = abortDelegations(sessionId, "mint");
      const text = count > 0
        ? `已停止 ${count} 个运行中的子 Agent${reason ? `(${reason})` : ""}`
        : "当前没有运行中的子 Agent";
      return { content: [{ type: "text" as const, text }], details: undefined };
    },
  });
}

/** Mint 查看委派进度工具。 */
export async function createListAgentsTool(sessionId: string): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn();
  return defineTool({
    name: "list_agents",
    label: "查看子 Agent",
    description:
      "查看当前会话正在运行中的子 Agent(委派任务)清单:每个委派的任务状态、已耗时、任务简述。"
      + "用于判断:① 还有哪些任务在跑 ② 哪个任务跑偏了/卡住了(配合 stop_agent 精确停止)。",
    promptSnippet: "查看运行中的子 Agent 状态(任务、状态、耗时)",
    promptGuidelines: [
      "委派进行中想了解进度/决定是否停止时,先 list_agents 查看",
      "返回的 delegation_id 和任务序号,可用于 stop_agent 精确停止",
    ],
    parameters: { type: "object" as const, properties: {} },
    async execute() {
      const { getRunningDelegations } = await import("../task/registry");
      const running = getRunningDelegations(sessionId);
      if (running.length === 0) return { content: [{ type: "text" as const, text: "当前没有运行中的子 Agent" }], details: undefined };
      const lines: string[] = [];
      for (const r of running) {
        const elapsed = Math.max(0, Math.round((Date.now() - r.startedAt) / 1000));
        lines.push(`委派 ${r.delegationId} (已运行 ${elapsed}s, 共 ${r.tasks.length} 任务):`);
        for (let i = 0; i < r.tasks.length; i++) {
          const t = r.tasks[i]!;
          const status = r.taskStatuses[i] || "pending";
          const title = t.title || t.description || t.task.slice(0, 40);
          const currentTool = r.taskCurrentTools[i];
          const toolCount = r.taskToolCounts[i] ?? 0;
          const waiting = r.taskWaits[i];
          const extra = waiting ? " — " + ({
            capacity: "等待执行名额", conflict: "等待写入范围释放", dependency: "等待前置任务", model: "等待模型名额",
          })[waiting] : status === "running"
            ? (currentTool ? ` — 当前工具: ${currentTool}` : "") + (toolCount > 0 ? ` (已调 ${toolCount} 个工具)` : "")
            : "";
          lines.push(`  任务 ${i}: [${status}] ${title}${extra}`);
        }
      }
      return { content: [{ type: "text" as const, text: lines.join("\n") }], details: undefined };
    },
  });
}

/** Mint 查看子 Agent 执行过程工具（阶梯式）。 */
export async function createReadAgentLogTool(sessionId: string, projectPath: string): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn();
  return defineTool({
    name: "read_agent_log",
    label: "查看子 Agent 执行过程",
    description:
      "查看子 Agent 的执行过程(已落盘的思考/工具调用/输出)。"
      + "参数: delegation_id(list_agents 返回)+ index(任务序号)。"
      + "level=1(默认)只返回最新一条输出总结;level=2 返回工具执行清单;level=3 返回全量过程(慎用,消耗大)。"
      + "阶梯式使用:先 level=1 看结论,能判断就不深入;判断不了再升 level。",
    promptSnippet: "查看子 Agent 执行过程(默认最新总结,可逐级深入)",
    promptGuidelines: [
      "运行中:jsonl 不实时落盘,read_agent_log 读不到工具调用——用 list_agents 看当前工具/已调工具数",
      "完成后:jsonl 完整,read_agent_log 可靠(看结论/过程/复盘中止原因)",
      "先 level=1 看最新输出总结,能得出结论就不必看过程",
      "level=2 看工具执行清单(判断做了什么/卡在哪),level=3 全量仅排查用",
      "子 Agent 正常运行时不要查看过程(等完成通知);卡住/结果异常/用户询问时才看",
    ],
    parameters: {
      type: "object" as const,
      properties: {
        delegation_id: { type: "string" as const, description: "委派 ID(list_agents 返回)" },
        index: { type: "number" as const, description: "任务序号(list_agents 返回)" },
        level: { type: "number" as const, description: "可选:1=最新输出总结(默认) 2=工具执行清单 3=全量过程" },
        tool_index: { type: "number" as const, description: "可选:与 level=2 搭配,查看第 N 次工具调用的输入输出(1 起)" },
      },
      required: ["delegation_id", "index"],
    },
    async execute(_tid: string, params: Record<string, unknown>) {
      const { getRunningDelegations, getDelegation } = await import("../task/registry");
      const did = String(params.delegation_id || "");
      const idx = Number(params.index);
      const level = Number(params.level) || 1;
      const running = getRunningDelegations(sessionId).find((r) => r.delegationId.startsWith(did));
      let match = running;
      if (!match) {
        const rec = getDelegation(did);
        if (rec && (rec.parentSessionId === sessionId || rec.tempParentSessionId === sessionId)) match = rec;
      }
      if (!match) return { content: [{ type: "text" as const, text: `委派 ${did} 不存在或不属于当前会话` }], details: undefined };
      const file = match.childSessionFiles[idx];
      if (!file) return { content: [{ type: "text" as const, text: `任务 ${idx} 尚未创建会话(jsonl 未生成)` }], details: undefined };
      const { getSubagentMessages } = await import("../session-service");
      const msgs = await getSubagentMessages(file, projectPath);
      if (msgs.length === 0) return { content: [{ type: "text" as const, text: "暂无已落盘的执行内容" }], details: undefined };

      const blocks: Array<{ type: string; text?: string; name?: string; input?: unknown; result?: string }> = [];
      for (const m of msgs) {
        const msg = m.message as Record<string, unknown>;
        const role = msg.role;
        const content = msg.content;
        if (!Array.isArray(content)) continue;
        for (const b of content as Array<Record<string, unknown>>) {
          if (typeof b?.type !== "string") continue;
          if (b.type === "tool_use") {
            blocks.push({ type: "tool_use", name: typeof b.name === "string" ? b.name : undefined, input: b.input });
          } else if (role === "toolResult" && b.type === "text") {
            const last = [...blocks].reverse().find((x) => x.type === "tool_use" && x.result === undefined);
            if (last) last.result = typeof b.text === "string" ? b.text : (b.content as string) ?? "";
            else blocks.push({ type: "tool_result_text", text: typeof b.text === "string" ? b.text : "" });
          } else {
            blocks.push({
              type: b.type,
              text: typeof b.text === "string" ? b.text : (b.thinking as string) ?? undefined,
              name: typeof b.name === "string" ? b.name : undefined,
              input: b.input,
            });
          }
        }
      }
      if (blocks.length === 0) return { content: [{ type: "text" as const, text: "已落盘但无解析内容" }], details: undefined };

      if (level <= 1) {
        const lastText = [...blocks].reverse().find((b) => b.type === "text" && b.text?.trim());
        const text = lastText?.text?.trim() || "(暂无文本输出)";
        return { content: [{ type: "text" as const, text: `最新输出:\n${text.slice(0, 1000)}` }], details: undefined };
      }

      const toolIndex = Number(params.tool_index);
      if (level === 2) {
        const tools = blocks.filter((b) => b.type === "tool_use");
        if (toolIndex >= 1 && toolIndex <= tools.length) {
          const t = tools[toolIndex - 1]!;
          const inputStr = t.input !== undefined ? JSON.stringify(t.input) : "(无参数)";
          const resultStr = t.result ? t.result.slice(0, 2000) : "(运行中未落盘结果,完成后可查看)";
          return { content: [{ type: "text" as const, text: `第 ${toolIndex} 次工具调用:\n[${t.name || "?"}] 输入: ${inputStr}\n输出: ${resultStr}` }], details: undefined };
        }
        const lines: string[] = [];
        tools.forEach((t, i) => {
          if (i >= 20) return;
          const inputStr = t.input !== undefined ? JSON.stringify(t.input) : "";
          const resultHead = t.result ? ` → ${t.result.split("\n")[0]?.slice(0, 60) ?? ""}` : " → (结果未落盘)";
          lines.push(`${i + 1}. [${t.name || "?"}]${inputStr ? ` ${inputStr.slice(0, 120)}` : ""}${resultHead}`);
        });
        if (lines.length === 0) lines.push("(暂无工具调用)");
        return { content: [{ type: "text" as const, text: `工具执行(${tools.length} 条):\n${lines.join("\n")}\n\n提示: 指定 tool_index=N 查看第 N 次的完整输入输出` }], details: undefined };
      }

      const lines: string[] = [];
      for (const b of blocks) {
        if (b.type === "thinking") lines.push(`[思考] ${(b.text || "").slice(0, 500)}`);
        else if (b.type === "tool_use") {
          const inputStr = b.input !== undefined ? JSON.stringify(b.input) : "";
          const resultStr = b.result ? `\n  输出: ${b.result.slice(0, 300)}` : "";
          lines.push(`[工具] ${b.name}: ${(inputStr || "").slice(0, 300)}${resultStr}`);
        }
        else if (b.type === "text" && b.text?.trim()) lines.push(`[输出] ${b.text.trim().slice(0, 500)}`);
      }
      const body = lines.join("\n").slice(0, 6000);
      return { content: [{ type: "text" as const, text: `执行过程:\n${body}` }], details: undefined };
    },
  });
}

/** Mint 向用户结构化提问工具：问题 + 选项点选 + 自定义输入。 */
export async function createAskUserTool(sessionId: string): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn();
  return defineTool({
    name: "ask_user",
    label: "向用户提问",
    executionMode: "sequential",
    description:
      "向用户提出结构化选择题（可多个问题，每题单选，支持级联联动）。调用后回合暂停等待用户回答。"
      + "仅用于先查证后仍缺的关键意图、必要访问／授权或未授权的业务／偏好／范围／成本取舍；先给推荐与影响。内部技术选择、工作顺序和已授权的准备验证自行推进，不为开始／继续或提供后续帮助而提问。"
      + "选项结构（重要）：每个 option 必须同时含 value 与 label 两个字段，缺一会报参数校验错误——value 是机器标识、答案按它返回（简短英文小写下划线，如 keep_current，勿用中文）；label 是人看到的显示文本（简短，≤10 字）；补充说明放 description 字段（可空）。"
      + "示例：{ value: \"opt_a\", label: \"方案A\", description: \"……\" }。每题 2-4 个选项为宜。"
      + "推荐标记：你分析后若某个选项是当前情境下的最优解，给它加 recommended: true——用户会看到「推荐」徽章，但仍可自由选择；没有明显更优解时不要标，不要每题都标。",
    promptSnippet: "向用户提问（选择题/级联）",
    promptGuidelines: [
      "先查证再判断：只对仍不明确的关键意图、必要访问/授权或未授权的视觉/交互/业务行为及范围/成本取舍提问；目标明确且已授权的任务、纯正面收益修复及内部技术选型直接推进，不问是否开始/继续",
      "仅存在多种技术实现不触发提问；改变用户可感知行为且尚未获授权，或存在未决定的真实取舍才问。提问前给推荐理由，说明改/不改的预期效果与代价；选项互斥，级联问题用 depends_on 关联",
      "调用后回合暂停等待用户回答，回答会作为工具结果返回，据此继续推进",
      "用户跳过或取消不等于授权；待决定部分保持现状，继续不依赖该决定的已授权工作，不重复催问",
      "有明确最优解时给该选项标 recommended: true（每题至多一个）——帮用户快速拍板；无更优解不标",
    ],
    parameters: {
      type: "object" as const,
      properties: {
        questions: {
          type: "array" as const,
          description: "问题数组（按顺序展示；depends_on 未满足的问题隐藏，前置选择变化时动态出现）",
          items: {
            type: "object" as const,
            properties: {
              id: { type: "string" as const, description: "问题唯一标识（答案中按此返回）" },
              question: { type: "string" as const, description: "问题文本" },
              options: {
                type: "array" as const,
                description: "选项列表（省略则仅自定义输入模式）",
                items: {
                  type: "object" as const,
                  properties: {
                    value: { type: "string" as const, description: "选项机器标识，答案按此返回（简短英文小写下划线，如 mode_a；强烈建议填——缺省时系统自动按 label 生成）" },
                    label: { type: "string" as const, description: "选项显示文本，人看（简短，≤10 字；必填）" },
                    description: { type: "string" as const, description: "选项补充说明，人看（一句；可空）" },
                    recommended: { type: "boolean" as const, description: "是否推荐选项——你分析后的当前情境最优解；每题至多一个，无明显更优解时不填" },
                  },
                  required: ["label"],
                },
              },
              multi_select: { type: "boolean" as const, description: "是否多选（默认 false）——卡片会在问题后自动标注「（可多选）」，question 里不要重复写" },
              depends_on: {
                type: "object" as const,
                description: "级联条件：{前置问题id: 选项value}，前置选择匹配才显示本问题",
                additionalProperties: { type: "string" as const },
              },
            },
            required: ["id", "question"],
          },
        },
        allow_custom: { type: "boolean" as const, description: "是否允许用户直接输入自定义答案（默认 true）" },
      },
      required: ["questions"],
    },
    async execute(_tid: string, params: Record<string, unknown>, signal: AbortSignal | undefined) {
      const rawQuestions = params.questions;
      if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
        return { content: [{ type: "text" as const, text: "ask_user 参数错误：questions 必须是非空数组" }], details: undefined };
      }
      const questions = rawQuestions.map((q) => q as Record<string, unknown>);
      if (questions.some((q) => typeof q.id !== "string" || typeof q.question !== "string")) {
        return { content: [{ type: "text" as const, text: "ask_user 参数错误：每个问题必须含 id(string) 和 question(string)" }], details: undefined };
      }
      const usedValues = new Set<string>();
      for (const q of questions) {
        const opts = q.options;
        if (!Array.isArray(opts)) continue;
        for (const opt of opts as Array<Record<string, unknown>>) {
          let v = typeof opt.value === "string" && opt.value.trim() ? opt.value.trim() : String(opt.label ?? `opt_${opts.length}`);
          const base = v;
          let i = 1;
          while (usedValues.has(v)) { v = `${base}_${++i}`; }
          usedValues.add(v);
          opt.value = v;
        }
      }
      const requestId = randomUUID();
      const realSid = resolveParentSessionId(sessionId);
      const allowCustom = params.allow_custom !== false;
      const createdAt = Date.now();
      const { answer, userAnswers } = await waitForPendingAsk({ requestId, sessionId: realSid, questions, allowCustom, createdAt, signal });
      return { content: [{ type: "text" as const, text: answer }], details: !answer.startsWith("（") ? { memoryUserEvidence: answer, memoryUserAnswers: userAnswers } : undefined };
    },
  });
}

export interface AgentToolsHost {
  store: Store;
  memory: MemoryService;
  findActiveChat(sessionId: string): ActiveChat | undefined;
  memoryContext(id: string, projectPath?: string): MemorySessionContext;
  getAgentDir(): string;
  injectSystemMessage(sessionId: string, text: string, kind: SystemMessageKind, opts?: { triggerTurn?: boolean }): void;
  switchModelForSkill(sessionId: string, modelName: string): Promise<boolean>;
}

export class AgentToolFactory {
  constructor(private host: AgentToolsHost) {}

  async buildExtraTools(projectPath: string, sessionId: string, chatId?: string, opts?: { worker?: boolean; ownerRoot?: string }): Promise<{
    tools: ToolDefinition[];
    canUseTool: CanUseToolFn;
    memoryInstalled: boolean;
  }> {
    const canUseTool = permissionService.createCanUseTool(sessionId, projectPath, resolveParentSessionId);
    const childKnowledgeContext = async (getChildContext: () => MemorySessionContext, ownerToolCallId: string) => {
      const ownerFile = this.host.findActiveChat(sessionId)?.session?.sessionManager.getSessionFile();
      const parent = this.host.memoryContext(sessionId, projectPath);
      const owner = (await evidenceMessages(parent.entries, true)).find(entry => entry.entryId === `toolcall:${ownerToolCallId}`);
      const getContext = (): MemorySessionContext => ({ ...getChildContext(), current: getContext, permissionSessionId: resolveParentSessionId(sessionId), ownerEntryId: owner?.entryId, ownerHash: owner?.hash, ownerMessageEntryId: owner?.messageEntryId, ownerSessionFile: ownerFile });
      return getContext;
    };
    try {
      const taskTool = await createTaskTool({
        cwd: projectPath,
        agentDir: this.host.getAgentDir(),
        store: this.host.store,
        parentSessionId: sessionId,
        chatId,
        createKnowledgeTools: async (getChildContext, ownerToolCallId) => {
          const getContext = await childKnowledgeContext(getChildContext, ownerToolCallId);
          return [await createMemoryTool(this.host.memory, getContext), await createMemoryTool(this.host.memory, getContext, "experience")];
        },
        captureKnowledge: async (context, ownerToolCallId) => {
          const getContext = await childKnowledgeContext(() => context, ownerToolCallId);
          const child = getContext();
          if (child.sessionFile) await this.host.memory.capture(child, child.sessionFile);
        },
        getParentThinkingLevel: () => {
          const chat = this.host.findActiveChat(sessionId);
          const fromSession = (chat?.session as unknown as { thinkingLevel?: string } | null)?.thinkingLevel;
          return fromSession ?? chat?.thinkingLevel;
        },
        getParentModel: () => {
          const chat = this.host.findActiveChat(sessionId);
          const m = (chat?.session as unknown as { model?: { id?: string; provider?: string } } | null)?.model;
          if (m?.id) return { model: m.id, provider: m.provider };
          if (chat?.currentModel) return { model: chat.currentModel, provider: chat.provider };
          return undefined;
        },
        getParentPermissionMode: () => readCache(resolveParentSessionId(sessionId))?.permissionMode,
        canUseTool,
        onComplete: (sid, text) => this.host.injectSystemMessage(sid, text, "delegation", { triggerTurn: true }),
        onTaskAborted: (sid, text, triggerTurn) => this.host.injectSystemMessage(sid, text, "delegation", triggerTurn ? { triggerTurn: true } : undefined),
        onTaskCompleted: (sid, text) => this.host.injectSystemMessage(sid, text, "delegation"),
      });
      const productTools = await createProductTools(projectPath);
      const agentTemplateTool = await createAgentTemplateTool();
      const stopAgentTool = await createStopAgentTool(sessionId);
      const listAgentsTool = await createListAgentsTool(sessionId);
      const readAgentLogTool = await createReadAgentLogTool(sessionId, opts?.ownerRoot ?? projectPath);
      const allTools = [taskTool, agentTemplateTool, stopAgentTool, listAgentsTool, readAgentLogTool, ...productTools];
      if (this.host.store.getSettings().nativeAi?.imageModel) allTools.push(createImageGenerationTool(projectPath, this.host.store, canUseTool));
      allTools.push(...(await createImportTools()));
      allTools.push(await createSkillTool(projectPath, {
        onModelSwitch: (modelName) => this.host.switchModelForSkill(sessionId, modelName),
      }));
      if (!opts?.worker) {
        if (process.platform === "win32") allTools.push(await (await import("../computer-use")).createComputerTool());
        allTools.push(await createDependencyTool(projectPath));
        allTools.push(await createEnvironmentTool(projectPath));
        allTools.push(await createAskUserTool(sessionId));
        const { createTodoWriteTool } = await import("../tools/todo-tool");
        allTools.push(await createTodoWriteTool(projectPath, sessionId));
        const { createUserTodoTool } = await import("../tools/user-todo-tool");
        // 独立工作树只改变执行目录。项目待办和桌面面板共用所属项目目录。
        allTools.push(await createUserTodoTool(opts?.ownerRoot ?? projectPath));
      }
      if (this.host.store.getSettings().manageSkillEnabled) {
        allTools.push(await createManageSkillTool(projectPath));
      }
      const memoryInstalled = !opts?.worker;
      if (memoryInstalled) {
        allTools.push(await createMemoryTool(this.host.memory, () => this.host.memoryContext(sessionId, projectPath)));
        allTools.push(await createMemoryTool(this.host.memory, () => this.host.memoryContext(sessionId, projectPath), "experience"));
        // 严格按项目隔离执行工作区与会话读取，禁止跨项目复用或访问其他项目会话
        allTools.push(await createOtherSessionsTool(projectPath));
      }
      return { tools: allTools, canUseTool, memoryInstalled };
    } catch (e) {
      console.error("[agent] tool creation failed:", e);
      return { tools: [], canUseTool, memoryInstalled: false };
    }
  }
}

export function buildSystemPrompt(projectPath: string): string {
  const parts: string[] = [];
  if (isMlinWorkspace(projectPath)) {
    return [buildMlinSystemPromptSection(), "工作目录：" + projectPath, PERMISSION_RULES_PROMPT].join("\n\n");
  }
  parts.push("你运行在 Momentum 桌面应用中。当前身份由任务调度或固定的主对话规则提供；实际工具、权限与宿主事件以运行时为准。");
  const env = buildProjectEnvSection(projectPath);
  if (env) parts.push(env);
  parts.push(PERMISSION_RULES_PROMPT);
  return parts.join("\n\n");
}