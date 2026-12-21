// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { prefetchSessionHistory, readSessionHistoryCache } from "./session-history-cache";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("prefetches once and makes a non-empty transcript available to the next tab", async () => {
  const rows = [{ type: "user", uuid: "one", message: { content: "hello" } }];
  const messages = vi.fn(async () => rows);
  vi.stubGlobal("electronAPI", { conv: { messages } });
  prefetchSessionHistory("session-a", "C:/project");
  prefetchSessionHistory("session-a", "C:/project");
  await vi.waitFor(() => expect(readSessionHistoryCache("session-a", "C:/project")).toEqual(rows));
  expect(messages).toHaveBeenCalledOnce();
});

it("does not cache an empty transcript", async () => {
  vi.stubGlobal("electronAPI", { conv: { messages: vi.fn(async () => []) } });
  prefetchSessionHistory("empty-session", "C:/project");
  await vi.waitFor(() => expect(readSessionHistoryCache("empty-session", "C:/project")).toBeUndefined());
});
