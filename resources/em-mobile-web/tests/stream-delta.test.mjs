import assert from 'node:assert/strict';
import test from 'node:test';
import { StreamDeltaDecoder, applyStreamDelta } from '../src/transport/stream-delta.ts';

test('applyStreamDelta 按参照基线重建文本追加与新增块', () => {
  const base = [{ type: 'text', text: 'abc' }, { type: 'thinking', text: 't' }];
  const out = applyStreamDelta(base, { b: 1, p: 0, a: 'def', t: base.slice(1) });
  assert.deepEqual(out, [{ type: 'text', text: 'abcdef' }, { type: 'thinking', text: 't' }]);
  assert.equal(base[0].text, 'abc');
  assert.equal(applyStreamDelta(base, { b: 1, p: 5, t: [] }), null);
});

test('链式增量逐帧推进精确还原；断链返回 null 且不污染基线，全量帧到达后自愈', () => {
  const decoder = new StreamDeltaDecoder();
  const baseBlocks = [{ type: 'text', text: 'start', phase: 'final_answer' }];
  const baseEvent = decoder.decode('s1', {
    channel: 'agent:stream',
    eventSequence: 10,
    data: { type: 'message', sessionId: 's1', chatId: 'c', runId: 'r', timestamp: 5, partial: true, blocks: baseBlocks },
  });
  assert.deepEqual(baseEvent.data.blocks, baseBlocks);

  const d11 = decoder.decode('s1', {
    channel: 'agent:stream', eventSequence: 11,
    data: { type: 'message', partial: true, runId: 'r', timestamp: 5, chatId: 'c',
      streamDelta: { b: 10, p: 0, a: '-one', t: [] } },
  });
  assert.deepEqual(d11.data.blocks, [{ type: 'text', text: 'start-one', phase: 'final_answer' }]);

  const d12 = decoder.decode('s1', {
    channel: 'agent:stream', eventSequence: 12,
    data: { type: 'message', partial: true, runId: 'r', timestamp: 5, chatId: 'c',
      streamDelta: { b: 11, p: 0, a: '-two', t: [] } },
  });
  assert.deepEqual(d12.data.blocks, [{ type: 'text', text: 'start-one-two', phase: 'final_answer' }]);
  assert.equal(d12.data.streamDelta, undefined);

  // 断链（b=99 与当前基线 12 不符）拒绝拼接且不推进基线
  const bad = decoder.decode('s1', {
    channel: 'agent:stream', eventSequence: 99,
    data: { type: 'message', partial: true, runId: 'r', timestamp: 5, chatId: 'c',
      streamDelta: { b: 99, p: 0, a: 'CORRUPT', t: [] } },
  });
  assert.equal(bad, null);

  // 全量帧刷新基线后下一链式帧恢复精确还原
  decoder.decode('s1', {
    channel: 'agent:stream', eventSequence: 20,
    data: { type: 'message', partial: true, runId: 'r', timestamp: 5, chatId: 'c', blocks: [{ type: 'text', text: 'reset' }] },
  });
  const ok = decoder.decode('s1', {
    channel: 'agent:stream', eventSequence: 21,
    data: { type: 'message', partial: true, runId: 'r', timestamp: 5, chatId: 'c',
      streamDelta: { b: 20, p: 0, a: '+next', t: [] } },
  });
  assert.deepEqual(ok.data.blocks, [{ type: 'text', text: 'reset+next' }]);
});
