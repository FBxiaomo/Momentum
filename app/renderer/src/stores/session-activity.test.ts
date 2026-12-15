import { expect, it, vi } from "vitest";
import { applySessionActivity, type SessionEntry } from "./session-activity";
import { sessionListActions } from "./session-list-actions";

vi.mock("./tab-store", () => ({ useTabStore: {} }));

const row = (sessionId: string, updatedAt: number): SessionEntry =>
  ({ sessionId, title: sessionId, createdAt: 1, updatedAt });
const activity = { projectId: "project", sessionId: "old", updatedAt: 30 };

it("moves the current session below pins without reloading other projects", () => {
  const rows = [{ ...row("pin", 1), pinnedAt: 10 }, row("new", 20), row("old", 10)];
  const result = applySessionActivity(rows, activity);
  expect(result.map(item => item.sessionId)).toEqual(["pin", "old", "new"]);
  expect(result[0]).toBe(rows[0]);
  expect(result[2]).toBe(rows[1]);
  expect(applySessionActivity(result, { ...activity, updatedAt: 25 })).toBe(result);
  expect(applySessionActivity(result, { ...activity, sessionId: "pin" })[0]?.pinnedAt).toBe(10);
});

it("adds a confirmed first message only once and preserves rename and archive metadata", () => {
  const empty: SessionEntry[] = [];
  expect(applySessionActivity(empty, activity)).toBe(empty);
  const created = { ...activity, initialTitle: "new session" };
  const result = [created, created, { ...activity, updatedAt: 35 }].reduce(applySessionActivity, empty);
  expect(result).toEqual([{ ...row("old", 35), createdAt: 30, title: "new session" }]);
  const archived = [{ ...row("old", 3), title: "renamed", archivedAt: 5 }];
  expect(applySessionActivity(archived, created)[0]).toMatchObject({ title: "renamed", archivedAt: 5 });
});

it("sends activity locally and never triggers the full history refresh", () => {
  const refresh = vi.fn(), listener = vi.fn();
  sessionListActions.register(refresh);
  const off = sessionListActions.onActivity(listener);
  try {
    sessionListActions.touch("project", undefined);
    for (let i = 0; i < 100; i++) sessionListActions.touch("project", "session");
    off();
    sessionListActions.touch("project", "session");
    expect(listener).toHaveBeenCalledTimes(100);
    expect(refresh).not.toHaveBeenCalled();
  } finally { off(); sessionListActions.unregister(); }
});
