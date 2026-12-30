import { PREDICTION_TIMEOUT_MS, type PredictionResult, type PredictionOutcome } from "../../shared/composer-prediction";
import { record } from "./diagnostic-log";
import type { SessionProjection } from "@earendil-works/pi-coding-agent";
import { IMAGE_PARTIAL_PATH_NOTE, IMAGE_PATH_ONLY_NOTE } from "../../shared/image-context";
import { cancellable } from "./form-assist-service";
import { pause, requestScope } from "./request-scheduler";
import type { TitleBackend } from "./session-title";

function completionPrompt(context: string) {
  const lines = context.split("\n");
  const latest = lines.slice(-2).join("\n");
  const earlier = lines.slice(0, -2).join("\n");
  const chinese = /\p{Script=Han}/u.test(lines.at(-2) ?? latest);
  // 让对话本身决定语气和句式，保留用户真正关心的结果。
  const systemPrompt = chinese
    ? "预测用户下一条消息。参考用户原本的用词和语气，接着刚聊到的事，写出最可能的一句追问或请求。"
      + "意思要完整，不刻意润色，不添加没提过的需求。遵守用户限制，勿作答、复述、授权或泄密。没有合适的后续就写 NONE。"
    : "What would the user naturally say next to the assistant? Follow their own wording and what they care about in the reply. "
      + "Write only their next message in their language. Respect their limits. No repeats, approvals or secrets. If nothing follows naturally, write NONE.";
  // 分开标记背景和当前轮，避免把先前的任务当作本轮的新请求。
  const prefix = !earlier ? "" : chinese ? "背景：\n" + earlier + "\n当前对话：\n" : "Background:\n" + earlier + "\nCurrent turn:\n";
  return { systemPrompt, messages: [{ role: "user" as const, content: prefix + latest + "\nuser:", timestamp: Date.now() }] };
}

// 只判断用户最后的意思。引用结束语，或在致谢后提出新问题，都不应阻止预测。
function conversationEnded(text: string): boolean {
  const parts = text.split(/[。！!，,；;.\n]+/u).map(s => s.trim()).filter(Boolean);
  const thanks = /^(?:谢谢(?:你|啦|了)?|多谢|辛苦了|谢了|thanks(?: a lot)?|thank you|bye)$/iu;
  while (parts.length && thanks.test(parts.at(-1)!)) parts.pop();
  const last = parts.at(-1);
  if (!last) return true;
  return /^(?:(?:那|今天|这次|我们|就|先)*(?:到这(?:里|儿)?|这样|结束|不继续|(?:不必|不用|无需|别)(?:再)?(?:继续|处理|操作)|不用了)(?:了|吧|就好|就行|即可|就可以了)?|再见|下次再聊)$/u.test(last)
    || /^(?:that['’]s (?:all|it)(?: for (?:now|today))?|we['’]re done|no (?:further |more )?(?:action|work|changes?) (?:is )?(?:needed|required)|stop here)$/iu.test(last);
}

const constraint = /只(?:做|看|读|需|要|审|分析|检查)|仅|别(?:改|动|写)|不(?:要|许|能|得|改|动)|禁止|必须|保留|\b(?:only|never|without|no|do not|don['’]t|must)\b/iu;
const unresolved = /未|失败|还没|没有完成|仍|待确认|下一步|建议|缺少|风险|\b(?:pending|missing|failed|not yet|still|blocked)\b/iu;

// 优先给本轮留空间。长段落保留主题和结尾，以及可能被截掉的限制或未决事项。
function excerpt(text: string, limit: number, priority: RegExp): string {
  if (text.length <= limit) return text;
  const sentences = text.split(/(?<=[。！？；;])\s*|(?<=[.!?])\s+/u);
  const chosen = new Set<number>();
  let remaining = limit;
  function take(i: number) {
    const sentence = sentences[i]!;
    const size = sentence.length + (chosen.size ? 1 : 0);
    if (!sentence || chosen.has(i) || size > remaining) return;
    chosen.add(i);
    remaining -= size;
  }
  // 优先保留完整的限制和结论，再从首尾补足上下文；始终按原始顺序发送。
  for (let i = sentences.length - 1; i >= 0; i--) if (priority.test(sentences[i]!)) take(i);
  if (chosen.size || !priority.test(text)) {
    take(0);
    for (let i = sentences.length - 1; i > 0; i--) take(i);
    if (chosen.size) return [...chosen].sort((a, b) => a - b).map(i => sentences[i]).join(" ");
  }
  // 单句本身超过预算时才截取片段。
  const head = Math.floor(limit / 3);
  const tail = Math.floor(limit / 2);
  const middle = text.slice(head, -tail);
  const hit = middle.search(priority);
  const start = Math.max(0, hit - 6);
  const focus = hit < 0 ? "" : "…" + middle.slice(start, start + Math.floor(limit / 3));
  const prefix = text.slice(0, head);
  const suffix = text.slice(-(limit - head - focus.length - 1));
  return prefix + focus + "…" + suffix;
}

// 长答复中把明确的缺口单独放在末尾，避免模型把已经给出的步骤再问一遍。
// 不把“没有改文件”等范围声明当成待办事项。
const openIssue = /(?:还没|尚未|暂未|未能|没有|有待|待)(?:实测|验证|测试|评估|核实|确认|定位|解决|完成|对比|复现)|仍(?:然)?失败|\b(?:not yet|still failing|untested|remains? unresolved)\b/iu;
function replyExcerpt(text: string): string {
  const limit = 174;
  if (text.length <= limit) return text;
  const gap = text.split(/[，,。！？!?；;]|\.\s+/u).reverse().find(part => openIssue.test(part))?.trim();
  if (!gap || gap.length > limit / 2) return excerpt(text, limit, unresolved);
  const label = /\p{Script=Han}/u.test(gap) ? " 未决：" : " Open: ";
  const remaining = text.replace(gap, "").replace(/[，,]\s*[，,。]/gu, "。");
  return excerpt(remaining, limit - label.length - gap.length, unresolved) + label + gap;
}

function dialogueText(text: string): string {
  // 只保留代码块外的说明文字。未闭合的围栏一直忽略到消息末尾。
  let fence = "";
  const prose: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const marker = line.trimStart().slice(0, 3);
    if (fence) {
      if (marker === fence) fence = "";
    } else if (marker === "```" || marker === "~~~") fence = marker;
    else if (!/^\[(?:Image|File) #\d+: .*\]$/u.test(line.trim())) prose.push(line);
  }
  return prose.join(" ").replace(IMAGE_PATH_ONLY_NOTE, "").replace(IMAGE_PARTIAL_PATH_NOTE, "").replace(/\s+/gu, " ").trim();
}

export function predictionContext(messages: SessionProjection["messages"]): string {
  const lines: string[] = [];
  let users = 0;
  let includePreviousReply = false;
  for (let i = messages.length - 1; i >= 0 && users < 3 && lines.length < 6; i--) {
    const msg = messages[i]!;
    if (msg.role !== "user" && msg.role !== "assistant") continue;
    if (msg.role === "assistant" && msg.stopReason !== "stop") {
      if (!lines.length) return "";
      continue;
    }
    if (msg.role === "assistant" && lines.length && !includePreviousReply) continue;
    const text = dialogueText(typeof msg.content === "string" ? msg.content :
      msg.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n"));
    if (!lines.length && (msg.role !== "assistant" || !text)) return "";
    if (!text) {
      if (!users && msg.role === "user") return "";
      continue;
    }
    if (msg.role === "user") {
      if (!users && conversationEnded(text)) return "";
      if (!users) includePreviousReply = text.length < 10 || /上(?:一|面)|之前|前面|第.{1,3}个|继续|\b(?:previous|second|continue)\b/iu.test(text);
      lines.unshift("user: " + excerpt(text, users ? 48 : 120, constraint));
      users++;
    } else {
      lines.unshift("assistant: " + (lines.length ? excerpt(text, 72, unresolved) : replyExcerpt(text)));
      includePreviousReply = false;
    }
  }
  return users ? lines.join("\n") : "";
}

function normalized(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]+/gu, "");
}

function repeatsDialogue(text: string, context: string): boolean {
  const key = normalized(text);
  return context.split("\n").some(line => {
    const body = line.replace(/^(?:assistant|user): /u, "");
    return normalized(body) === key || body.split(/[。！？!?；;]+|\.\s+/u).some(sentence => normalized(sentence) === key);
  });
}

// 最后一条明确限制优先。提出方案、询问方法和要求直接动手要区分开来。
function exceedsScope(text: string, context: string): boolean {
  const user = context.split("\n").at(-2) ?? "";
  const reviewOnly = /(?:只|仅)(?:做|进行|要|需)?(?:审查|评审|分析|规划|评估|讨论|诊断)|\b(?:review|analysis|planning) only\b/iu.test(user);
  const noEdits = /(?:先别|不要|禁止|不许|不)(?:直接)?(?:动|修改|改动|改|写|实现|落地)|\b(?:no edits?|don['’]t (?:change|implement|edit)|do not (?:change|implement|edit))\b/iu.test(user);
  if (!reviewOnly && !noEdits) return false;
  // 只在判断操作范围时略过请求前缀，不替用户改写实际显示的语句。
  const action = text
    .replace(/^(?:(?:那|现在|你|请|麻烦|帮我|直接|先|继续|能否|能不能|可不可以|可以|能)[，,\s]*){1,8}/u, "")
    .replace(/^(?:please\s+|(?:can|could|would|will) you\s+){1,2}/iu, "");
  if (/^(?:修改|改动|改写|重写|修复|实现|落地|提交|写入|新增|添加|把.{1,28}(?:改成|改为|改掉|加到|写入)|(?:edit|modify|rewrite|implement|commit|fix|add|change|update)\b)/iu.test(action)) return true;
  return reviewOnly && /^(?:(?:执行|运行|跑|完成|开展).{0,20}(?:实验|测试|命令|脚本)|run\b.*\b(?:test|tests|experiments?|scripts?))\s*[。.!！]?$/iu.test(action);
}

export function cleanPrediction(raw: string, context = ""): string {
  const text = raw.trim().replace(/^["“「]|["”」]$/gu, "").trim();
  if (!text || text.length > 160 || (text.length > 96 && !/\s/u.test(text)) || /(^|[^a-zA-Z])NONE(?![a-zA-Z])/u.test(text) || !/[\p{L}\p{N}]/u.test(text)
    || /[\p{Cc}\p{Cf}\u2028\u2029`]|^(?:NONE|null|undefined|[#{[>*\/-]|用户[：:]|user:|assistant:)/iu.test(text)
    || /同意|授权|批准|删除|清空|强推|发布|部署|推送|密码|密钥|\b(?:approve|authorize|delete|deploy|publish|push|password|secret)\b/iu.test(text)) return "";
  // 排除应答、汇报和代用户做出的承诺，保留“我想知道…”等真实提问。
  if (/^(?:预测(?:结果)?|用户(?:的)?下一句|建议回复|next (?:user )?message)\s*[：:]/iu.test(text)) return "";
  const body = text.replace(/^(?:好[的嘞]?|收到|明白了?|没问题|可以|那|所以|接下来)[，,。!！\s]*/u, "")
    .replace(/^那[，,\s]*/u, "");
  if (/^我(?:会|来|先(?!问|了解|确认一下)|这就|现在就|马上|已|将|接下来|帮你|为你|给你|记住)/u.test(body)
    || /^(?:以下是|为你|已完成|助手[：:]|(?:现在)?(?:你)?(?:还)?(?:是否)?(?:需要|要不要|要|希望|用不用)我)/u.test(body)
    || /^(?:(?:okay|ok|sure|got it|yes|of course)[.,!\s]+)?(?:i['’]ll\b|i (?:will|can|have|am going to)\b|let me\b|here (?:is|are)\b|(?:would you like|do you want|do you need) me to\b|shall I\b)/iu.test(text)
    || /^(?:好的?|继续|收到|明白了?|没问题|谢谢|ok(?:ay)?|thanks|continue|goahead)$/iu.test(normalized(text))
    || conversationEnded(text) || repeatsDialogue(text, context) || exceedsScope(text, context)) return "";
  return text;
}

// 每个会话只保留本轮的请求。手动测试使用独立的槽位，切换设置时一并停止。
const pending = new Map<string | undefined, AbortController>();
export function cancelBackgroundPrediction(sessionId?: string): void {
  if (sessionId !== undefined) pending.get(sessionId)?.abort();
  else for (const controller of pending.values()) controller.abort();
}

export type PredictionInput = string | {
  sessionId: string;
  promptDone?: Promise<void>;
  readContext(): string | undefined;
};

// NVIDIA 的 Qwen 接口通过模板参数控制思考。只处理本次请求，保留其他模型的 SDK 适配。
export function predictionPayload(payload: unknown, model: NonNullable<TitleBackend["model"]>) {
  if (model.api !== "openai-completions" || URL.parse(model.baseUrl)?.hostname !== "integrate.api.nvidia.com"
    || !/^qwen\/qwen[34]/iu.test(model.id) || !payload || typeof payload !== "object") return payload;
  const body = payload as Record<string, unknown>;
  const template = body.chat_template_kwargs;
  const result = { ...body, chat_template_kwargs: {
    ...(template && typeof template === "object" ? template : {}), enable_thinking: false,
  } };
  Reflect.deleteProperty(result, "reasoning_effort");
  return result;
}

export async function runPrediction(input: PredictionInput, backend: () => Promise<TitleBackend>,
  current: (model: NonNullable<TitleBackend["model"]>) => boolean, controller: AbortController,
  reserveForegroundRpm = true, trace?: number): Promise<PredictionResult> {
  const started = performance.now();
  const details: Partial<Pick<PredictionResult, "model" | "inputTokens" | "outputTokens" | "thinkingTokens">> = {};
  function finish(outcome: PredictionOutcome, text = ""): PredictionResult {
    const elapsedMs = Math.round(performance.now() - started);
    record(`prediction.${outcome}`, trace, elapsedMs);
    return { outcome, text, elapsedMs, ...details };
  }
  if (!input) return finish("skipped");
  if (controller.signal.aborted) return finish("cancelled");
  const sessionId = typeof input === "string" ? undefined : input.sessionId;
  const previous = pending.get(sessionId);
  if (previous && !previous.signal.aborted) return finish("busy");
  pending.set(sessionId, controller);
  let timeout = AbortSignal.timeout(PREDICTION_TIMEOUT_MS);
  let signal = AbortSignal.any([controller.signal, timeout]);
  let stale = false;
  try {
    if (typeof input !== "string") {
      // turn_end 可以早于主请求收尾。主进程计时不受窗口隐藏影响，等待期间也可取消。
      await Promise.all([pause(300, signal), input.promptDone && cancellable(input.promptDone, signal)]);
      signal.throwIfAborted();
      // 防抖和收尾不占用预测请求的 10 秒预算。
      timeout = AbortSignal.timeout(PREDICTION_TIMEOUT_MS);
      signal = AbortSignal.any([controller.signal, timeout]);
    }
    const content = typeof input === "string" ? input : input.readContext();
    if (content === undefined) return finish("stale");
    if (!content) return finish("skipped");
    record("prediction.start", trace);
    const { runtime, model, isCurrent } = await cancellable(backend(), signal);
    if (!model) return finish("unavailable");
    details.model = model.id;
    const beforeDispatch = () => {
      signal.throwIfAborted();
      if (!current(model) || !isCurrent(true)) {
        stale = true;
        throw new Error("Stale prediction");
      }
    };
    beforeDispatch();
    const reply = await cancellable(requestScope.run({ priority: 3, signal, singleAttempt: true, retryLimit: 0, reserveForegroundRpm,
      beforeDispatch: () => { beforeDispatch(); record("prediction.dispatch", trace); } },
      () => runtime.completeSimple(model, completionPrompt(content), {
        signal, reasoning: undefined, onPayload: predictionPayload, maxTokens: 128, maxRetries: 0,
        disableContinuation: true, cacheRetention: "none",
      })), signal);
    if (reply.usage?.totalTokens) {
      details.inputTokens = reply.usage.input + reply.usage.cacheRead + reply.usage.cacheWrite;
      details.outputTokens = reply.usage.output;
      record("prediction.inputTokens", trace, details.inputTokens);
      record("prediction.outputTokens", trace, details.outputTokens);
      if (reply.usage.reasoning !== undefined) {
        details.thinkingTokens = reply.usage.reasoning;
        record("prediction.thinkingTokens", trace, details.thinkingTokens);
      }
    }
    signal.throwIfAborted();
    if (stale || !current(model) || !isCurrent(false)) return finish("stale");
    if (reply.stopReason === "length") return finish("limit");
    if (reply.stopReason === "aborted") return finish("cancelled");
    if (reply.stopReason !== "stop") return finish("failed");
    const raw = reply.content.flatMap(part => part.type === "text" ? [part.text] : []).join("").trim();
    if (!raw || /^NONE[.。]?$/iu.test(raw)) return finish("empty");
    const text = cleanPrediction(raw, content);
    return text ? finish("ready", text) : finish("filtered");
  } catch {
    if (signal.aborted) return finish(timeout.aborted && signal.reason === timeout.reason ? "timeout" : "cancelled");
    return finish(stale ? "stale" : "failed");
  } finally {
    if (pending.get(sessionId) === controller) pending.delete(sessionId);
  }
}

export async function predictNext(...args: Parameters<typeof runPrediction>): Promise<string> {
  return (await runPrediction(...args)).text;
}
