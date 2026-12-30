import type { DatabaseSync } from "node:sqlite";
import type { GroupFile } from "../../../shared/squad";
import type { GroupAction, SquadCall, SquadMember, SquadProblem, SquadRole, SquadTeam, SquadTurn } from "../../../shared/squad-team";

export interface RecentGroup {
  id: string;
  text: string;
  answer: string;
  reply?: string;
  files?: GroupFile[];
  actions: GroupAction[];
  failed?: SquadMember;
  problem?: SquadProblem;
  incomplete?: number;
}

const nonMemberProblems = new Set(["stopped", "superseded", "uncertain", "truncated"]);

// 重启或超时后优先保留已经成功修改过的路径。后续的检查和日志读取不能挤掉写入证据。
export function recentOperations<T extends { tool: string; state: string; path?: string; label?: string }>(actions: T[], count = 12) {
  if (count <= 0) return [];
  if (actions.length <= count) return actions;
  const indexes = new Set<number>(), paths = new Set<string>();
  for (let i = actions.length - 1; i >= 0 && indexes.size < Math.max(1, count - 1); i--) {
    const action = actions[i]!;
    const key = action.path ?? action.label ?? "";
    if (action.state === "ok" && (action.tool === "write" || action.tool === "edit") && !paths.has(key)) {
      paths.add(key);
      indexes.add(i);
    }
  }
  // 有空间时保留最后一次失败或未确认的操作，避免后续诊断读取掩盖阻塞原因。
  for (let i = actions.length - 1; i >= 0 && indexes.size < count; i--) {
    if (actions[i]!.state !== "ok") { indexes.add(i); break; }
  }
  for (let i = actions.length - 1; i >= 0 && indexes.size < count; i--) indexes.add(i);
  return actions.filter((_, i) => indexes.has(i));
}

// 旧版没有单独标记失败成员。只在确有未完成调用时回溯，不能将用户主动停止算作成员故障。
export function groupFailures(team: SquadTeam, calls: SquadCall[], problem?: SquadProblem) {
  const failures: NonNullable<SquadTurn["failures"]> = [];
  const fallback = calls.some(call => call.problem) || !problem || nonMemberProblems.has(problem) ? undefined : problem;
  for (const call of calls) {
    const cause = call.problem ?? fallback;
    const person = team.members.find(member => member.role === call.role);
    if (!person || !cause) continue;
    failures.push({ callId: call.id, name: person.name, role: person.role, model: person.model, persisted: !!call.problem,
      route: person.route, questionId: call.topicId,
      provider: person.provider, phase: call.phase, problem: cause, reason: call.reason, actions: call.actions });
  }
  return failures;
}

// 本地路由和模型记忆共用工作区边界。指定成员时按实际线路匹配，不能靠角色槽位或昵称继承私聊。
export function recentGroup(db: DatabaseSync, workspace?: string, member?: SquadMember, limit = 6) {
  const runs = db.prepare(`SELECT r.id,r.team,r.roles,r.problem,m.text,t.problem AS topic_problem,
    EXISTS(SELECT 1 FROM calls c WHERE c.run_id=r.id) AS invoked
    FROM runs r JOIN messages m ON m.id=r.id LEFT JOIN group_execution e ON e.run_id=r.id
    LEFT JOIN group_topics t ON t.id=r.id
    WHERE r.task_id IS NULL AND r.status!='running' AND e.workspace IS ? ORDER BY r.rowid DESC LIMIT 128`);
  const local = db.prepare("SELECT files FROM group_message_data WHERE local_run=? ORDER BY files IS NULL, rowid DESC LIMIT 1");
  const entries = db.prepare(`SELECT json_remove(entry,'$.text') AS info,json_type(entry,'$.text') IS NOT NULL AS replied
    FROM calls WHERE run_id=? ORDER BY rowid DESC`);
  const notes = db.prepare(`SELECT n.id,n.delivery,n.sent,m.text,t.problem,a.roles FROM group_notes n JOIN messages m ON m.id=n.id
    LEFT JOIN group_topics t ON t.id=n.id
    LEFT JOIN group_topic_audiences a ON a.topic_id=n.id AND n.sent=1
    WHERE n.run_id=? ORDER BY m.rowid`);
  const reply = db.prepare("SELECT text FROM messages WHERE id=?");
  const history: RecentGroup[] = [];
  for (const row of runs.iterate(workspace ?? null)) {
    const team = JSON.parse(String(row.team)) as SquadTeam;
    const roles = JSON.parse(String(row.roles)) as SquadRole[];
    const person = member && team.members.find(item => item.route === member.route &&
      item.provider === member.provider && item.model === member.model && roles.includes(item.role));
    const id = String(row.id), text = String(row.text);
    const card = !row.invoked || !member ? local.get(id) : undefined;
    if (!row.invoked && card && member) continue;
    if (member && !person) {
      // 新成员只能看到显式全群提问。旧模型的回答、引用、工具和定向补充均不转交。
      if (roles.length === team.members.length && roles.length > 1 &&
        /^[@＠](?:所有人|all)(?![\p{L}\p{N}_-])/iu.test(text)) history.push({ id, text, answer: "", actions: [] });
      if (history.length >= limit) break;
      continue;
    }
    const all = entries.all(id).map(entry => ({
      ...JSON.parse(String(entry.info)) as SquadCall, replied: !!entry.replied,
    }));
    const calls = person ? all.filter(call => call.role === person.role) : all;
    const updates = notes.all(id);
    const topics = new Map<string, string>();
    for (const call of all) {
      const key = call.topicId ?? id;
      if (topics.has(key)) continue;
      const queued = call.topicId && updates.find(note => note.id === key && note.delivery === "queue");
      if (call.topicId && !queued) continue;
      // 只预留了调用就停止时，不能把未送达的排队消息当成下次“继续”的目标。保留本人已失败的重试记录。
      if (queued && queued.sent !== 1 && !call.replied && !call.problem && !call.actions?.length) continue;
      // 保留实际调用顺序。未发言的收件人只继承已送达的话题目标，旧库没有收件快照时仍按本人调用恢复。
      if (person && person.role !== call.role &&
        !(queued && queued.roles && (JSON.parse(String(queued.roles)) as SquadRole[]).includes(person.role))) continue;
      topics.set(key, queued ? String(queued.text) : text);
    }
    // 发送失败可能早于创建模型调用，仍须保留用户向该成员明确提出的原始要求。
    if (!topics.has(id) && (!member || !row.invoked || all.some(call => !call.topicId))) topics.set(id, text);
    const lastTopic = all[0]?.topicId ?? id;
    const runProblem = row.problem as SquadProblem | null;
    for (const [key, prompt] of topics) {
      const current = calls.filter(call => (call.topicId ?? id) === key);
      const last = current[0] ?? all.find(call => (call.topicId ?? id) === key);
      const answer = current.find(call => call.replied);
      const received = new Set(current.flatMap(call => call.updateIds ?? []));
      // 群发只有在全员接收后才标记 sent。失败成员不能令已收到消息的同伴遗忘更新。
      const confirmed = new Set(current.flatMap(call => call.replied ? call.updateIds ?? [] : []));
      const additions = updates.filter(note => note.delivery === "steer" &&
        (note.sent === 1 && received.has(String(note.id)) || note.sent === 0 && confirmed.has(String(note.id))));
      // 同一运行可能包含多个排队话题，后续话题超时不改变早先已经完成的交付。
      const failure = current.find(call => call.problem);
      const fallback = key === lastTopic && !last?.replied && last?.reason !== "interrupted" &&
        !all.some(call => call.problem) ? runProblem ?? undefined : undefined;
      // 口头承诺和复核答复都可能先于宿主判定“尚未执行”。只在能确定所属话题时继承该状态。
      const unverified = runProblem === "uncertain" && !all.some(call => call.topicId) ? runProblem : undefined;
      const topicProblem = (key === id ? row.topic_problem : updates.find(note => note.id === key)?.problem) as SquadProblem | null;
      const problem = failure?.problem ?? (last?.truncated ? "truncated" : topicProblem ?? unverified ?? fallback);
      const failed = problem && !nonMemberProblems.has(problem)
        ? team.members.find(item => item.role === (failure ?? current[0])?.role) : undefined;
      history.push({ id: key, text: [prompt, ...additions.map(note => String(note.text))].join("\n"),
        files: !member && card?.files && key === lastTopic ? JSON.parse(String(card.files)) as GroupFile[] : undefined,
        answer: answer ? String(reply.get(answer.id)?.text ?? "") : "", reply: answer?.id,
        actions: current.reverse().flatMap(call => call.actions ?? []), failed, problem,
        incomplete: !last?.replied || last.truncated || !!problem ? 1 : 0 });
      if (history.length >= limit) return history;
    }
  }
  return history;
}
