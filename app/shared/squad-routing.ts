import type { SquadRole, SquadSpend, SquadTeam } from "./squad-team";

export type SquadTaskType = "engineering" | "design" | "research" | "writing" | "general";
export interface SquadProfile { type: SquadTaskType; level: 1 | 2 | 3 | 4 | 5 }
export interface SquadMetric {
  key: string; roles: SquadRole[]; members: string[]; routes: string[];
  attempts: number; passed: number; accepted: number; firstPass: number; failures: number;
  revised: number; interventions: number; elapsed: number; spend: SquadSpend;
}
export interface SquadRecommendation {
  profile: SquadProfile; suggested: SquadRole[]; auto?: SquadRole[];
  alternatives?: SquadRole[][];
  metrics: SquadMetric[]; minimum: number;
}
export interface SquadChannels { wechat?: { key: string; label: string } }
export interface SquadMaterial { id: string; name: string; text: string; sha256: string; bytes: number }
export type SquadNoticeState = "pending" | "sent" | "failed";
export interface SquadOptions {
  method: "manual" | "suggested" | "auto" | "adaptive";
  roles: SquadRole[];
  mlin: boolean;
  wechat?: string;
  materialIds: string[];
}

// 只用于解释本地建议，不据此向尚未获选的端点派发请求。
export function squadProfile(text: string): SquadProfile {
  const types: [SquadTaskType, RegExp][] = [
    ["engineering", /代码|接口|测试|调试|脚本|实现|修复|函数|后端|前端|程序|\b(api|code|refactor|implement|test|bug|function|script|patch)\b/i],
    ["design", /渲染|灯光|建模|界面|视觉|配色|美术|设计|场景|\b(3d|ui|ux|design|render|lighting|scene)\b/i],
    ["research", /调研|研究|综述|调查|检索|资料|对比|\b(research|survey|compare|evidence)\b/i],
    ["writing", /文案|润色|翻译|改写|邮件|总结|大纲|摘要|\b(write|rewrite|summarize|translate|email|draft)\b/i],
  ];
  const hits = types.filter(([, pattern]) => pattern.test(text));
  const coupled = /并行|跨文件|端到端|架构|集成|多平台|复杂|\b(architecture|integration|multi-file|parallel|end-to-end)\b/i.test(text);
  const score = (text.length > 150 ? 1 : 0) + (text.length > 800 ? 1 : 0) + (coupled ? 2 : 0) +
    Math.max(0, hits.length - 1) + (/[1-9][、.)]/.test(text) || /分别|同时|依赖|以及/.test(text) ? 1 : 0);
  const level = Math.min(5, 1 + score) as SquadProfile["level"];
  return { type: hits[0]?.[0] ?? "general", level };
}

export function recommendedRoles(team: SquadTeam, profile: SquadProfile, metrics: SquadMetric[]): SquadRecommendation {
  const minimum = 5;
  // 统计按模型端点组合分组。至少两个组合具有同类型样本和人工接收记录，才允许自动选择。
  const eligible = metrics.filter(item => item.attempts >= minimum && item.accepted >= 2 &&
    item.passed / item.attempts >= 0.6 && item.roles.every((role, index) =>
      team.members.some(member => member.role === role && member.route === item.routes[index])));
  const rank = (stat: SquadMetric) => (stat.accepted + stat.passed + stat.firstPass) / (3 * stat.attempts);
  eligible.sort((a, b) => rank(b) - rank(a) ||
    Number(a.spend.unknown || a.spend.estimated) - Number(b.spend.unknown || b.spend.estimated) ||
    (!a.spend.unknown && !b.spend.unknown ? a.spend.usd / a.accepted - b.spend.usd / b.accepted : 0) ||
    a.elapsed / a.attempts - b.elapsed / b.attempts);
  const auto = eligible.length > 1 ? eligible[0]!.roles : undefined;
  const alternatives = eligible.filter(item => item.roles.length > 1).map(item => item.roles);
  const size = profile.level >= 4 ? 4 : profile.level >= 3 ? 3 : 2;
  const suggested = auto ?? team.members.slice(0, size).map(item => item.role);
  return { suggested, profile, metrics, minimum, auto, alternatives: alternatives.length > 1 ? alternatives : undefined };
}
