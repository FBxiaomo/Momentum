import type { GroupAction, GroupTask, SquadCall, SquadMember } from "../../../shared/squad-team";
import { recordedChange } from "../../../shared/squad-evidence";

// 只统计工具宿主确认成功的动作。模型的文字报告、被拒绝的请求和未结束的操作都不计入。
export function taskEvidence(actions: GroupAction[]) {
  const result = { read: 0, write: 0, command: 0 };
  for (const action of actions) {
    if (action.state !== "ok") continue;
    if (recordedChange(action)) result.write++;
    else if (action.tool === "powershell" || action.tool === "bash") result.command++;
    else if (["read", "find", "grep", "ls"].includes(action.tool)) result.read++;
  }
  return result;
}

// 先做能解锁后续工作的只读核查，允许其余独立核查填满空位。写入和命令独占工作区。
export function nextAssignments(batch: GroupTask[]) {
  const ready = batch.filter(task => task.status === "queued" && task.after.every(name =>
    batch.some(parent => parent.name === name && parent.status === "done")));
  const readers = ready.filter(task => task.readonly);
  if (readers.length < 2 && !ready[0]?.readonly) return ready.slice(0, 1);
  const dependents = (parent: GroupTask) => batch.filter(task => task.status === "queued" && task.after.includes(parent.name)).length;
  return readers.sort((a, b) => dependents(b) - dependents(a)).slice(0, 2);
}

// 复核优先交给没动过成果的成员。多人共同写入时，至少换掉最后一个写入者。
export function independentReviewer(members: SquadMember[], tasks: GroupTask[], unavailable: Set<SquadMember>) {
  const authors = tasks.filter(task => task.evidence && (task.evidence.write || task.evidence.command))
    .map(task => task.name);
  const available = members.filter(person => !unavailable.has(person) && person.name !== authors.at(-1));
  const fresh = available.filter(person => !authors.includes(person.name));
  const candidates = fresh.length ? fresh : available;
  return candidates.find(person => person !== members[0] && person.focus === "review") ??
    candidates.find(person => person !== members[0]) ?? candidates[0];
}

// 未配置偏好时给同一议题分配互补的角度，避免几位成员各写一份相同的答案。
export function discussionFocus(members: SquadMember[]) {
  const defaults = ["implement", "review", "research", "design"] as const;
  const free = defaults.filter(focus => !members.some(person => person.focus === focus));
  return members.map(person => person.focus ?? free.shift());
}

export function unreadTargets(files: string[], calls: SquadCall[]) {
  const key = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  const read = new Set(calls.flatMap(call => call.problem || call.truncated || call.reason === "interrupted" ? [] :
    (call.actions ?? []).flatMap(action => action.tool === "read" && action.state === "ok" && action.path ? [key(action.path)] : [])));
  return files.filter(file => !read.has(key(file)));
}
