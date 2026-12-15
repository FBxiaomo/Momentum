import { expect, it } from "vitest";
import { useChatStore } from "../stores/chat-store";
import { createTimelineSelector } from "./chat-message-presentation";
import { buildChatPresentation, createPresentationSelector } from "./chat-turn-presentation";
import { historyAttachment } from "./HistoryImage";
import type { ChatMessage } from "./chat-utils";

it("releases reloadable image bytes only after acceptance without mutating queue or draft", () => {
  const dataUrl = "data:image/png;base64,AAAA";
  const file = { kind: "image" as const, name: "image.png", path: "/fixture/uploads/1234567890123-image.png", dataUrl };
  expect(historyAttachment(file).dataUrl).toBeUndefined();
  expect(file.dataUrl).toBe(dataUrl);
  for (const path of ["source.png", "/project/image.png", "/fixture/uploads/1234567890123-unknown.raw"]) {
    expect(historyAttachment({ ...file, path }).dataUrl).toBe(dataUrl);
  }
});

it("processes 500 mixed updates over 10,000 rows with a single history aggregation", () => {
  const rows: ChatMessage[] = Array.from({ length: 10000 }, (_, id) => id % 2 === 0
    ? { role: "user", id, text: "question", timestamp: id }
    : { role: "ai", id, timestamp: id, stopReason: "stop", entries: [{ kind: "text", text: "answer", timestamp: id }] });
  const id = rows.length - 1;
  rows[id] = { role: "ai", id, timestamp: id, streaming: true, entries: [] };
  const previous = useChatStore.getState().messagesBySession;
  useChatStore.setState({ messagesBySession: { perf: rows } });
  try {
    const timeline = createTimelineSelector();
    const select = createPresentationSelector();
    const baseline = select(rows, true);
    const times: number[] = [];
    let passes = 0;
    for (let i = 1; i <= 500; i++) {
      const entries = [{ kind: "thinking", text: "step", timestamp: 0 }, { kind: "text", text: "文".repeat(i * 20), timestamp: 1 }];
      const start = performance.now();
      useChatStore.getState().replaceAiEntriesById("perf", id, entries);
      const next = timeline(useChatStore.getState().messagesBySession.perf as ChatMessage[])!;
      const result = select(next, true);
      times.push(performance.now() - start);
      if (result !== baseline) passes++;
      if (next.at(-1)?.entries !== entries) throw Error("stale stream");
    }
    expect(passes).toBe(0);
    const last = useChatStore.getState().messagesBySession.perf as ChatMessage[];
    expect(select(last, false).turnTimings.size).toBe(buildChatPresentation(last, false).turnTimings.size);
    times.sort((a, b) => a - b);
    console.info("10k mixed updates (ms)", { p50: times[250], p95: times[475], worst: times.at(-1) });
  } finally { useChatStore.setState({ messagesBySession: previous }); }
});

it("skips hidden streaming snapshots and catches up on activation or completion", () => {
  const hidden = createTimelineSelector(false);
  const frame = (i: number): ChatMessage[] => [{ id: 1, timestamp: 1, role: "ai", streaming: true,
    entries: [{ kind: "thinking", timestamp: 1, text: String(i) }] }];
  const first = hidden(frame(0));
  for (let i = 1; i < 1000; i++) expect(hidden(frame(i))).toBe(first);
  const latest = frame(1000);
  expect(createTimelineSelector(true)(latest)).toBe(latest);
  const done = [{ ...latest[0]!, streaming: false }];
  expect(hidden(done)).toBe(done);
  const next = [...done, { ...latest[0]!, id: 2 }];
  expect(hidden(next)).toBe(next);
});
