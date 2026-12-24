import { describe, expect, it } from "vitest";
import { desktopCodec, type DesktopFrame } from "./desktop-stream";

const msg = (thinking: string, text: string, overrides: Partial<DesktopFrame> = {}): DesktopFrame => ({
  sessionId: "s", chatId: "c", type: "message", partial: true, timestamp: 1,
  blocks: [{ type: "thinking", text: thinking }, { type: "text", text }], ...overrides,
});
describe("desktop transport for multi-part assistant messages", () => {
  it("transfers deltas without altering any block or metadata (500-frame fixture)", () => {
    const main = desktopCodec(), preload = desktopCodec();
    const thinking = "想".repeat(8192);
    let canonical = 0, encoded = 0, anchors = 0;
    for (let i = 1; i <= 500; i++) {
      const e = { ...msg(thinking, "回".repeat(i * 20)), activity: "text" };
      const packet = main.encode(e);
      expect(preload.decode(packet)).toEqual(e);
      canonical += Buffer.byteLength(JSON.stringify(e));
      encoded += Buffer.byteLength(JSON.stringify(packet));
      if (packet.baseFrame === undefined) anchors++;
    }
    expect(anchors).toBe(20); // initial keyframe and one full frame every 25 updates
    expect(encoded / canonical).toBeLessThan(0.06);
    console.info("Mixed reasoning/text desktop JSON bytes", { canonical, encoded, anchors });
  });
  it("keeps metadata edits and falls back on prefix rewrites, truncation, shape, or segment changes", () => {
    const main = desktopCodec(), preload = desktopCodec();
    const round = (e: DesktopFrame, delta: boolean) => {
      const p = main.encode(e);
      expect(p.baseFrame !== undefined).toBe(delta);
      expect(preload.decode(p)).toEqual(e);
    };
    round(msg("分析", "a"), false);
    const extra = msg("分析", "ab");
    extra.blocks![0]!.phase = "commentary";
    extra.blocks![1]!.phase = "final_answer";
    round(extra, true);
    round(msg("分析改写", "abc"), false);
    round(msg("分析改写", "a"), false);
    round(msg("分析改写", "b"), false);
    round(msg("分析改写", "bc", { timestamp: 2 }), false);
    round(msg("分析改写", "bcd", { timestamp: 2, chatId: "c2" }), false);
    round(msg("", "", { blocks: [{ type: "thinking", text: "思" }] }), false);
    round(msg("思", "abc"), false);
    round(msg("", "", { blocks: [{ type: "tool_use" }, { type: "text", text: "abc" }] }), false);
    round(msg("思", "abc"), false);
    round(msg("思", "终", { partial: false }), false);
    round(msg("思", "终章"), false);
    round({ type: "agent_settled", sessionId: "s" }, false);
    round(msg("思", "终章"), false);
  });
  it("never splices across a dropped frame, window reload, session switch, or interrupted stream", () => {
    const main = desktopCodec(), other = desktopCodec(), decoder = desktopCodec(), second = desktopCodec();
    const base = msg("思", "a");
    expect(decoder.decode(main.encode(base))).toEqual(base);
    main.encode(msg("思", "ab")); // lost in flight
    expect(decoder.decode(main.encode(msg("思", "abc")))).toBeUndefined();
    const independent = msg("思", "abcd");
    expect(second.decode(other.encode(independent))).toEqual(independent);
    const alien = msg("另", "窗", { sessionId: "b" });
    expect(decoder.decode(main.encode(alien))).toEqual(alien);
    for (let i = 4; i <= 25; i++)
      expect(decoder.decode(main.encode(msg("思", "abc" + "d".repeat(i))))).toBeUndefined();
    const next = msg("思", "abc" + "d".repeat(26));
    expect(decoder.decode(main.encode(next))).toEqual(next);
    main.clear(); decoder.clear(); // did-start-loading/new preload
    const restored = msg("原", "从历史恢复");
    expect(decoder.decode(main.encode(restored))).toEqual(restored);
    expect(decoder.decode(main.encode({ type: "turn_end", sessionId: "s" }))).toEqual({ type: "turn_end", sessionId: "s" });
    expect(main.encode(restored).baseFrame).toBeUndefined();
  });
  it("bounds retained text across all blocks, not just the active block", () => {
    const main = desktopCodec();
    const huge = msg("x".repeat(240 * 1024), "y".repeat(20 * 1024));
    main.encode(huge);
    expect(main.encode(huge).baseFrame).toBeUndefined();
    const many = msg("", "", { blocks: Array.from({ length: 65 }, () => ({ type: "text", text: "x" })) });
    main.encode(many);
    expect(main.encode(many)).toEqual(many);
  });
});
