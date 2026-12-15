import type { AgentTool } from "@earendil-works/pi-agent-core";
import { GroupFileTracker } from "./group-file-tracker";
import type { GroupAction, GroupExecution } from "../../../shared/squad-team";
import { createEnhancedShellTool } from "../background-shell/tool";
import { getCreateCodingTools, getCreateReadOnlyTools } from "../pi-sdk";
import { permissionService } from "../permission/agent-permission-service";
import { canonicalPolicyPath, isWithin } from "../permission/access-policy";
import { clearReviewState, reviewBudgetExhausted } from "../permission/auto-review";
import { wrapToolWithPermission } from "../permission/wrap-tool";
import { revokeWindowsExecutionOwners } from "../sandbox/windows-execution-manager";
import type { GroupDirectory } from "./group-workspace";
import type { SquadReply } from "./models";
import { GroupScratch } from "./group-scratch";

export interface GroupTurn {
  directory: GroupDirectory;
  mode: GroupExecution["mode"];
  question: string;
  owner: string;
  currentAction?: () => { action?: GroupAction; announce: () => void };
}

// 使用与普通会话相同的 Pi 文件工具和宿主命令执行器。群聊没有跨轮后台进程和扩展加载。
async function groupTools(turn: GroupTurn, scratch: GroupScratch, guard: () => void): Promise<AgentTool[]> {
  const { directory, mode, owner } = turn;
  const cwd = directory.workspace.path;
  const check = permissionService.createCanUseTool(owner, cwd, undefined, { mode, get userGoal() { return turn.question; }, guard });
  const tools: AgentTool[] = (await getCreateReadOnlyTools())(cwd);
  if (mode !== "readonly") {
    const coding = (await getCreateCodingTools())(cwd);
    for (const tool of coding) {
      if (tool.name === "edit") tools.push(tool);
      if (tool.name === "write") tools.push({ ...tool, description: tool.description + scratch.instructions,
        execute: (id, args, signal, update) => scratch.write(args as Record<string, unknown>, () => {
          guard();
          return tool.execute(id, args, signal, update);
        }) });
    }
    const shell = process.platform === "win32" ? "powershell" : "bash";
    const command = await createEnhancedShellTool(cwd, shell, { includeExitReceipt: true });
    tools.push({ ...command, description: "Run a foreground " + shell + " command in the workspace. No background jobs." + scratch.instructions,
      parameters: { type: "object", properties: { command: { type: "string" }, description: { type: "string" },
        timeout: { type: "number", minimum: 1, maximum: 300 } }, required: ["command"], additionalProperties: false },
      execute: (id, args, signal) => command.execute(id, args as Record<string, unknown>, signal, undefined) });
  }
  const tracker = new GroupFileTracker(cwd);
  return tools.map(tool => wrapToolWithPermission(["read", "edit", "write"].includes(tool.name) ? {
    ...tool,
    execute: (id: string, args: unknown, signal?: AbortSignal, update?: Parameters<AgentTool["execute"]>[3]) => {
      const file = (args as { path?: string }).path;
      const current = turn.currentAction?.();
      const execute = () => {
        guard();
        return tool.execute(id, args, signal, update);
      };
      return current?.action && typeof file === "string"
        ? tracker.run(current.action, file, current.announce, execute) : execute();
    },
  } : tool, {
    canUseTool: async (name, params, options) => {
      guard();
      if (params.background === true) throw Error("Background jobs are unavailable in group chat.");
      if (typeof params.path === "string") {
        // 将权限判断与 SDK 实际使用的路径统一，尤其是 SDK 支持的 @ 前缀。
        const raw = params.path.replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/gu, " ");
        const target = canonicalPolicyPath(raw, cwd);
        if ((mode === "standard" || mode === "readonly") && ["read", "find", "grep", "ls"].includes(name) && !isWithin(cwd, target)) {
          throw Error("This read is outside the selected group workspace.");
        }
        params.path = target;
      }
      const decision = await check(name, params, options);
      guard();
      if (decision.behavior === "allow" && mode !== "readonly") directory.ensure();
      return decision;
    },
  }));
}

export async function withGroupTools(turn: GroupTurn, guard: () => void,
  work: (tools: AgentTool[], check: () => void) => Promise<SquadReply>, pending: () => boolean): Promise<SquadReply> {
  const scratch = new GroupScratch(turn.directory);
  const check = () => {
    guard();
    turn.directory.check();
    if (reviewBudgetExhausted(turn.owner)) throw Error("SQUAD_TOOLS");
  };
  try {
    check();
    return await work(await groupTools(turn, scratch, () => {
      check();
      if (pending()) throw Error("User update pending. Reconsider this operation after reading it.");
    }), check);
  } finally {
    clearReviewState(turn.owner);
    try { await revokeWindowsExecutionOwners([turn.owner]); }
    finally { await scratch.cleanup(); }
  }
}
