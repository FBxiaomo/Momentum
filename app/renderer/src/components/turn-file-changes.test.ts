// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TurnFileChangeSummary } from "@shared/turn-file-changes";
import { TurnFileChangesCard, turnFileChangeRows } from "./TurnFileChanges";
import type { ChatMessage } from "./chat-utils";
import type { TurnPresentation } from "./chat-turn-presentation";

const record: TurnFileChangeSummary = {
  id: "record", anchorEntryId: "tool-answer", expiresAt: Date.now() + 60_000,
  files: [{ path: "sample.txt", kind: "modified", added: 1, removed: 1, hasDiff: true }],
};

it("places tracked changes after the final answer and skips active or out-of-context responses", () => {
  const messages: ChatMessage[] = [
    { id: 1, role: "ai", entryId: "tool-answer", timestamp: 1, entries: [] },
    { id: 2, role: "ai", entryId: "final-answer", timestamp: 2, entries: [] },
  ];
  const turn: TurnPresentation = { key: "1", first: 0, last: 1, indices: [0, 1], finalEntries: new Map([[1, []]]) };
  expect(turnFileChangeRows(messages, new Map([[0, turn]]), [record]).get(1)).toEqual([record]);
  expect(turnFileChangeRows(messages, new Map([[0, { ...turn, active: true }]]), [record]).size).toBe(0);
  expect(turnFileChangeRows([{ ...messages[0]!, outOfContext: true }], new Map(), [record]).size).toBe(0);
});

it("loads patch details only on expansion and preserves changed code that starts with a number", async () => {
  const details = vi.fn(async () => [{ path: "sample.txt", diff: "@@ -1 +1 @@\n-42 before\n+123 after\n" }]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = window.electronAPI;
  Object.assign(window, { electronAPI: { turnFileChanges: { details } } });
  const target = document.createElement("div");
  document.body.append(target);
  const root = createRoot(target);
  try {
    await act(async () => root.render(createElement(TurnFileChangesCard, { root: "/project", sessionId: "session", record })));
    expect(target.textContent).toContain("sample.txt");
    expect(details).not.toHaveBeenCalled();
    await act(async () => target.querySelector("button")!.click());
    expect(details).toHaveBeenCalledExactlyOnceWith("/project", "session", "record");
    expect(target.textContent).toContain("42 before");
    expect(target.textContent).toContain("123 after");
    const onOpenFile = vi.fn();
    await act(async () => root.render(createElement(TurnFileChangesCard, {
      root: "D:\\project", sessionId: "session", summaryOnly: true, onOpenFile,
      record: { ...record, files: [
        { ...record.files[0]!, path: "src/sample.txt", canUndo: true },
        { ...record.files[0]!, kind: "deleted", path: "old.txt", canUndo: true },
      ] },
    })));
    expect(target.textContent).not.toContain("123 after");
    expect(target.textContent).toContain("old.txt");
    expect(target.querySelectorAll("button")).toHaveLength(1);
    target.querySelector("button")!.click();
    expect(onOpenFile).toHaveBeenCalledWith("D:\\project\\src\\sample.txt", "sample.txt");
  } finally {
    await act(async () => root.unmount());
    target.remove();
    Object.assign(window, { electronAPI: previous });
    vi.unstubAllGlobals();
  }
});

it("offers group and individual undo only after expansion, and reports restored files", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = window.electronAPI;
  const undo = vi.fn(async () => 1);
  Object.assign(window, { electronAPI: { turnFileChanges: { details: async () => [], undo } } });
  const target = document.createElement("div");
  document.body.append(target);
  const root = createRoot(target);
  try {
    await act(async () => root.render(createElement(TurnFileChangesCard, {
      root: "/project", sessionId: "session", record: { ...record, files: [{ ...record.files[0]!, canUndo: true }] },
    })));
    expect(target.querySelectorAll("button")).toHaveLength(1);
    await act(async () => target.querySelector("button")!.click());
    expect(target.querySelectorAll("button")).toHaveLength(3);
    await act(async () => target.querySelector<HTMLButtonElement>("li button")!.click());
    expect(undo).toHaveBeenCalledWith("/project", "session", "record", "sample.txt");
    expect(target.querySelector('[role="status"]')?.textContent).toContain("1");
    expect(target.querySelectorAll("button")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    target.remove();
    Object.assign(window, { electronAPI: previous });
    vi.unstubAllGlobals();
  }
});
