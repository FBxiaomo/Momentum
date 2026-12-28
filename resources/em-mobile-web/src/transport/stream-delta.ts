import type { RemoteEvent } from '../protocol/types';

/**
 * 桌面 `stream-delta` 编码的对端解码器（规则与桌面 `app/main/services/stream-delta.ts` 一一对应）。
 *
 * 解码发生在 Worker 内、16ms 帧合并之前：增量帧在这里被还原成携带全量 `blocks` 的普通帧，
 * 下游 `isMergeableStream`、主线程 `frames.defer` 和消息渲染逻辑零改动。
 * 旧桌面不发增量（无 `streamDelta` 字段）时原样透传；未声明能力的客户端桌面也不会发增量。
 */

export interface StreamDeltaPatch {
  b: number;
  p: number;
  a?: string;
  t: unknown[];
}

interface Baseline {
  eventSequence: number;
  blocks: unknown[];
}

function streamDeltaKey(sessionId: string, data: Record<string, unknown>): string {
  return `${sessionId}:${String(data.chatId ?? '')}:${String(data.runId ?? 'run')}:${String(data.timestamp ?? '')}`;
}

export function applyStreamDelta(baseBlocks: unknown[], patch: StreamDeltaPatch): unknown[] | null {
  if (!Number.isInteger(patch.p) || patch.p < 0 || patch.p > baseBlocks.length) return null;
  if (!Array.isArray(patch.t)) return null;
  const rebuilt = baseBlocks.slice(0, patch.p);
  if (patch.a !== undefined) {
    const target = baseBlocks[patch.p] as { text?: unknown } | undefined;
    if (!target || typeof target.text !== 'string' || typeof patch.a !== 'string') return null;
    rebuilt.push({ ...target, text: target.text + patch.a });
  }
  rebuilt.push(...patch.t);
  return rebuilt;
}

export class StreamDeltaDecoder {
  private readonly bases = new Map<string, Baseline>();

  clear(): void {
    this.bases.clear();
  }

  /**
   * sessionId 取外层 envelope.sessionId（RemoteEvent 本身不带该字段）。
   * 必须在 Worker 帧合并之前逐帧调用：每次成功解码都会把内部基线推进到最新 blocks。
   * 若返回 null（基线缺失或链式序号断链），该帧及后续断链 delta 都会被拒绝，直到下一帧
   * 全量基线帧（编码端每 20 帧或回退时必发）自动重建基线自愈。
   */
  decode(sessionId: string, event: RemoteEvent): RemoteEvent | null {
    if (event.channel !== 'agent:stream' || !event.data || typeof event.data !== 'object') return event;
    const data = event.data as Record<string, unknown>;
    if (data.type !== 'message') return event;
    return this.decodeBlocksEvent(event, data, sessionId);
  }

  private decodeBlocksEvent(event: RemoteEvent, data: Record<string, unknown>, sessionId: string): RemoteEvent | null {
    const key = streamDeltaKey(sessionId, data);
    if (Array.isArray(data.blocks)) {
      if (data.partial !== false && typeof event.eventSequence === 'number') {
        if (this.bases.size >= 64 && !this.bases.has(key)) {
          const oldest = this.bases.keys().next().value;
          if (oldest !== undefined) this.bases.delete(oldest);
        }
        this.bases.set(key, { eventSequence: event.eventSequence, blocks: data.blocks });
      } else {
        this.bases.delete(key);
      }
      return event;
    }

    const rawPatch = data.streamDelta;
    if (!rawPatch || typeof rawPatch !== 'object') return event;
    const patch = rawPatch as StreamDeltaPatch;
    const base = this.bases.get(key);
    if (!base || typeof event.eventSequence !== 'number' || base.eventSequence !== patch.b) return null;
    const blocks = applyStreamDelta(base.blocks, patch);
    if (!blocks) return null;
    // 链式推进：下一帧增量将以本帧的 eventSequence / blocks 为参照
    base.eventSequence = event.eventSequence;
    base.blocks = blocks;
    const { streamDelta: _omitted, ...rest } = data;
    return { ...event, data: { ...rest, blocks } };
  }
}
