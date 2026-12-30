import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { GroupAction, SquadMember, SquadUsage } from "../../../shared/squad-team";
import { projectModelContext } from "../model-context";
import { requestScope } from "../request-scheduler";
import type { GroupTurn } from "./group-execution";
import type { GroupInbox } from "./group-conversation";
import { GroupProgress } from "./group-recovery";
import { coordinationTools, isCoordinationTool, splitGroupDirective, type GroupBrief } from "./group-dialogue";
import { physical, replyUsage, type SquadBackend, type SquadInput, type SquadReply } from "./models";

interface Run {
  callId?: string;
  backend: SquadBackend;
  turn?: GroupTurn;
  brief?: GroupBrief;
  inbox?: GroupInbox;
  member: SquadMember;
  input: SquadInput;
  reservation: SquadUsage;
  signal: AbortSignal;
  guard(): void;
  account?(usage: SquadUsage): void;
  preview(text: string, actions: GroupAction[], changed: boolean, continuing?: boolean): void;
}

const maxContinuations = 2;
const maxRequests = 24;
const continuation = "Your previous output reached the length limit. Continue the original request at the cutoff. " +
  "Do not repeat text, restart the task or repeat successful operations. Give a concise answer now. " +
  "If a tool call was cut off, it did not run. Split the remaining work into smaller complete operations.";

function actionLabel(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const input = args as Record<string, unknown>;
  const label = input.path ?? input.description;
  return typeof label === "string" ? label.replace(/[\r\n\t]/gu, " ").slice(0, 180) : "";
}

function visible(message: AssistantMessage) {
  return message.content.flatMap(block => block.type === "text" ? block.text : []).join("");
}

// 不裁剪片段首尾的空白，避免破坏 Markdown 和代码的缩进。只消除明确重复的衔接段。
function joinReply(prefix: string, next: string) {
  if (!prefix) return next;
  if (next.startsWith(prefix)) return next;
  for (let n = Math.min(512, prefix.length, next.length); n >= 24; n--) {
    if (prefix.endsWith(next.slice(0, n))) return prefix + next.slice(n);
  }
  return prefix + next;
}

export async function replyInGroup(run: Run): Promise<SquadReply> {
  const { backend, signal, turn } = run;
  const guard = () => {
    signal.throwIfAborted();
    if (!backend.current()) throw Error("SQUAD_MODEL");
    run.guard();
  };
  guard();
  // 讨论成员也使用同一续写逻辑，但不初始化工作区、权限服务或任何工具。
  if (!turn) return groupLoop(run, [], guard);
  const { withGroupTools } = await import("./group-execution");
  return withGroupTools(turn, guard, (tools, check) => groupLoop(run, tools, check),
    () => !!run.inbox && (run.inbox.pending() || run.inbox.pauseWork()));
}

async function groupLoop(run: Run, tools: AgentTool[], check: () => void): Promise<SquadReply> {
  const { backend, input, reservation, signal, member } = run;
  const { runAgentLoop } = await import("@earendil-works/pi-agent-core");
  check();
  const model = physical(backend.runtime, member);
  const actions: GroupAction[] = [];
  const coordination = coordinationTools(run.brief);
  const isControl = (name: string) => coordination.some(tool => tool.name === name);
  const progress = new GroupProgress(run.turn?.directory.workspace.path);
  const total: SquadUsage = { input: 0, output: 0, cached: 0, usd: 0, estimated: false };
  let requests = 0, continuations = 0;
  let prefix = "", text = "";
  if (run.turn) run.turn.currentAction = () => ({
    action: actions.at(-1), announce: () => run.preview(text, actions, true),
  });
  let last: AssistantMessage | undefined;
  let mixedCoordination = false;
  let resuming = false;
  const steering = async () => {
    check();
    const content = run.inbox?.take();
    if (!content) return [];
    if (run.turn && run.inbox) run.turn.question = run.inbox.goal();
    progress.redirect();
    prefix = "";
    resuming = false;
    return [{ role: "user" as const, content, timestamp: Date.now() }];
  };
  await runAgentLoop([
    { role: "system", content: input.system, timestamp: Date.now() },
    { role: "user", content: input.body, timestamp: Date.now() },
  ], { messages: [], tools: [...tools, ...coordination] }, {
    model, toolExecution: "sequential",
    getSteeringMessages: steering,
    getFollowUpMessages: steering,
    prepareRequest: async ({ context }) => {
      const incoming = await steering();
      const news = run.inbox?.news();
      if (news) incoming.push({ role: "user", content: news, timestamp: Date.now() });
      if (incoming.length) return { context: { ...context, messages: [...context.messages, ...incoming] } };
    },
    convertToLlm: async messages => {
      // 与项目会话共用请求副本压缩。宿主仍用未经摘录的结果判断工具是否推进了任务。
      let projected = messages;
      if (tools.length && messages.some(item => item.role === "toolResult")) {
        const { estimateTokens } = await import("@earendil-works/pi-coding-agent");
        projected = projectModelContext(messages, model, estimateTokens).messages;
      }
      return projected.filter((item): item is Message =>
        item.role === "system" || item.role === "user" || item.role === "toolResult" ||
        item.role === "assistant" && (item.stopReason !== "length" ||
          item.content.some(block => block.type === "toolCall" || block.type === "text" && block.text.trim())));
    },
    beforeToolCall: async ({ toolCall }) => {
      check();
      if (run.inbox?.pauseWork()) return { block: true,
        reason: "The user redirected the group. Stop tools now and report only the current progress for replanning." };
      if (run.inbox?.pending()) return { block: true, reason: "User update pending. Reconsider this operation after reading it." };
      if (mixedCoordination) return { block: true,
        reason: "Nothing in this batch ran. Use an available coordination tool in a separate request or ask in text. Wait for the answer before taking action." };
      const reason = progress.block(toolCall);
      if (reason) return { block: true, reason };
    },
    afterToolCall: async ({ toolCall, isError, result }) => {
      if (isError) return;
      progress.succeeded(toolCall, result.content);
    },
    finishTurn: ({ message, toolResults }) => {
      check();
      if (run.inbox?.pending()) return;
      if (progress.stalled) {
        last = { ...message, stopReason: "error", errorMessage: "SQUAD_NO_PROGRESS" };
        return { action: "end" };
      }
      const part = visible(message);
      const calls = message.content.filter(block => block.type === "toolCall");
      const control = calls.find(call => isControl(call.name));
      if (control && message.stopReason === "toolUse" && calls.length === 1 &&
        toolResults.length === 1 && !toolResults[0]?.isError) {
        if (run.inbox?.pauseWork()) return;
        text = part.trimEnd() + "\nSQUAD " + JSON.stringify(control.arguments);
        last = { ...message, stopReason: "stop" };
        return { action: "end" };
      }
      // 普通工具回合中的说明不是最终答复。Pi 会拒绝 length 消息内的所有工具参数。
      if (toolResults.length && message.stopReason !== "length") {
        prefix = "";
        resuming = false;
        return;
      }
      text = joinReply(prefix, part);
      const stalled = resuming && !toolResults.length && (!part.trim() || text === prefix);
      if (message.stopReason !== "length" && !(message.stopReason === "stop" && stalled)) return;
      if (stalled || continuations >= maxContinuations || requests >= maxRequests) {
        last = { ...message, stopReason: "length" };
        return { action: "end" };
      }
      const used = replyUsage(message, reservation);
      if (!used.estimated) {
        const remaining = model.contextWindow - used.input - used.cached - used.output - 512;
        if (remaining < 1) return { action: "end" };
      }
      prefix = text;
      resuming = true;
      continuations++;
      run.preview(text, actions, true, true);
      return { action: "continue" };
    },
    // 在同一 Pi 循环中追加指示，保留工具结果和权限边界，不重新提交原任务。
    prepareNextTurn: ({ message }) => message.stopReason === "length" && resuming ? {
      messages: [{ role: "user", content: continuation, timestamp: Date.now() }],
    } : undefined,
  }, event => {
    signal.throwIfAborted();
    if (event.type === "message_start" && event.message.role === "assistant") {
      text = prefix;
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      text += event.assistantMessageEvent.delta;
      run.preview(text, actions, false);
    } else if (event.type === "message_end" && event.message.role === "assistant") {
      last = event.message;
      if (last.provider !== member.provider || last.model !== member.model) throw Error("SQUAD_MODEL");
      if (last.stopReason !== "error" && last.stopReason !== "aborted") run.inbox?.acknowledge();
      // 在第一个工具启动前检查整条回复。原生调用与末行指令都不能和写入混发。
      const calls = last.content.filter(block => block.type === "toolCall");
      mixedCoordination = calls.length > 1 && calls.some(call => isCoordinationTool(call.name)) ||
        calls.length > 0 && splitGroupDirective(visible(last)).payload !== undefined;
      if (!tools.length && calls.some(call => !isControl(call.name))) throw Error("SQUAD_PROTOCOL");
      let usage = replyUsage(last, reservation);
      if (usage.estimated && (last.stopReason === "error" || last.stopReason === "aborted")) {
        // 供应商未回报用量时保留已知部分。最大输出只是请求前的占位，不能算作实际消耗。
        usage = { input: 0, output: 0, cached: 0, usd: null, estimated: true };
      }
      total.input += usage.input;
      total.output += usage.output;
      total.cached += usage.cached;
      total.estimated ||= usage.estimated;
      total.usd = total.usd === null || usage.usd === null ? null : total.usd + usage.usd;
      run.account?.({ ...total });
    } else if (event.type === "tool_execution_start" && last?.stopReason !== "length") {
      if (isControl(event.toolName)) return;
      check();
      if (actions.length >= 48) throw Error("SQUAD_TOOLS");
      actions.push({ tool: event.toolName.slice(0, 60), label: actionLabel(event.args), state: "running",
        id: run.callId && run.callId + ":" + actions.length, startedAt: Date.now() });
      run.preview(text, actions, true);
    } else if (event.type === "tool_execution_end" && last?.stopReason !== "length") {
      progress.finished(event.isError);
      if (isControl(event.toolName) || !actions.length) return;
      actions[actions.length - 1]!.endedAt = Date.now();
      actions[actions.length - 1]!.state = event.isError ? "failed" : "ok";
      run.preview(text, actions, true);
    }
  }, signal, (_model, context) => {
    check();
    if (++requests > maxRequests) throw Error("SQUAD_TOOLS");
    total.requests = requests;
    run.account?.({ ...total, usd: null, estimated: true });
    // 每次由 Pi 按模型最大输出和当前上下文计算可用长度。预估用量不作为请求上限。
    // 只重试本次尚未产生内容的模型请求。不得重放整个工具回合，也不覆盖供应商禁用重试的设置。
    return requestScope.run({ priority: 2, signal, retryLimit: 1, beforeDispatch: check }, () =>
      backend.runtime.streamSimple(model, context, {
        signal, maxRetries: 0, disableContinuation: true,
      }));
  });
  check();
  if (!last) throw Error("SQUAD_REQUEST");
  return { message: { ...last, content: [{ type: "text", text }] }, usage: total };
}
