/** Append the native edit diff without dropping images or other SDK result fields. */
import type { ToolDefinition } from "./pi-sdk";
import { getCreateEditToolDefinition, getDefineToolFn } from "./pi-sdk";

export async function createEnhancedEditTool(cwd: string): Promise<ToolDefinition> {
  const createEditToolDefinition = await getCreateEditToolDefinition();
  const defineTool = await getDefineToolFn();
  const native = createEditToolDefinition(cwd);
  return defineTool({
    ...native,
    name: "edit",
    label: "edit",
    description: `${native.description}\n本工具编辑文件，不编辑聊天气泡；用户消息上的铅笔是界面功能。用户说上条edit改错时，先核对所指文件并修正，不把界面操作当作文件修改。`,
    async execute(...args: Parameters<typeof native.execute>) {
      const result = await native.execute(...args).catch((error: unknown) => {
        const matchError = /^(?:Could not find (?:the exact text|edits\[\d+\])|Found \d+ occurrences of (?:the text|edits\[\d+\])) in /i;
        if (!(error instanceof Error) || !matchError.test(error.message)) throw error;
        throw new Error(`${error.message}\n请先用 read 重新读取目标文件，确认当前内容（含缩进和换行），再用实际文本更新 oldText 后重试。`, { cause: error });
      });
      const diff = result.details?.diff;
      if (!diff) return result;
      return { ...result, content: [...result.content, { type: "text" as const, text: `变更内容:\n${diff}` }] };
    },
  });
}
