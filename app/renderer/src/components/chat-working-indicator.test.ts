import { describe, expect, it } from "vitest";
import type { StatusSignal } from "../stores/status-store";
import type { ChatMessage } from "./chat-utils";
import { turnHasOutput, workingIndicatorLabel, workingIndicatorDetail as indicatorPresentation } from "./chat-working-indicator";
import { uiI18n, uiText } from "../lib/i18n";

const user = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: 1, role: "user", timestamp: 1, text: "问题", ...over });
const ai = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: 2, role: "ai", timestamp: 2, ...over });
const signal = (id: string, text: string, seq: number): StatusSignal => ({ id, text, seq });
const toolSignal = (name: string, args: Record<string, unknown> = {}, seq = 1, id = "tool:1"): StatusSignal =>
  ({ id, text: "", seq, tool: { name, args } });
const base = { busy: true, hasOutput: false } as const;
const workingIndicatorDetail = (input: Parameters<typeof indicatorPresentation>[0]) =>
  indicatorPresentation(input)?.text ?? "";

describe("workingIndicatorLabel（对齐 Kimi WorkingIndicator）", () => {
  it("空闲、已停止、压缩中不显示标签", () => {
    expect(workingIndicatorLabel({ busy: false, hasOutput: true })).toBe("");
    expect(workingIndicatorLabel({ ...base, stopped: true })).toBe("");
    expect(workingIndicatorLabel({ ...base, compacting: true })).toBe("");
  });

  it("运行中按本轮是否已有输出切换请求中/工作中", () => {
    expect(workingIndicatorLabel(base)).toBe("请求中…");
    expect(workingIndicatorLabel({ ...base, hasOutput: true })).toBe("工作中…");
  });

  it("停止与重试沿用状态信号文案，停止优先", () => {
    expect(workingIndicatorLabel({ ...base, signals: [signal("retry", "第 1 次重试（最多 5 次）", 1)] }))
      .toBe("第 1 次重试（最多 5 次）");
    expect(workingIndicatorLabel({
      ...base, hasOutput: true,
      signals: [signal("retry", "重试中", 1), signal("stopping", "正在停止", 2)],
    })).toBe("正在停止");
  });
});

describe("workingIndicatorLabel（实验室新版页面）", () => {
  const labs = { ...base, labsNewUi: true } as const;

  it("尚无输出显示启动中，已有输出显示进行中", () => {
    expect(workingIndicatorLabel(labs)).toBe("启动中");
    expect(workingIndicatorLabel({ ...labs, hasOutput: true })).toBe("进行中");
  });

  it("只有通用 request 信号时保留概括状态，不显示其具体文案", () => {
    const signals = [signal("request", "正在思考...", 1)];
    expect(workingIndicatorLabel({ ...labs, signals })).toBe("启动中");
    expect(workingIndicatorLabel({ ...labs, hasOutput: true, signals })).toBe("进行中");
  });

  it("状态栏展示具体阶段（工具、慢请求、停止）时底部仍保留概括状态，不复读具体文案", () => {
    expect(workingIndicatorLabel({ ...labs, hasOutput: true, signals: [signal("tool:1", "正在运行命令", 1)] })).toBe("进行中");
    expect(workingIndicatorLabel({ ...labs, signals: [signal("retry", "等待模型响应… · 已等待 30 秒", 1)] })).toBe("启动中");
    expect(workingIndicatorLabel({ ...labs, hasOutput: true, signals: [signal("retry", "第 1 次重试", 1), signal("stopping", "正在停止", 2)] })).toBe("进行中");
    expect(workingIndicatorLabel({ ...labs, hasOutput: true, signals: [signal("tool:1", "正在运行命令", 1)] })).not.toContain("正在运行命令");
  });

  it("等待用户回复、空闲、停止或压缩时不显示标签", () => {
    expect(workingIndicatorLabel({ ...labs, waitingUser: true })).toBe("");
    expect(workingIndicatorLabel({ ...labs, busy: false })).toBe("");
    expect(workingIndicatorLabel({ ...labs, stopped: true })).toBe("");
    expect(workingIndicatorLabel({ ...labs, compacting: true })).toBe("");
  });

  it("英文界面使用同一组阶段词", async () => {
    const { uiI18n } = await import("../lib/i18n");
    const original = uiI18n.language;
    try {
      await uiI18n.changeLanguage("en");
      expect(workingIndicatorLabel(labs)).toBe("Starting");
      expect(workingIndicatorLabel({ ...labs, hasOutput: true })).toBe("Working");
    } finally { await uiI18n.changeLanguage(original); }
  });
});

describe("workingIndicatorDetail（实验室动作短句）", () => {
  it("工具动作映射为易读的进行时短句", () => {
    expect(workingIndicatorDetail({ signals: [toolSignal("read", { path: "a.ts" })] })).toBe("正在读取 a.ts");
    expect(workingIndicatorDetail({ signals: [toolSignal("edit", { path: "a.ts" })] })).toBe("正在编辑 a.ts");
    expect(workingIndicatorDetail({ signals: [toolSignal("grep", { pattern: "x" })] })).toBe("正在搜索 . 中的“x”");
    expect(workingIndicatorDetail({ signals: [toolSignal("web_search", { query: "m3" })] })).toBe("正在搜索网页 m3");
    expect(workingIndicatorDetail({ signals: [toolSignal("bash", { command: "npm test" })] })).toBe("正在运行命令 npm test");
    expect(workingIndicatorDetail({ signals: [toolSignal("ls", { path: "." })] })).toBe("正在列出文件 .");
    expect(workingIndicatorDetail({ signals: [toolSignal("task", { description: "复核" })] })).toBe("正在委派任务 复核");
    expect(workingIndicatorDetail({ signals: [toolSignal("generate_image", { output_path: "assets/hero" })] })).toBe("正在处理图片 hero");
  });

  it("取最新的工具信号，嵌套子工具动作覆盖父工具", () => {
    const signals = [
      toolSignal("task", { description: "复核" }, 1, "tool:1"),
      toolSignal("web_search", { query: "m3" }, 2, "tool:1/nested"),
    ];
    expect(workingIndicatorDetail({ signals })).toBe("正在搜索网页 m3");
  });

  it("并行工具显示真实数量和最新活动，结束后回到剩余活动", () => {
    const parent = toolSignal("task", {}, 3, "tool:1");
    const nested = toolSignal("read", { path: "src/a.ts" }, 2, "tool:1/child");
    const shell = toolSignal("bash", { command: "npm test" }, 4, "tool:2");
    expect(workingIndicatorDetail({ signals: [parent, nested, shell] })).toBe("2 项并行 · 正在运行命令 npm test");
    expect(workingIndicatorDetail({ signals: [parent, nested] })).toBe("正在读取 a.ts");
  });

  it("命令与路径悬停保留原始参数，缺失参数时回退通用状态", () => {
    const command = "Get-ChildItem\n-Force";
    expect(indicatorPresentation({ signals: [toolSignal("powershell", { command })] })).toEqual({
      text: "正在运行命令 Get-ChildItem -Force", fullText: "正在运行命令 " + command,
    });
    expect(indicatorPresentation({ signals: [toolSignal("read", { path: "src/a.ts" })] })).toEqual({
      text: "正在读取 a.ts", fullText: "正在读取 src/a.ts",
    });
    expect(workingIndicatorDetail({ signals: [toolSignal("bash")] })).toBe("正在运行命令");
    expect(workingIndicatorDetail({ signals: [toolSignal("read", { path: " " })] })).toBe("正在查看文件");
    expect(workingIndicatorDetail({ signals: [toolSignal("web_search", { query: 42 })] })).toBe("正在搜索网页");
    expect(workingIndicatorDetail({ signals: [toolSignal("grep", { pattern: " " })] })).toBe("正在搜索文件");
    expect(workingIndicatorDetail({ signals: [toolSignal("bash", { command: "\n " })] })).toBe("正在运行命令");
  });

  it("记忆与经验工具用正在加具体动作", () => {
    expect(workingIndicatorDetail({ signals: [toolSignal("memory", { action: "search", query: "偏好" })] })).toBe("正在搜索记忆 偏好");
    expect(workingIndicatorDetail({ signals: [toolSignal("learn", {})] })).toBe("正在保存经验");
  });

  it("模型侧阶段转成思考、回复、处理等短句；等待模型响应不猜测动作", () => {
    expect(workingIndicatorDetail({ signals: [signal("request", uiText("ui.ChatPanel.waitingForModel"), 1)] })).toBe("");
    expect(workingIndicatorDetail({ signals: [signal("request", uiText("ui.ChatPanel.thinking"), 1)] })).toBe("正在思考");
    expect(workingIndicatorDetail({ signals: [signal("request", uiText("ui.ChatPanel.processing"), 1)] })).toBe("正在处理");
    expect(workingIndicatorDetail({ signals: [{ id: "request", text: uiText("pi.responding"), seq: 1, phase: "text" }] })).toBe("正在回复");
  });

  it("停止、重试、压缩存在时不输出动作短句，让状态栏独自承担", () => {
    expect(workingIndicatorDetail({ signals: [signal("retry", "等待模型响应… · 已等待 30 秒", 2), toolSignal("read", { path: "a.ts" }, 1)] })).toBe("");
    expect(workingIndicatorDetail({ signals: [signal("stopping", "正在停止", 2), toolSignal("read", { path: "a.ts" }, 1)] })).toBe("");
    expect(workingIndicatorDetail({ signals: [signal("compact", "正在整理上下文…", 1)] })).toBe("");
  });

  it("没有工具且状态栏在展示其他具体信号时让位；空信号返回空串", () => {
    const thinking = signal("request", uiText("ui.ChatPanel.thinking"), 1);
    expect(workingIndicatorDetail({ signals: [thinking, signal("error", "请求超时", 2)] })).toBe("");
    expect(workingIndicatorDetail({ signals: [] })).toBe("");
  });

  it("英文界面使用同一组动作语义", async () => {
    const original = uiI18n.language;
    try {
      await uiI18n.changeLanguage("en");
      expect(workingIndicatorDetail({ signals: [toolSignal("read", { path: "a.ts" })] })).toBe("Reading a.ts");
      expect(workingIndicatorDetail({ signals: [toolSignal("web_search", { query: "m3" })] })).toBe("Searching the web m3");
      expect(workingIndicatorDetail({ signals: [signal("request", uiText("ui.ChatPanel.thinking"), 1)] })).toBe("Thinking");
    } finally { await uiI18n.changeLanguage(original); }
  });
});

describe("turnHasOutput", () => {
  it("只看最后一条真实用户消息之后的助手输出", () => {
    expect(turnHasOutput([user(), ai({ text: "回答" })])).toBe(true);
    expect(turnHasOutput([ai({ text: "回答" }), user()])).toBe(false);
    expect(turnHasOutput([user(), ai({ text: "回答" }), user()])).toBe(false);
  });

  it("thinking / tool_use / 非空 text 条目算输出，空白文本与系统消息不算", () => {
    expect(turnHasOutput([user(), ai({ entries: [{ kind: "thinking", text: "想", timestamp: 3 }] })])).toBe(true);
    expect(turnHasOutput([user(), ai({ entries: [{ kind: "tool_use", name: "read", input: {}, timestamp: 3, collapsed: false }] })])).toBe(true);
    expect(turnHasOutput([user(), ai({ entries: [{ kind: "text", text: "   ", timestamp: 3 }] })])).toBe(false);
    expect(turnHasOutput([ai({ customType: "system_message", text: "系统" })])).toBe(false);
  });
});
