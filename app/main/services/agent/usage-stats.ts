import { estimateContextComposition } from "./context-composition";
import fs from "node:fs";
import path from "node:path";
import { resolveHome } from "../../utils/paths";
import { sumUsage, type UsageEntry } from "../usage-totals";
import type { ActiveChat } from "./session-types";

export interface AgentUsageStatsHost {
  findActiveChat(sessionId: string): ActiveChat | undefined;
}

export class UsageStats {
  constructor(private host: AgentUsageStatsHost) {}

  /** 获取会话统计（token 消耗、费用等）——活跃会话走内存，磁盘会话直接读 JSONL */
  async getSessionStats(sessionId: string, projectPath?: string): Promise<Record<string, unknown> | null> {
    const chat = this.host.findActiveChat(sessionId);
    if (chat?.session) {
      try {
        const stats = chat.session.getSessionStats();
        const subagentEntries = await this.readSubagentEntries(stats.sessionId, projectPath);
        const sub = sumUsage(subagentEntries);
        return {
          sessionId: stats.sessionId, sessionFile: stats.sessionFile,
          userMessages: stats.userMessages, assistantMessages: stats.assistantMessages,
          toolCalls: stats.toolCalls, totalMessages: stats.totalMessages,
          tokens: {
            input: stats.tokens.input + sub.input,
            output: stats.tokens.output + sub.output,
            cacheRead: stats.tokens.cacheRead + sub.cacheRead,
            cacheWrite: stats.tokens.cacheWrite + sub.cacheWrite,
            total: stats.tokens.total + sub.input + sub.output + sub.cacheRead + sub.cacheWrite,
          },
          contextUsage: stats.contextUsage,
          lastModelRequest: chat.lastModelRequest,
          contextComposition: estimateContextComposition(chat.session.systemPrompt ?? "", chat.session.messages ?? []),
        };
      } catch { /* fall through to disk read */ }
    }

    if (!projectPath) return null;
    try {
      const { listPiSessions, getPiSessionDir } = await import("../pi-session");
      const { getSessionManagerClass } = await import("../pi-sdk");
      const resolved = path.resolve(resolveHome(projectPath));
      const sessions = await listPiSessions(resolved);
      const info = sessions.find((s) => s.id === sessionId);
      if (!info) return null;

      const SM = await getSessionManagerClass();
      const mgr = SM.open(info.path, getPiSessionDir(resolved), resolved);
      const entries = mgr.getEntries();

      let userMessages = 0, assistantMessages = 0, toolCalls = 0, totalMessages = 0;
      for (const entry of entries) {
        if (entry.type !== "message") continue;
        totalMessages++;
        const msg = entry.message as unknown as { role?: string; content?: Array<{ type?: string }> };
        if (msg.role === "user") userMessages++;
        else if (msg.role === "assistant") {
          assistantMessages++;
          for (const block of msg.content ?? []) {
            if (block.type === "toolCall") toolCalls++;
          }
        }
      }

      const subagentEntries = await this.readSubagentEntries(sessionId, projectPath);
      const usageTotals = sumUsage([...entries, ...subagentEntries] as UsageEntry[]);
      return {
        sessionId, sessionFile: info.path,
        contextComposition: estimateContextComposition("", mgr.buildSessionProjection().messages),
        userMessages, assistantMessages, toolCalls, totalMessages,
        tokens: {
          input: usageTotals.input, output: usageTotals.output,
          cacheRead: usageTotals.cacheRead, cacheWrite: usageTotals.cacheWrite,
          total: usageTotals.input + usageTotals.output + usageTotals.cacheRead + usageTotals.cacheWrite,
        },
      };
    } catch (e) {
      console.error("[agent] getSessionStats disk read failed:", e);
      return null;
    }
  }

  /** 读会话的子 Agent transcript（`<会话目录>/<会话ID>/subagents/*.jsonl`）。 */
  private async readSubagentEntries(sessionId: string, projectPath: string | undefined): Promise<UsageEntry[]> {
    if (!projectPath) return [];
    try {
      const { getSessionManagerClass } = await import("../pi-sdk");
      const { getPiSessionDir } = await import("../pi-session");
      const resolved = path.resolve(resolveHome(projectPath));
      const sessionDir = getPiSessionDir(resolved);
      const subagentDir = path.join(sessionDir, sessionId, "subagents");
      if (!fs.existsSync(subagentDir)) return [];
      const SM = await getSessionManagerClass();
      const entries: UsageEntry[] = [];
      for (const name of fs.readdirSync(subagentDir)) {
        if (!name.endsWith(".jsonl")) continue;
        entries.push(...(SM.open(path.join(subagentDir, name), sessionDir, resolved).getEntries() as UsageEntry[]));
      }
      return entries;
    } catch (error) {
      console.error("[agent] 子 Agent 会话读取失败，仅统计主会话:", error instanceof Error ? error.message : String(error));
      return [];
    }
  }
}
