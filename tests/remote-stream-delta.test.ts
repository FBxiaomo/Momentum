import { describe, expect, it } from "vitest";
import { StreamDeltaEncoder } from "../app/main/services/stream-delta";
import { StreamDeltaDecoder } from "../resources/em-mobile-web/src/transport/stream-delta";
import type { RemoteEvent } from "../resources/em-mobile-web/src/protocol/types";

function textFrame(text: string, runId = "r1", timestamp = 1000): Record<string, unknown> {
  return { type: "message", sessionId: "s1", chatId: "c1", runId, timestamp, partial: true, blocks: [{ type: "text", text, phase: "final_answer" }] };
}

function decodeThrough(
  encoder: StreamDeltaEncoder,
  decoder: StreamDeltaDecoder,
  data: Record<string, unknown>,
  seq: number,
): { sent: Record<string, unknown>; decoded: Record<string, unknown> | null; bytes: number; fullBytes: number } {
  const sent = encoder.encode("s1", data, seq);
  const wire: RemoteEvent = { channel: "agent:stream", data: sent, eventSequence: seq };
  const out = decoder.decode("s1", wire);
  return {
    sent,
    decoded: out ? out.data as Record<string, unknown> : null,
    bytes: JSON.stringify(sent).length,
    fullBytes: JSON.stringify(data).length,
  };
}

describe("agent:stream 桌面编码 → 手机 Worker 解码跨端互操作", () => {
  it("连续文本增长：首帧全量基线，后续增量还原逐帧精确等于原始 blocks，且总体积显著下降", () => {
    const encoder = new StreamDeltaEncoder();
    const decoder = new StreamDeltaDecoder();
    let text = "";
    let fullTotal = 0;
    let wireTotal = 0;
    let deltaCount = 0;

    for (let i = 0; i < 30; i++) {
      text += `第 ${i} 段增量内容，中文与 English mixed 🚀。\n`.repeat(20);
      const frame = textFrame(text);
      const r = decodeThrough(encoder, decoder, frame, 100 + i);
      expect(r.decoded).toEqual(dataOf(frame));
      // 第 20 个增量发出后下一帧（i === 21）编码端按设计重发全量基线自愈，其余后续帧均应为增量
      const periodicRefresh = i === 0 || i === 21;
      expect("streamDelta" in r.sent).toBe(!periodicRefresh);
      if ("streamDelta" in r.sent) deltaCount++;
      fullTotal += r.fullBytes;
      wireTotal += r.bytes;
    }
    expect(deltaCount).toBe(28);
    expect(wireTotal).toBeLessThan(fullTotal * 0.15);
  });

  it("Worker 合并前逐帧解码：链式增量逐帧还原，下游合并只留末帧仍精确等于末帧全文", () => {
    const encoder = new StreamDeltaEncoder();
    const decoder = new StreamDeltaDecoder();
    // 模拟 Worker 的 16ms 合并窗口：解码逐帧同步执行，还原结果入窗口后相邻合并只留最后一帧
    const windowFrames: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 6; i++) {
      const frame = textFrame(`开头 + 累计第 ${i} 段内容`);
      const r = decodeThrough(encoder, decoder, frame, 1 + i);
      expect(r.decoded).toEqual(frame);
      windowFrames.push(r.decoded!);
      if (windowFrames.length > 1) windowFrames.shift(); // 相邻同 run 合并只保留最后一帧
    }
    expect(windowFrames[0]).toEqual(textFrame("开头 + 累计第 5 段内容"));
  });

  it("链式游标断链保护：真实漏掉一帧增量后拒绝拼接后续断链帧，下一全量基线到达后自愈", () => {
    const encoder = new StreamDeltaEncoder();
    const decoder = new StreamDeltaDecoder();
    decodeThrough(encoder, decoder, textFrame("基线正文"), 10);

    // 编码器正常产出 seq 11（不喂给解码器，模拟链路丢失），随后喂 seq 12（其 b=11 与解码端基线 10 不符）
    encoder.encode("s1", textFrame("基线正文+第一段"), 11);
    const skipped = decodeThrough(encoder, decoder, textFrame("基线正文+第一段+第二段"), 12);
    expect(skipped.decoded).toBeNull();

    // 再下一帧 b=12 与解码端仍持有的基线 10 依旧不符，继续安全拒绝（不污染正文）
    const stillBroken = decodeThrough(encoder, decoder, textFrame("基线正文+第一段+第二段+第三段"), 13);
    expect(stillBroken.decoded).toBeNull();

    // 全量基线帧（回退或周期刷新产生）到达后，基线重新对齐恢复增量解码
    decoder.decode("s1", { channel: "agent:stream", eventSequence: 20, data: textFrame("全量恢复正文") });
    const after = decoder.decode("s1", { channel: "agent:stream", eventSequence: 21, data: { type: "message", partial: true, runId: "r1", timestamp: 1000, chatId: "c1", streamDelta: { b: 20, p: 0, a: "续写", t: [] } } });
    expect(after).not.toBeNull();
    expect((after!.data as { blocks: unknown[] }).blocks).toEqual([{ type: "text", text: "全量恢复正文续写", phase: "final_answer" }]);
  });

  it("新增工具块、phase 变化与消息结束：回退全量并重建基线，后续帧继续正确增量", () => {
    const encoder = new StreamDeltaEncoder();
    const decoder = new StreamDeltaDecoder();
    decodeThrough(encoder, decoder, textFrame("hello"), 1);

    // phase 改变：自检/append 条件不满足时回退全量，解码端仍拿到精确 blocks
    const phaseChanged: Record<string, unknown> = {
      ...textFrame("hello world"), blocks: [{ type: "text", text: "hello world", phase: "commentary" }],
    };
    const r1 = decodeThrough(encoder, decoder, phaseChanged, 2);
    expect(r1.decoded).toEqual(phaseChanged);

    // 纯文本继续增长 + 追加新工具块：增量还原精确
    const withTool: Record<string, unknown> = {
      ...phaseChanged,
      blocks: [
        { type: "text", text: "hello world again", phase: "commentary" },
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
      ],
    };
    const r2 = decodeThrough(encoder, decoder, withTool, 3);
    expect(r2.decoded).toEqual(withTool);

    // partial=false 终态帧原样透传并清基线；后续新消息 run 走新基线
    const finalFrame: Record<string, unknown> = { ...withTool, partial: false };
    const r3 = decodeThrough(encoder, decoder, finalFrame, 4);
    expect("streamDelta" in r3.sent).toBe(false);
    expect(r3.decoded).toEqual(finalFrame);
  });

  it("基线损坏或错配时解码器丢弃该中间帧而不产出错误正文", () => {
    const decoder = new StreamDeltaDecoder();
    // 没有先收基线直接收 delta：丢弃
    const orphan = decoder.decode("s1", {
      channel: "agent:stream",
      eventSequence: 5,
      data: { type: "message", partial: true, runId: "r", streamDelta: { b: 1, p: 0,  t: []  } },
    });
    expect(orphan).toBeNull();

    // 收到全量基线但 patch 声明的 baseEventSequence 不同：丢弃
    decoder.decode("s1", { channel: "agent:stream", eventSequence: 10, data: textFrame("base") });
    const mismatch = decoder.decode("s1", {
      channel: "agent:stream",
      eventSequence: 11,
      data: {
        type: "message", partial: true, ...{ runId: "r1", timestamp: 1000, chatId: "c1" },
        streamDelta: { b: 999, p: 1, a: "BAD",  t: []  },
      },
    });
    expect(mismatch).toBeNull();
  });
});

function dataOf(frame: Record<string, unknown>): Record<string, unknown> {
  return frame;
}
