import type { ChatMessage } from "./chat-utils";
import type { TurnPresentation } from "./chat-turn-presentation";

type RowKey = string | number;
interface KeyIndex {
  at: (index: number) => RowKey;
  indexOf: (key: RowKey) => number;
}

/** TanStack 用 getItemKey 的函数身份标记布局版本。仅在键序列变化时更换快照。 */
export function createRowKeySelector() {
  let keys: RowKey[] = [];
  let current: KeyIndex | undefined;
  return (messages: readonly ChatMessage[], queued: readonly { id: string }[]): KeyIndex => {
    const n = messages.length, count = n + (queued.length ? 1 : 0) + queued.length;
    let next: RowKey[] | undefined;
    for (let i = 0; i < count; i++) {
      const msg = messages[i];
      const queueId = msg?.details?.queueId;
      const key = msg ? typeof queueId === "string" ? "queue:" + queueId : msg.continuationDisplayId ?? msg.id
        : i === n ? "live-reply" : "queue:" + queued[i - n - 1]!.id;
      if (!next && key !== keys[i]) next = keys.slice(0, i);
      next?.push(key);
    }
    if (current && !next && keys.length === count) return current;
    const snapshot = next ?? keys.slice(0, count);
    keys = snapshot;
    let reverse: Map<RowKey, number> | undefined;
    current = {
      at: i => snapshot[i] ?? i,
      indexOf: key => {
        reverse ??= new Map(snapshot.map((value, index) => [value, index]));
        return reverse.get(key) ?? -1;
      },
    };
    return current;
  };
}

/** 轮首标题与最终答复不会折成零高，交给 ResizeObserver 测量。 */
export function foldableIndices(turns: ReadonlyMap<number, TurnPresentation>): number[] {
  const indices: number[] = [];
  for (const [i, turn] of turns) if (turn.first !== i && !turn.finalEntries.has(i)) indices.push(i);
  return indices;
}

export function createHiddenRowSelector() {
  let last = new Map<RowKey, number>();
  return (candidates: readonly number[], keys: KeyIndex, hidden: (i: number) => boolean) => {
    if (!candidates.length && !last.size) return last;
    const next = new Map<RowKey, number>();
    let dirty = false;
    for (const i of candidates) {
      if (!hidden(i)) continue;
      const key = keys.at(i);
      next.set(key, i);
      if (last.get(key) !== i) dirty = true;
    }
    if (dirty || last.size !== next.size) last = next;
    return last;
  };
}
