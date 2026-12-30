import { describe, expect, it } from "vitest";
import { androidConversation, androidStreamFrame, mergeAndroidExecution } from "./remote-android-execution";

type Row = Parameters<typeof androidConversation>[0][number];
const row = (type: Row["type"], uuid: string, message: unknown): Row =>
  ({ type, uuid, session_id: "s", message, parent_tool_use_id: null });
const user = row("user", "u", { content: "请检查" });
const hidden = "private-output";
const command = { type: "tool_use", name: "powershell", id: "private-tool-id", input: { command: hidden } };
const request = row("assistant", "a", { content: [
  { type: "thinking", thinking: hidden }, { type: "text", text: "开始检查", textSignature: hidden }, command,
] });
const result = row("toolResult", "t", {
  toolName: command.name, toolCallId: command.id, content: [{ type: "text", text: hidden }], durationMs: 56,
});
const answer = row("assistant", "b", { content: [{ type: "text", text: "已检查" }], details: { input: hidden } });

describe("Android 公开执行进度", () => {
  it("首步前失败只显示结果，不凭空添加操作或泄露 SDK 错误", () => {
    const failed = row("assistant", "err", { content: [], stopReason: "error", errorMessage: hidden });
    const history = androidConversation([user, failed], false, false, []);
    expect(history.visible).toHaveLength(1);
    expect(history.visible[0]?.execution).toEqual({ phase: "failed", steps: [] });
    expect(JSON.stringify(history)).not.toContain(hidden);
  });
  it("聚合工具开始、结束与实际结果，保留可见的中间文字，绝不回传工具输入或输出", () => {
    const events = [
      { type: "tool_progress", toolCallId: command.id, toolName: command.name, toolArgs: command.input },
      { type: "tool_progress", toolCallId: command.id, toolName: command.name, deltaText: hidden },
      { type: "tool_done", toolCallId: command.id, toolName: command.name, durationMs: 56 },
      { type: "tool_result", toolCallId: command.id, toolName: command.name, content: hidden, isError: true },
      { type: "turn_start" },
      { type: "tool_progress", toolCallId: "r", toolName: "read", toolArgs: { path: hidden } },
    ];
    const live = androidConversation([user, request, result], true, false, events);
    expect(live.visible.map(v => v.uuid)).toEqual(["u", "a"]);
    expect(live.execution?.steps).toMatchObject([
      { kind: "command", state: "failed", durationMs: 56 }, { kind: "read", state: "running" },
    ]);
    expect(live.visible.every(item => item.execution === undefined)).toBe(true);
    expect(JSON.stringify(live)).toContain("开始检查");
    expect(JSON.stringify(live)).not.toContain("private-");
    expect(androidStreamFrame(events[1]!)).toBeNull();
    expect(androidStreamFrame(events[0]!)).toMatchObject({
      type: "execution", execution: { phase: "running", steps: [{ id: live.execution?.steps[0]?.id, kind: "command" }] },
    });
    const after = androidConversation([user, request, result, answer], false, false, events);
    expect(after.execution).toBeUndefined();
    expect(after.visible.map(entry => entry.uuid)).toEqual(["u", "a", "b"]);
    expect(after.visible.at(-1)?.execution).toEqual({
      phase: "done", steps: [{ id: live.execution?.steps[0]?.id, kind: "command", state: "done", durationMs: 56 }],
    });
    expect(JSON.stringify(after)).toContain("已检查");
    expect(JSON.stringify(after)).not.toContain("private-");
    expect(JSON.stringify(request)).toContain(hidden);
  });

  it("按实际用户轮次隔离历史、嵌套调用与待答状态，同 ID 的重复事件不能重算", () => {
    const nested = { type: "nested_tool", parentToolCallId: command.id, toolCallId: "c1", toolName: "edit",
      toolArgs: { path: hidden }, nestedPhase: "start" };
    const frame = { type: "tool_result", toolCallId: command.id, toolName: "codemode", nestedCalls: {
      calls: [{ id: "c1", name: "edit", status: "ok", arguments: { path: hidden } },
        { id: "c2", name: hidden, status: "error", error: hidden }],
    } };
    const events = [nested, { ...nested, nestedPhase: "end" }, frame, frame];
    const execution = mergeAndroidExecution(undefined, events);
    expect(execution?.steps).toHaveLength(3);
    expect(execution?.steps.filter(s => s.kind === "edit")).toMatchObject([{ state: "done" }]);
    expect(execution?.steps.filter(s => s.kind === "tool")).toMatchObject([{ state: "failed" }]);
    expect(JSON.stringify(events.map(androidStreamFrame))).not.toContain("private-");
    expect(mergeAndroidExecution(execution, events)).toEqual(execution);
    const waiting = androidConversation([user, request, result, answer, row("user", "u2", { content: "再确认" })],
      true, true, [...events, { type: "turn_end" }, { type: "turn_start" },
        { type: "tool_progress", toolName: "ask_user", toolCallId: "a2" }]);
    expect(waiting.visible[2]?.execution?.steps).toHaveLength(1);
    expect(waiting.execution).toMatchObject({ phase: "waiting", steps: [{ kind: "ask", state: "running" }] });
  });

  it("已停止和未确认的工具不会被当成成功，纯图片、早期字符串消息依然可见", () => {
    const image = { type: "image", data: "base64", mimeType: "image/png" };
    const failed = row("assistant", "end", { content: [command], stopReason: "aborted" });
    const project = androidConversation([user, failed, row("user", "2", "new"),
      row("assistant", "image", { content: [image] })], false, false, []);
    expect(project.visible.map(e => e.uuid)).toEqual(["u", "2", "image"]);
    expect(project.visible[0]?.execution).toMatchObject({ phase: "stopped", steps: [{ state: "unconfirmed" }] });
    expect(project.visible.at(-1)?.message).toMatchObject({ content: [image] });
  });

  it("长轮次限制结束明细数量，较早操作的精确分项统计和失败数保留", () => {
    const operations = Array.from({ length: 68 }, (_, i) => row("toolResult", "r-" + i, {
      toolName: i % 2 ? "bash" : "read", toolCallId: "id-" + i, isError: i % 11 === 0,
    }));
    const complete = androidConversation([user, ...operations, answer], false, false, []);
    expect(complete.visible).toHaveLength(2);
    const summary = complete.visible.at(-1)?.execution;
    expect(summary?.earlier).toEqual({ command: 22, read: 22 });
    expect(summary?.earlierFailures).toBe(4);
    expect(summary?.steps).toHaveLength(24);
  });

  it("丢弃不显示的原始事件与推理帧，公开文字增量只透传白名单字段", () => {
    expect(androidStreamFrame({ type: "message", partial: true, blocks: [{ type: "thinking", text: hidden }] })).toBeNull();
    expect(androidStreamFrame({ type: "unrecognized", payload: hidden })).toBeNull();
    expect(androidStreamFrame({ type: "error", message: hidden })).toEqual({ type: "error" });
    const safe = androidStreamFrame({ type: "message", partial: true, blocks: [
      { type: "thinking", text: hidden }, command, { type: "text", text: "展示", hidden },
    ], usage: hidden, raw: hidden });
    expect(safe).toEqual({ type: "message", partial: true, blocks: [{ type: "text", text: "展示" }] });
  });
});
