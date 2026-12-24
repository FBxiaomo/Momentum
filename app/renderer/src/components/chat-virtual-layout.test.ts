import { expect, it } from "vitest";
import { createHiddenRowSelector, createRowKeySelector, foldableIndices } from "./chat-virtual-layout";
import type { ChatMessage } from "./chat-utils";
import type { TurnPresentation } from "./chat-turn-presentation";

const msg = (id: number, props?: Partial<ChatMessage>): ChatMessage => ({ id, timestamp: id, role: "ai", ...props });

it("keeps the same measurement function for streamed content but invalidates on reorder and truncation", () => {
  const select = createRowKeySelector();
  const initial = select([msg(0), msg(2)], []);
  expect(select([msg(0), msg(2, { streaming: true, text: "new" })], []).at).toBe(initial.at);
  const order = select([msg(2), msg(0)], []);
  expect(order.at).not.toBe(initial.at);
  expect([order.at(0), order.at(1), initial.at(0), order.indexOf(2)]).toEqual([2, 0, 0, 0]);
  expect(select([msg(2)], []).indexOf(0)).toBe(-1);
});

it("keeps queue delivery identity and continuation identity distinct from the live placeholder", () => {
  const select = createRowKeySelector();
  const queued = select([msg(1)], [{ id: "q" }]);
  const delivered = select([msg(1), msg(9, { details: {queueId: "q"} })], []);
  expect(queued.at(2)).toBe(delivered.at(1));
  expect(queued.at(1)).toBe("live-reply");
  expect(select([msg(20, { continuationDisplayId: 1 })], []).at(0)).toBe(1);
});

it("only collapses interior process rows, keeps supplemental cards visible, tracks moved keys", () => {
  const turn: TurnPresentation = { key: "t", first: 0, last: 3, indices: [0, 1, 2, 3], finalEntries: new Map([[3, []]]) };
  const candidates = foldableIndices(new Map(turn.indices.map(i => [i, turn])));
  expect(candidates).toEqual([1,2]);
  const keys = createRowKeySelector(), hidden = createHiddenRowSelector();
  const before = keys([msg(0),msg(14),msg(11),msg(22)], []);
  const first = hidden(candidates,before,i=>i!==2);
  expect([...first]).toEqual([[14,1]]);
  expect(hidden(candidates,before,i=>i!==2)).toBe(first);
  const after = keys([msg(0),msg(11),msg(14),msg(22)], []);
  expect([...hidden(candidates,after,i=>i!==1)]).toEqual([[14,2]]);
  expect(hidden(candidates,after,()=>false).size).toBe(0);
});
