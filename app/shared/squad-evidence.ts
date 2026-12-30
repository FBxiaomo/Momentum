import type { GroupAction, SquadCall, SquadRole } from "./squad-team";

export function recordedChange(action: GroupAction) {
  if (action.state !== "ok" || (action.tool !== "edit" && action.tool !== "write")) return false;
  return !action.change || action.change.created || !!(action.change.added || action.change.removed);
}

// “复核时读取”只描述宿主看到的事实。工具读取不能证明内容通过验收，也看不到命令内部的文件访问。
export function groupFileChecks(calls: readonly SquadCall[], single: boolean) {
  const changed = new Map<string, { author: SquadRole; checked: boolean }>();
  for (const call of calls) {
    for (const action of call.actions ?? []) {
      const file = action.path;
      if (!file || action.state !== "ok") continue;
      if (recordedChange(action)) {
        // 修订使上一版的核对失效。
        changed.set(file, { author: call.role, checked: false });
      } else if (action.tool === "read" && !call.problem && !call.truncated && call.reason !== "interrupted") {
        const entry = changed.get(file);
        if (entry && (single ? call.phase === "challenge" : entry.author !== call.role)) entry.checked = true;
      }
    }
  }
  const pending = Array.from(changed).filter(([, entry]) => !entry.checked).map(([path]) => path);
  return { total: changed.size, read: changed.size - pending.length, pending };
}
