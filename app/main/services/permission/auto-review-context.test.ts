import { describe, expect, it } from "vitest";
import { extractReviewContext } from "./auto-review-context";

/**
 * 审查上下文的提取契约。
 *
 * 这个函数是「审查器为什么可能误拒」的关键：拿不到用户目标时审查只能保守拒绝。
 * 因此它必须做到两件事——从真实条目形状里稳定取出目标与动作，且对畸形输入绝不抛错。
 */

function message(role: string, content: unknown, toolName?: string) {
  return { type: "message", message: { role, content, toolName } };
}

describe("审查上下文：目标与动作", () => {
  it("取最近一条 user 消息作为用户目标", () => {
    const entries = [
      message("user", "帮我整理下载文件夹"),
      message("assistant", "好的"),
      message("user", "现在把结果导出到 D 盘的 reports 目录"),
      message("assistant", "明白"),
    ];
    expect(extractReviewContext(entries)?.userGoal).toBe("现在把结果导出到 D 盘的 reports 目录");
  });

  it("只采集本轮 Pi 工具调用，不带上轮操作或模型推理", () => {
    expect(extractReviewContext([
      message("assistant", [{ type: "toolCall", name: "bash", arguments: { command: "old" } }]),
      message("user", "export"),
      message("assistant", [{ type: "thinking", thinking: "hidden" },
        { type: "toolCall", name: "read", arguments: { path: "input" } },
        { type: "toolCall", name: "write", arguments: { path: "output" } }]),
    ])).toEqual({ userGoal: "export", recentActions: "read(input)、write(output)" });
  });

  it("按执行顺序列出最近动作", () => {
    const entries = [
      message("assistant", [{ type: "tool_use", input: { command: "npm run build" } }], "bash"),
      message("assistant", [{ type: "tool_use", input: { file_path: "D:\\reports\\a.csv" } }], "write"),
      message("assistant", "完成了"),
    ];
    expect(extractReviewContext(entries)?.recentActions).toBe("bash(npm run build)、write(D:\\reports\\a.csv)");
  });

  it("动作数量有上限，不会把整轮记录搬给审查器", () => {
    const entries = Array.from({ length: 12 }, (_, index) =>
      message("assistant", [{ type: "tool_use", input: { command: `cmd-${index}` } }], "bash"));
    const actions = extractReviewContext(entries)?.recentActions ?? "";
    expect(actions.split("、")).toHaveLength(6);
    // 保留的是最近的 6 条。
    expect(actions).toContain("cmd-11");
  });

  it("超长目标截断，避免把整段需求塞进审查提示词", () => {
    const goal = "长".repeat(600);
    const context = extractReviewContext([message("user", goal)]);
    expect(context?.userGoal?.length).toBeLessThanOrEqual(401);
  });
});

describe("审查上下文：容错", () => {
  it("非数组输入返回 undefined", () => {
    for (const value of [null, undefined, "x", 42, {}]) expect(extractReviewContext(value)).toBeUndefined();
  });

  it("畸形条目不抛错", () => {
    const entries = [null, {}, { type: "message" }, { type: "message", message: null }, { type: "other", message: { role: "user", content: "x" } }];
    expect(() => extractReviewContext(entries)).not.toThrow();
    expect(extractReviewContext(entries)).toBeUndefined();
  });

  it("空会话返回 undefined，而不是空对象", () => {
    expect(extractReviewContext([])).toBeUndefined();
  });

  it("只有工具调用没有用户消息时，仍然给出动作", () => {
    const entries = [message("assistant", [{ type: "tool_use", input: { path: "/tmp/a" } }], "write")];
    const context = extractReviewContext(entries);
    expect(context?.userGoal).toBeUndefined();
    expect(context?.recentActions).toBe("write(/tmp/a)");
  });

  it("工具名也可从条目顶层取", () => {
    const entries = [{ type: "message", toolName: "read", message: { role: "assistant", content: [] } }];
    expect(extractReviewContext(entries)?.recentActions).toBe("read");
  });
});
