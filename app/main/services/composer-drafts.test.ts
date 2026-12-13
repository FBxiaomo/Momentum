import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createComposerDraftStore, queueDrafts } from "./composer-drafts";

let root: string;

it("coalesces keystrokes and orders migration, clear and quit flush", async () => {
  const store = createComposerDraftStore(root);
  const persist = vi.spyOn(store, "persist");
  const drafts = queueDrafts(store);
  const typing = Array.from({ length: 100 }, (_, i) => drafts.save("project", String(i)));
  expect(persist).not.toHaveBeenCalled();
  expect(await drafts.move("project", "session")).toBe("99");
  await Promise.all(typing);
  expect(persist).toHaveBeenCalledTimes(1);
  const edits = [drafts.save("session", "before"), drafts.save("session", ""), drafts.save("session", "after")];
  await drafts.flush();
  await Promise.all(edits);
  expect(store.read("session")).toBe("after");
  expect(store.read("project")).toBe("");
  const clear = drafts.save("session", "");
  expect(await drafts.read("session")).toBe("");
  await clear;
});

it("flushes continuous typing within two seconds", async () => {
  vi.useFakeTimers();
  try {
    const store = createComposerDraftStore(root);
    const persist = vi.spyOn(store, "persist").mockResolvedValue();
    const drafts = queueDrafts(store);
    for (let n = 0; n < 10; n++) {
      void drafts.save("session", String(n));
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(persist).toHaveBeenCalledExactlyOnceWith("session", "9");
    await drafts.flush();
  } finally { vi.useRealTimers(); }
});
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "momentum-composer-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it("reopens separate drafts, preserves whitespace, and removes a cleared draft", () => {
  const drafts = createComposerDraftStore(root);
  drafts.save("project:one", "  还没发送\n第二行  ");
  drafts.save("session:one", "会话草稿");
  drafts.save("workspace", "快捷对话");
  const reopened = createComposerDraftStore(root);
  expect(reopened.read("project:one")).toBe("  还没发送\n第二行  ");
  expect(reopened.read("project:two")).toBe("");
  expect(reopened.read("session:one")).toBe("会话草稿");
  expect(reopened.read("workspace")).toBe("快捷对话");
  reopened.save("session:one", "");
  expect(createComposerDraftStore(root).read("session:one")).toBe("");
  expect(reopened.read("project:one")).toContain("第二行");
});

it("moves the unsent text to its new session without replacing a destination draft", () => {
  const drafts = createComposerDraftStore(root);
  drafts.save("project:one", "发送期间输入的下一条");
  expect(drafts.move("project:one", "session:new")).toBe("发送期间输入的下一条");
  expect(drafts.read("project:one")).toBe("");
  expect(drafts.move("project:one", "session:new")).toBe("发送期间输入的下一条");
  drafts.save("project:one", "另一份草稿");
  expect(drafts.move("project:one", "session:new")).toBe("发送期间输入的下一条");
  expect(drafts.read("project:one")).toBe("另一份草稿");
  expect(drafts.move("project:missing", "session:missing")).toBe("");
});
