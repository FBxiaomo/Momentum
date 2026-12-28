/**
 * `agent:stream` 流式正文增量编码。
 *
 * 背景：桌面 `type: "message"` 的 partial 帧每帧都携带全量累计 `blocks`，长回复下流量与加解密
 * 成本呈 O(n²) 增长。本模块只针对已声明 `stream-delta` 能力的连接，把帧编码为「相对某个固定
 * 全量基线帧的增量」：前 `p` 块与基线完全一致，第 `p` 块（可选 `a`）做文本追加，再接 `t` 完整新块。
 *
 * 为什么可以用链式基线（每发一帧增量就推进基线到当前全文）：WS 传输层由 RemoteClient 严格
 * 校验 sequence 连续（跳号即断连，不会静默丢帧），且手机解码发生在 Worker 16ms 合并**之前**
 * 的逐帧回调里——解码器每消费一帧就把自己的基线推进到同一份最新 blocks，随后主线程合并
 * 已还原的全量帧不影响后续解码。若因异常断链（patch.b 与解码端当前基线序号不符），解码端
 * 拒绝拼接并等下一帧全量基线自愈。
 *
 * 基线只在发送全量帧时建立/刷新（首次、编码自检失败、块内容非纯文本增长，或每发送
 * {@link MAX_DELTAS_PER_BASELINE} 个增量后），接收端只需记住最近一次全量基线即可。
 */

export const STREAM_DELTA_CAPABILITY = "stream-delta";
const MAX_DELTAS_PER_BASELINE = 20;
const MAX_BASELINES = 64;

/**
 * 紧凑字段名（增量本身经常只有几十字节，长键名会吃掉收益）：
 * b = 参照的上一帧 eventSequence，p = 与该基线完全一致的前缀块数，a = 第 p 块 text 追加子串（可选），t = 新增完整块 tail。
 */
export interface StreamDeltaPatch {
  /** 参照的上一帧 eventSequence（链式游标；解码端当前基线序号不等于 b 时拒绝拼接） */
  b: number;
  p: number;
  a?: string;
  t: unknown[];
}

export function streamDeltaKey(sessionId: string, data: Record<string, unknown>): string {
  return `${sessionId}:${String(data.chatId ?? "")}:${String(data.runId ?? "run")}:${String(data.timestamp ?? "")}`;
}

/** 纯函数重建：与编码端共用同一规则，保证任意合法 patch 输出恒等于编码端 nextBlocks。 */
export function applyStreamDelta(baseBlocks: unknown[], patch: StreamDeltaPatch): unknown[] | null {
  if (!Number.isInteger(patch.p) || patch.p < 0 || patch.p > baseBlocks.length) return null;
  if (!Array.isArray(patch.t)) return null;
  const rebuilt = baseBlocks.slice(0, patch.p);
  if (patch.a !== undefined) {
    const target = baseBlocks[patch.p] as { text?: unknown } | undefined;
    if (!target || typeof target.text !== "string" || typeof patch.a !== "string") return null;
    rebuilt.push({ ...target, text: target.text + patch.a });
  }
  rebuilt.push(...patch.t);
  return rebuilt;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** 尝试为「第 prefix 块」构造文本追加；不满足纯文本前缀增长时返回 null。 */
function buildAppend(baseBlock: unknown, nextBlock: unknown): { a: string } | null {
  const base = asRecord(baseBlock);
  const next = asRecord(nextBlock);
  if (!base || !next || base.type !== "text" || next.type !== "text") return null;
  if (typeof base.text !== "string" || typeof next.text !== "string") return null;
  if (next.text.length <= base.text.length || !next.text.startsWith(base.text)) return null;
  const append = next.text.slice(base.text.length);
  // 除 text 外的字段（如 phase）若也变化，拼出的对象不会与 next 恒等；这里提前排除。
  if (JSON.stringify({ ...base, text: next.text }) !== JSON.stringify(next)) return null;
  return { a: append };
}

interface Baseline {
  /** 最近一次发出的帧的 eventSequence（链式基线位置） */
  eventSequence: number;
  /** 最近一次发出的完整 blocks（下一帧增量的参照物） */
  blocks: unknown[];
  /** 自上次全量基线以来连续发送的 delta 计数（跨链式推进累加，达到上限发全量重同步） */
  sentDeltas: number;
}

export class StreamDeltaEncoder {
  private readonly bases = new Map<string, Baseline>();

  /**
   * 输入一条 `agent:stream` 的 data 与该事件的全局 `eventSequence`，返回可发送的 data。
   * 返回对象不含 `blocks`（带 `streamDelta`）即增量帧，其余情况原样返回全量帧。
   */
  encode(sessionId: string, data: Record<string, unknown>, eventSequence: number): Record<string, unknown> {
    const key = streamDeltaKey(sessionId, data);
    const blocks = Array.isArray(data.blocks) ? data.blocks : null;
    if (data.type !== "message" || data.partial === false || !blocks || blocks.length === 0) {
      this.bases.delete(key);
      return data;
    }

    const base = this.bases.get(key);
    if (!base || base.sentDeltas >= MAX_DELTAS_PER_BASELINE) {
      this.rememberBaseline(key, { eventSequence, blocks, sentDeltas: 0 });
      return data;
    }
    const nextSentDeltas = base.sentDeltas + 1;

    let prefix = 0;
    while (prefix < base.blocks.length && prefix < blocks.length
      && JSON.stringify(base.blocks[prefix]) === JSON.stringify(blocks[prefix])) {
      prefix += 1;
    }

    const appendPart = buildAppend(base.blocks[prefix], blocks[prefix]);
    const patch: StreamDeltaPatch = appendPart
      ? { b: base.eventSequence, p: prefix, ...appendPart, t: blocks.slice(prefix + 1) }
      : { b: base.eventSequence, p: prefix, t: blocks.slice(prefix) };

    const rebuilt = applyStreamDelta(base.blocks, patch);
    // 编码端自检恒等才发增量；否则回退全量并把基线推进到当前帧，确保下一帧必有可靠基线。
    if (!rebuilt || JSON.stringify(rebuilt) !== JSON.stringify(blocks)) {
      this.rememberBaseline(key, { eventSequence, blocks, sentDeltas: 0 });
      return data;
    }

    const { blocks: _omitted, ...rest } = data;
    const deltaData = { ...rest, streamDelta: patch };
    // 只比较被替换的部分：data 其余公共字段在全量帧里同样要发。patch 大于等于 blocks 时回退全量并刷新基线。
    if (JSON.stringify(patch).length >= JSON.stringify(blocks).length) {
      this.rememberBaseline(key, { eventSequence, blocks, sentDeltas: 0 });
      return data;
    }
    // 链式推进基线到当前帧（发送端确信下一帧将通过同一条有序 WS 发出）
    base.eventSequence = eventSequence;
    base.blocks = blocks.map((b) => (b && typeof b === "object" ? { ...(b as Record<string, unknown>) } : b));
    base.sentDeltas = nextSentDeltas;
    return deltaData;
  }

  private rememberBaseline(key: string, baseline: Baseline): void {
    if (this.bases.size >= MAX_BASELINES && !this.bases.has(key)) {
      const oldest = this.bases.keys().next().value;
      if (oldest !== undefined) this.bases.delete(oldest);
    }
    // 深拷贝基线，防止后续事件原地修改 blocks 引用污染基线；深拷贝只发生在全量帧上。
    this.bases.set(key, {
      eventSequence: baseline.eventSequence,
      blocks: JSON.parse(JSON.stringify(baseline.blocks)) as unknown[],
      sentDeltas: baseline.sentDeltas,
    });
  }
}
