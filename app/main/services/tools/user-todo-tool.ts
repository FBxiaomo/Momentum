/**
 * 项目待办和桌面面板共用清单，只允许单条增量修改。
 */
import type { ToolDefinition } from "../pi-sdk";
import { getDefineToolFn } from "../pi-sdk";
import { broadcast } from "../ipc-broadcast";
import { addTodo, listTodos, removeTodo, toggleTodo, updateTodo } from "../todo-service";

function text(t: string): { content: Array<{ type: "text"; text: string }>; details: unknown } {
  return { content: [{ type: "text" as const, text: t }], details: undefined };
}

/** 只回传本次操作和计数，避免将其他待办的标题带入模型上下文。 */
function summarize(projectPath: string, lead: string): string {
  broadcast("todos:changed", { projectPath });
  const r = listTodos(projectPath);
  if (!r.ok || !r.data) return `${lead}（读取待办数量失败）`;
  const { todos } = r.data;
  const open = todos.filter((t) => t.status === "open").length;
  return `${lead}（未完成 ${open}/${todos.length}）`;
}

export async function createUserTodoTool(projectPath: string): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn(true);
  return defineTool({
    name: "todo_user",
    label: "管理项目待办",
    description:
      "操作「项目待办」面板中跨会话共享的想法和计划。独立工作树也使用所属项目的清单。"
      + "动作：list（查看）/ add（记录新想法或计划，title 必填、note 补详情）/ toggle（按 id 勾选完成或取消）"
      + "/ remove（按 id 删除）/ update（按 id 改 title/note）。"
      + "一次调用一个动作，单条增量修改——这是用户的清单，禁止全量替换或批量删除。"
      + "校验：title ≤200 字符、note ≤5000 字符。调用后前端面板即时同步。",
    promptSnippet: "查询项目待办，逐条新增、完成、修改或删除",
    promptGuidelines: [
      "用户明确说「记个待办」「先记着」时用 add 并告知。只是在讨论可能性时不要擅自新增。已知的未完成项不重复添加。",
      "输入框旁的「项目待办」面板与本工具同步。「带入对话」只填入草稿，不能据此自动标记完成。",
      "用户要求勾选或重开时先 list 核对 id 和状态，必要时再 toggle。只有用户明确指定单条时才修改或删除。关闭面板无需删除待办。",
      "项目待办记录后续想法。当前执行进度用 todo_write，正式任务进 task.json，三者不互相代写。",
    ],
    parameters: {
      type: "object" as const,
      properties: {
        action: {
          type: "string" as const,
          description: "list：查看全部（含 id，toggle/remove 前先查）；add：新增（title 必填，note 可选）；toggle：按 id 切换完成状态；remove：按 id 删除；update：按 id 修改 title/note",
        },
        title: { type: "string" as const, description: "add/update 用：待办内容（≤200 字符）" },
        note: { type: "string" as const, description: "add/update 用：补充说明（≤5000 字符，可空）" },
        id: { type: "number" as const, description: "toggle/remove/update 用：清单条目的 id（list 返回）" },
      },
      required: ["action"],
    },
    async execute(_toolCallId: string, params: Record<string, unknown>, _signal: AbortSignal | undefined, _onUpdate: unknown) {
      const action = String(params.action ?? "");
      const id = params.id === undefined ? NaN : Number(params.id);

      if (action === "list") {
        const r = listTodos(projectPath);
        if (!r.ok || !r.data) return text(`todo_user 查询失败：${r.error ?? "无法读取项目待办"}`);
        const { todos } = r.data;
        const open = todos.filter((t) => t.status === "open");
        const done = todos.length - open.length;
        const lines = todos.map((t) => `- #${t.id} [${t.status === "done" ? "完成" : "未完成"}] ${t.title}${t.note ? `（备注：${t.note.slice(0, 80)}${t.note.length > 80 ? "…" : ""}）` : ""}`).join("\n");
        return text(todos.length === 0 ? "项目待办为空（未完成 0/0）" : `项目待办（未完成 ${open.length}/${todos.length}，完成 ${done}）：\n${lines}`);
      }

      if (action === "add") {
        const title = String(params.title ?? "").trim();
        if (!title) return text("todo_user add 参数错误：title 必填（≤200 字符）");
        const r = addTodo(projectPath, { title, note: params.note === undefined ? undefined : String(params.note).trim() });
        if (!r.ok) return text(`todo_user 操作失败：${r.error}`);
        return text(summarize(projectPath, `已添加待办 #${r.data?.id}：${title}`));
      }

      if (!Number.isInteger(id) || id <= 0) {
        return text(`todo_user ${action} 参数错误：id 必须是正整数（先 list 查看现有待办的 id）`);
      }

      if (action === "toggle") {
        const r = toggleTodo(projectPath, id);
        if (!r.ok) return text(`todo_user 操作失败：${r.error}`);
        const nowDone = r.data?.status === "done";
        return text(summarize(projectPath, `已${nowDone ? "标记完成" : "重新打开"}待办 #${id}：${r.data?.title ?? ""}`));
      }

      if (action === "remove") {
        const before = listTodos(projectPath).data?.todos.find((t) => t.id === id);
        const r = removeTodo(projectPath, id);
        if (!r.ok) return text(`todo_user 操作失败：${r.error}`);
        return text(summarize(projectPath, `已删除待办 #${id}：${before?.title ?? ""}`));
      }

      if (action === "update") {
        const title = params.title === undefined ? undefined : String(params.title).trim();
        const note = params.note === undefined ? undefined : String(params.note).trim();
        if (title === undefined && note === undefined) return text("todo_user update 参数错误：需提供 title 或 note");
        const r = updateTodo(projectPath, { id, title, note });
        if (!r.ok) return text(`todo_user 操作失败：${r.error}`);
        return text(summarize(projectPath, `已更新待办 #${id}：${r.data?.title ?? ""}`));
      }

      return text(`todo_user 参数错误：action 必须是 list/add/toggle/remove/update（收到 ${action}）`);
    },
  });
}
