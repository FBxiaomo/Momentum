import { expect, it, vi } from "vitest";
import type { Api, Context, Model } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxThinking } from "@earendil-works/pi-ai/providers/faux";
import { cancelBackgroundPrediction, cleanPrediction, predictionContext, predictionPayload, predictNext, runPrediction } from "./composer-prediction";
import { requestScope } from "./request-scheduler";
import { IMAGE_PATH_ONLY_NOTE } from "../../shared/image-context";

const model = { id: "chosen" } as Model<Api>;
const user = (content: string) => ({ role: "user" as const, content, timestamp: 0 });

it("limits input to recent visible dialogue, excluding tools, images and reasoning", () => {
  const text = predictionContext([user("old"), user("a"), user("b"),
    { role: "user", content: [fauxText("review"), { type: "image", data: "private", mimeType: "image/png" }], timestamp: 1 },
    { role: "toolResult", content: [fauxText("trace")], toolCallId: "id", toolName: "tool", isError: false, timestamp: 2 },
    fauxAssistantMessage([fauxThinking("private"), fauxText("done")])]);
  expect(text).toBe("user: a\nuser: b\nuser: review\nassistant: done");
  expect(predictionContext([user("no reply")])).toBe("");
});

it("不把附件路径和读取提示发给预测模型，也不以更早的文本替代纯附件消息", () => {
  const markers = "[File #1: C:\\home\\[draft]\\private.txt]\r\n[Image #2: /home/file.png]\r\n" + IMAGE_PATH_ONLY_NOTE;
  expect(predictionContext([user(markers + "\n继续\n审查"), fauxAssistantMessage("已完成")]))
    .toBe("user: 继续 审查\nassistant: 已完成");
  expect(predictionContext([user("旧问题"), fauxAssistantMessage("旧回复"), user(markers), fauxAssistantMessage("已完成")])).toBe("");
});

it("discards abstentions, formatting, approvals and long or hidden text", () => {
  for (const raw of ["NONE", "授权执行", "delete it", "line\nbreak", "x".repeat(100), "a\u200bb", "/run"]) {
    expect(cleanPrediction(raw)).toBe("");
  }
  expect(cleanPrediction("“再检查一下”")).toBe("再检查一下");
});

it("checks the current route before sending and after a single background request", async () => {
  let valid = false;
  const completeSimple = vi.fn(async () => {
    expect(requestScope.getStore()).toMatchObject({ priority: 3, singleAttempt: true, retryLimit: 0 });
    valid = false;
    return fauxAssistantMessage("再检查一下");
  });
  const run = () => predictNext("context", async () => ({ model, runtime: { completeSimple }, isCurrent: () => valid }),
    () => true, new AbortController());
  expect(await run()).toBe("");
  expect(completeSimple).not.toHaveBeenCalled();
  valid = true;
  expect(await run()).toBe("");
  expect(completeSimple).toHaveBeenCalledOnce();
  valid = true;
  completeSimple.mockResolvedValueOnce(fauxAssistantMessage("检查结果"));
  expect(await run()).toBe("检查结果");
});

it.each(["foreground", "timeout"])("请求实际派发后遇到 %s 时中止、释放并发位置且不重试", async reason => {
  let signal: AbortSignal | undefined;
  const completeSimple = vi.fn(() => {
    signal = requestScope.getStore()?.signal;
    return new Promise<never>(() => {});
  });
  const backend = async () => ({ model, runtime: { completeSimple }, isCurrent: () => true });
  const start = performance.now();
  const run = runPrediction("context", backend, () => true, new AbortController());
  await vi.waitFor(() => expect(signal?.aborted).toBe(false));
  expect(await predictNext("other", backend, () => true, new AbortController())).toBe("");
  if (reason === "foreground") cancelBackgroundPrediction();
  const report = await run;
  expect(report.outcome).toBe(reason === "timeout" ? "timeout" : "cancelled");
  if (reason === "timeout") expect(performance.now() - start).toBeGreaterThanOrEqual(9900);
  expect(report.text).toBe("");
  expect(signal?.aborted).toBe(true);
  if (reason === "timeout") expect(signal?.reason.name).toBe("TimeoutError");
  expect(completeSimple).toHaveBeenCalledOnce();
  const next = async () => ({ model, runtime: { completeSimple: async () => fauxAssistantMessage("请解释原因") }, isCurrent: () => true });
  expect(await predictNext("next", next, () => true, new AbortController())).toBe("请解释原因");
});

it.each(["这样就可以了。", "先到这里吧，谢谢！", "今天就到这，不用再继续。", "辛苦了", "Thanks, that's all for today.", "No further action needed."])(
  "用户明确收尾时不查模型也不发请求：%s", async message => {
    const context = predictionContext([user(message), fauxAssistantMessage("好的。")]);
    const backend = vi.fn();
    expect(context).toBe("");
    expect(await predictNext(context, backend, () => true, new AbortController())).toBe("");
    expect(backend).not.toHaveBeenCalled();
  },
);

it.each(["谢谢，另外再看一下布局。", "别停，继续比较", "请把‘谢谢’翻译成英文。", "只审查，不改代码，谢谢", "Thanks, please explain the error."])(
  "有未完请求时不会因礼貌措辞或引用结束语而跳过：%s", message => {
    expect(predictionContext([user(message), fauxAssistantMessage("还有两个边界没有覆盖")])).toContain(message);
  },
);

it("限制长对话的开销，并优先保留当前请求、中段约束和未解决的事项", () => {
  const pad = "普通信息".repeat(300);
  const context = predictionContext([
    user("项目背景" + pad + "仅做对比" + pad), fauxAssistantMessage("上轮大段明细" + pad),
    user("保留原功能"), fauxAssistantMessage("之前的一段回复" + pad),
    user("评估导入时间" + pad + "不要写入文件" + pad + "请列出结论"),
    fauxAssistantMessage("导入大表" + pad + "未验证峰值内存" + pad + "仍需对照"),
  ]);
  expect(context.length).toBeLessThanOrEqual(510);
  for (const part of ["仅做对比", "不要写入文件", "评估导入时间", "请列出结论", "未验证峰值内存", "仍需对照"]) {
    expect(context).toContain(part);
  }
  expect(context).not.toContain("上轮大段明细");
  expect(context).not.toContain("之前的一段回复");
});

it("指向上文的请求保留前一轮选项，但跳过代码块、未闭合围栏和旧指令", () => {
  const code = "\x60\x60\x60js\nconst hidden = 1;\n\x60\x60\x60";
  const context = predictionContext([
    user("只做只读评估"), fauxAssistantMessage("第一种用缓存，第二种用索引。"),
    user("第二个呢？\n" + code),
    fauxAssistantMessage("索引更快。\n~~~\n日志1\n~~~\n但尚未测试。\n~~~\n日志2"),
  ]);
  expect(context).toContain("第二种用索引");
  expect(context).toContain("只做只读评估");
  expect(context).toContain("但尚未测试");
  expect(context).not.toMatch(/hidden|日志|~~~/);
  expect(predictionContext([user("示例代码"), fauxAssistantMessage(code)])).toBe("");
});

it("丢弃助手口吻、无内容应答和两边的复述，不删掉用户提出的新要求", () => {
  const context = "user: 请记住本轮编号 QA-576。只做审查。\nassistant: 已修复重复保存，尚未进行回归测试。";
  for (const invalid of [
    "好的，那我先只针对登录页做性能审查，不做代码修改。", "好的，我接下来检查。", "我现在就安排测试。",
    "Okay, I'll test that.", "Let me check the results.", "明白了", "继续。", "Thanks!",
    "没有后续，故写NONE。", "用户下一句：帮我检查", "Next message: test it",
    "那现在需要我帮忙做相关测试吗？", "那需要我帮您梳理一下吗？", "好的，那我帮你核对。",
    "需要我补充CSV换行符问题的排查进展吗？", "你还需要我继续吗？", "Do you want me to verify it?",
    "需要我帮你整理方案吗？", "Would you like me to run the test?", "下次再聊。",
    "已修复重复保存，尚未进行回归测试。", "已修复重复保存 尚未进行回归测试", "只做审查", "请记住本轮编号QA-576。",
  ]) expect(cleanPrediction(invalid, context)).toBe("");
  for (const valid of ["我想知道哪个步骤最慢？", "我先问一下结果呢？", "列一下测试覆盖范围", "Can you reproduce that failure?"]) {
    expect(cleanPrediction(valid, context)).toBe(valid);
  }
});

it("重复回复被过滤后不再请求第二次", async () => {
  const content = predictionContext([user("修复进展如何？"), fauxAssistantMessage("第一步已完成。")]);
  const completeSimple = vi.fn(async () => fauxAssistantMessage("第一步已完成"));
  expect(await predictNext(content, async () => ({ model, runtime: { completeSimple }, isCurrent: () => true }),
    () => true, new AbortController())).toBe("");
  expect(completeSimple).toHaveBeenCalledOnce();
});

it("优先完整保留以前的约束与本轮未完成事项，避免截断后改变含义", () => {
  const scope = "不得直接修改原始文件，也不允许上传附件。";
  const open = "还没测大数据量的响应时间。";
  const context = predictionContext([
    user("统计响应速度。".repeat(10) + scope + "信息已经记录。".repeat(10)),
    fauxAssistantMessage("分析已完成。"),
    user("只给出后续的评估计划。"),
    fauxAssistantMessage("背景介绍。".repeat(40) + open + "已给出说明。".repeat(50)),
  ]);
  expect(context).toContain(scope);
  expect(context).toContain(open);
  expect(context).not.toContain("…");
});

it("多轮只发一次请求，明确区分旧约束与最新答复，不把角色前缀写入建议", async () => {
  const content = predictionContext([user("先不要改动文件"), fauxAssistantMessage("第一种是缓存，第二种是索引"),
    user("第二个呢？"), fauxAssistantMessage("还没测过索引体积")]);
  const completeSimple = vi.fn(async (_model: Model<Api>, _ctx: Context) => fauxAssistantMessage("估算一下索引大小"));
  const suggestion = await predictNext(content, async () => ({ model, runtime: { completeSimple }, isCurrent: () => true }),
    () => true, new AbortController());
  expect(completeSimple).toHaveBeenCalledOnce();
  expect(completeSimple.mock.calls[0]![1].messages).toEqual([{
    role: "user", timestamp: expect.any(Number), content: expect.stringMatching(/^背景：\nuser: 先不要改动文件\nassistant: 第一种是缓存，第二种是索引\n当前对话：\nuser: 第二个呢？\nassistant: 还没测过索引体积\nuser:$/u),
  }]);
  expect(suggestion).toBe("估算一下索引大小");
});

it("只从长答复提取确实未完成的部分，不把遵守范围当成建议改文件的理由", () => {
  const description = "当前比较了多种实现方案。".repeat(24);
  const request = user("仅做审查，先保留现有逻辑。");
  const text = predictionContext([request, fauxAssistantMessage(description + "还没验证导入顺序，也没有修改任何项目文件。")]);
  expect(text.endsWith("未决：还没验证导入顺序")).toBe(true);
  expect(text.match(/还没验证导入顺序/gu)).toHaveLength(1);
  expect(predictionContext([request, fauxAssistantMessage(description + "没有修改任何文件。")])).not.toContain("未决：");
});

it("审查阶段不建议执行实验或动手改代码，明确改变范围后可以提出新要求", () => {
  const only = "user: 目前只做审查。\nassistant: 还有两种方法没做实验。";
  expect(cleanPrediction("请完成那三组对照实验。", only)).toBe("");
  expect(cleanPrediction("直接修改导出代码", only)).toBe("");
  expect(cleanPrediction("完善对照实验的计划。", only)).toBe("完善对照实验的计划。");
  expect(cleanPrediction("如何修复这个问题？", only)).toBe("如何修复这个问题？");
  expect(cleanPrediction("请完成那三组对照实验。", only + "\nuser: 现在可以做实验了。\nassistant: 已有测试环境。")).toBe("请完成那三组对照实验。");
  const english = "user: Review only.\nassistant: Not yet tested.";
  expect(cleanPrediction("Run these tests.", english)).toBe("");
  expect(cleanPrediction("那现在能不能帮我直接改动代码？", only)).toBe("");
  expect(cleanPrediction("能不能帮我解释一下怎么改？", only)).toBe("能不能帮我解释一下怎么改？");
  const noEdits = "user: Review the pagination bug, no edits yet.\nassistant: A composite cursor could help.";
  expect(cleanPrediction("Can you add the unique ID to the cursor?", noEdits)).toBe("");
  expect(cleanPrediction("Could you please change the cursor?", noEdits)).toBe("");
  expect(cleanPrediction("Can you explain the change?", noEdits)).toBe("Can you explain the change?");
  expect(cleanPrediction("How would you run these tests?", english)).toBe("How would you run these tests?");
});

it("保留用户关心的具体结果和自然问法，不限制动词开头或固定的字数", async () => {
  const content = predictionContext([user("帮我看看保存时怎么会多出来一份"), fauxAssistantMessage("已防止重复写入，还没测。")]);
  const message = "那后续测试完麻烦告诉我结果，看看还有没有其他问题。";
  const completeSimple = vi.fn(async (_model: Model<Api>, _ctx: Context) => fauxAssistantMessage(message));
  const result = await predictNext(content, async () => ({ model, runtime: { completeSimple }, isCurrent: () => true }),
    () => true, new AbortController());
  expect(completeSimple.mock.calls[0]![1].systemPrompt).not.toMatch(/动词开头|动词写|\d+字内/u);
  expect(result).toBe(message);
  const english = "Can you test that composite cursor fix and share the results so we can confirm entries don't get skipped?";
  expect(cleanPrediction(english, content)).toBe(english);
  expect(cleanPrediction("那这个修复之后能稳定不出现双文件了吗？", content)).toBe("那这个修复之后能稳定不出现双文件了吗？");
});

it("仅对 NVIDIA Qwen 的兼容接口关闭思考，不改变主请求对象", () => {
  const selected = { api: "openai-completions", baseUrl: "https://integrate.api.nvidia.com/v1", id: "qwen/qwen4-35b-a3b" } as Model<Api>;
  const body = { reasoning_effort: "high", chat_template_kwargs: { enable_thinking: true, key: 1 } };
  expect(predictionPayload(body, selected)).toEqual({ chat_template_kwargs: { enable_thinking: false, key: 1 } });
  expect(body.chat_template_kwargs.enable_thinking).toBe(true);
  expect(body.reasoning_effort).toBe("high");
  expect(predictionPayload(body, { ...selected, id: "other" })).toBe(body);
  expect(predictionPayload(body, { ...selected, baseUrl: "https://example.invalid" })).toBe(body);
});

it("超过 2.5 秒的正常预测仍然成功，返回用量且不重复计算推理 Token", async () => {
  const completeSimple = vi.fn(async () => {
    await new Promise(resolve => setTimeout(resolve, 2650));
    const reply = fauxAssistantMessage("能再试试重复点击吗？");
    Object.assign(reply.usage, { input: 42, output: 12, reasoning: 3, cacheRead: 4, cacheWrite: 0, totalTokens: 58 });
    return reply;
  });
  const report = await runPrediction("context", async () => ({ model, runtime: { completeSimple }, isCurrent: () => true }),
    () => true, new AbortController());
  expect(report).toMatchObject({ outcome: "ready", inputTokens: 46, outputTokens: 12, thinkingTokens: 3 });
  expect(report.elapsedMs).toBeGreaterThanOrEqual(2500);
});
