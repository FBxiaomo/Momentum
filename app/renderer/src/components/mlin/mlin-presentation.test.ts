// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { renderMarkdownToHtml } from "../../lib/markdown";
import type { ChatMessage } from "../chat-utils";
import type { StreamEntry } from "../StreamPanel";
import { hasMlinReplay, type TurnPresentation } from "../chat-turn-presentation";
import {
  filterMlinEntries,
  filterMlinMessage,
  filterMlinMessages,
  sanitizeMlinErrorMessage,
  sanitizeMlinText,
  shouldHideMlinSystemMessage,
} from "./mlin-presentation";

describe("Mlin 展示白名单过滤层", () => {
  it("彻底剥离 thinking / tool_use / tool_result / tool_output / model_change / system / exit", () => {
    const entries: StreamEntry[] = [
      { kind: "thinking", text: "内部推理链不应显示", timestamp: 1 },
      { kind: "tool_use", id: "tu-1", name: "bash", input: { command: "ls -la" }, timestamp: 2, collapsed: false },
      { kind: "tool_output", toolUseId: "tu-1", text: "README.md\nsrc/", timestamp: 3 },
      { kind: "tool_result", toolUseId: "tu-1", name: "bash", content: "exit 0", isError: false, timestamp: 4 },
      { kind: "system", message: "internal system note", timestamp: 5 },
      { kind: "exit", code: 0, timestamp: 6 },
      {
        kind: "model_change",
        timestamp: 7,
        change: {
          id: "mc-1",
          from: { model: "a", provider: "p", thinkingLevel: "off" },
          to: { model: "b", provider: "p", thinkingLevel: "medium" },
        },
      },
      { kind: "text", text: "好的，我已经记下你的安排。", timestamp: 8 },
      { kind: "error", data: "网络暂时不可用，请稍后重试。\n完整输出: C:\\Users\\demo\\.momentum\\shell-logs\\1.log\n    at send (C:\\app\\index.ts:12:4)", timestamp: 9 },
    ];

    const filtered = filterMlinEntries(entries);
    expect(filtered).toEqual([
      { kind: "text", text: "好的，我已经记下你的安排。", timestamp: 8 },
      { kind: "error", data: "网络暂时不可用，请稍后重试。", timestamp: 9 },
    ]);
  });

  it("隐藏所有系统命令卡片与日志路径，剥离 details 中的技术展开字段", () => {
    const sysCard: ChatMessage = {
      id: 1,
      role: "user",
      customType: "system_message",
      details: { kind: "shell", logPath: "C:\\repo\\.momentum\\shell-logs\\run.log", collapsed: true },
      text: "[系统消息]-[后台命令]\n⏺ build - 失败\n完整输出: C:\\repo\\.momentum\\shell-logs\\run.log",
      timestamp: 100,
    };
    const userMsg: ChatMessage = {
      id: 2,
      role: "user",
      text: "帮我总结一下今天的重点\n完整输出: /tmp/.momentum/shell-logs/a.log",
      details: { collapsed: false, logPath: "/tmp/a.log", messageId: "m-2" },
      timestamp: 200,
    };

    expect(shouldHideMlinSystemMessage(sysCard)).toBe(true);
    expect(filterMlinMessage(sysCard)).toBeNull();
    expect(filterMlinMessages([sysCard, userMsg])).toHaveLength(1);

    const cleanedUser = filterMlinMessage(userMsg)!;
    expect(cleanedUser.text).toBe("帮我总结一下今天的重点");
    expect(cleanedUser.details).toEqual({ messageId: "m-2" });
  });

  it("不会误伤普通自然文本、列表与链接", () => {
    const normal = [
      "今天天气不错，我们把重点整理成三件事：",
      "1. 确认明天的会议时间",
      "2. 参考 https://example.com/guide 更新说明",
      "3. 等你确认后再继续下一步。",
    ].join("\n");
    expect(sanitizeMlinText(normal)).toBe(normal);
    expect(sanitizeMlinErrorMessage("请求超时，请检查网络后重试。")).toBe("请求超时，请检查网络后重试。");
  });

  it("hasMlinReplay 在 P1 中始终返回 false（不展示技术回放展开入口）", () => {
    const failedTurn: TurnPresentation = {
      key: "t-1",
      first: 0,
      last: 0,
      indices: [0],
      finalEntries: new Map(),
      failed: true,
      interrupted: true,
      hasModelChange: true,
    };
    const messages: ChatMessage[] = [{
      id: 1,
      role: "ai",
      timestamp: 1,
      entries: [{ kind: "tool_result", toolUseId: "x", content: "boom", isError: true, timestamp: 1 }],
    }];
    expect(hasMlinReplay(messages, failedTurn)).toBe(false);
  });

  it("清洗日志路径后，中文句号不会并入裸 URL 的 <a> href 或下划线文本", () => {
    const cleaned = sanitizeMlinText("参考 https://example.com/guide。\n完整输出: C:\\repo\\.momentum\\shell-logs\\1.log");
    expect(cleaned).toBe("参考 https://example.com/guide。");
    const html = renderMarkdownToHtml(cleaned);
    expect(html).toContain('<a href="https://example.com/guide"');
    expect(html).not.toContain("guide%E3%80%82");
    expect(html).toContain(">https://example.com/guide</a>。");
  });
});
