import type { DatabaseSync } from "node:sqlite";
import { squadSpend, type SquadRole, type SquadTeam, type SquadUsage } from "../../../shared/squad-team";
import type { SquadMetric, SquadProfile } from "../../../shared/squad-routing";

// 在本机取最近的 200 次同类尝试。失败、人工停止和超时也进入分母，未知价格不作为零元参与排名。
export function recentMetrics(db: DatabaseSync, profile: SquadProfile): SquadMetric[] {
  const rows = db.prepare(`WITH recent AS (
      SELECT r.id,r.team,r.roles,r.status,r.problem,r.revision,r.started,r.ended,r.task_id,r.rowid AS sequence
      FROM run_choices ch JOIN runs r ON r.id=ch.run_id
      WHERE ch.category=? AND r.status<>'running' ORDER BY ch.rowid DESC LIMIT 200
    ) SELECT recent.*, a.status AS current_status, json_extract(h.data,'$.previousStatus') AS prior_status,
      (SELECT count(*) FROM runs old WHERE old.task_id=recent.task_id AND old.rowid < recent.sequence) AS earlier,
      (SELECT json_group_array(json_extract(c.entry,'$.usage')) FROM calls c WHERE c.run_id=recent.id) AS usages
    FROM recent JOIN assignments a ON a.id=recent.task_id LEFT JOIN revision_data h
      ON h.task_id=recent.task_id AND h.version=recent.revision+1`).all(profile.type);
  const groups = new Map<string, SquadMetric>();
  for (const row of rows) {
    const team = JSON.parse(String(row.team)) as SquadTeam;
    const roles = JSON.parse(String(row.roles)) as SquadRole[];
    const participants = roles.map(role => team.members.find(member => member.role === role)!);
    const routes = participants.map(member => member.route);
    const key = JSON.stringify([roles, routes]);
    let metric = groups.get(key);
    if (!metric) {
      metric = { key, roles, routes, members: participants.map(item => item.provider + " / " + item.model),
        attempts: 0, passed: 0, accepted: 0, firstPass: 0, elapsed: 0, failures: 0, revised: 0,
        interventions: 0, spend: squadSpend([]) };
      groups.set(key, metric);
    }
    const usage = squadSpend(JSON.parse(String(row.usages)) as SquadUsage[]);
    metric.attempts++;
    const accepted = row.status === "done" && (row.prior_status ?? row.current_status) === "accepted";
    const passed = row.status === "done" && (roles.length > 1 || accepted);
    if (row.status === "paused") metric.failures++;
    if (passed) metric.passed++;
    if (accepted) metric.accepted++;
    if (passed && !row.earlier && row.revision === 1) metric.firstPass++;
    if (Number(row.revision) > 1) metric.revised++;
    if (row.problem === "question" || row.problem === "superseded" || row.problem === "stopped") metric.interventions++;
    metric.elapsed += Math.max(0, Number(row.ended) - Number(row.started));
    metric.spend.tokens += usage.tokens;
    metric.spend.usd += usage.usd;
    metric.spend.estimated ||= usage.estimated;
    metric.spend.unknown ||= usage.unknown;
  }
  return [...groups.values()];
}
