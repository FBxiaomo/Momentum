import type { SessionTodo } from "./session-todos";

/** 自动压缩交接摘要的附加要求：沿用 Pi 的固定结构，只补充保真与语言约束。 */
export const AUTO_COMPACTION_FOCUS = [
  "Write the summary in the same language the conversation has been using; do not switch to English just because these instructions are in English.",
  "Make the summary self-contained: every other assistant message, tool call and tool result above will be gone.",
  "Preserve the user's latest intent and any still-open ambiguity.",
  "Record active instructions, constraints and settled decisions; keep open questions separate from settled ones.",
  "For completed work keep exact commands, exact file paths, outcomes and key outputs or error text; keep only the final working version of code.",
  "Clearly mark anything claimed as done but not verified; never present it as fact.",
  "End with concrete next steps and foreseeable blockers.",
  "Keep the summary proportional to the task; trivial conversations need only a sentence or two.",
].join("\n");

const todoMark = (todo: SessionTodo): string =>
  todo.status === "completed" ? "[x]" : todo.status === "in_progress" ? "[~]" : "[ ]";

/** 把会话待办实时清单附在摘要末尾，避免摘要转写与实时任务状态冲突（对齐 Kimi Code 的实时 TODO 交接）。 */
export function appendLiveSessionTodos(summary: string, todos: readonly SessionTodo[]): string {
  if (!todos.length) return summary;
  const lines = todos.map(todo => {
    const waiting = todo.waiting ? "（等待用户输入）" : "";
    return `- ${todoMark(todo)} ${todo.content}${waiting}`;
  });
  return `${summary}\n\n## 当前任务清单（实时）\n${lines.join("\n")}`;
}
