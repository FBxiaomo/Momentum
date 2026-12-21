import { describe, expect, it } from "vitest";
import { appendLiveSessionTodos, AUTO_COMPACTION_FOCUS } from "./compaction-handoff";

describe("automatic compaction handoff", () => {
  it("keeps the conversation language and fidelity requirements in the focus text", () => {
    expect(AUTO_COMPACTION_FOCUS).toContain("same language");
    expect(AUTO_COMPACTION_FOCUS).toContain("not verified");
    expect(AUTO_COMPACTION_FOCUS).toContain("exact file paths");
  });

  it("appends live session todos with their real state and waiting marker", () => {
    const summary = "## Goal\nShip the release";
    const result = appendLiveSessionTodos(summary, [
      { content: "Run tests", status: "completed" },
      { content: "Fix flaky login", status: "in_progress", waiting: true },
      { content: "Update changelog", status: "pending" },
    ]);
    expect(result.startsWith(`${summary}\n\n## 当前任务清单（实时）\n`)).toBe(true);
    expect(result).toContain("- [x] Run tests\n");
    expect(result).toContain("- [~] Fix flaky login（等待用户输入）\n");
    expect(result).toContain("- [ ] Update changelog");
  });

  it("leaves the summary untouched when there are no live todos", () => {
    expect(appendLiveSessionTodos("summary", [])).toBe("summary");
  });
});
