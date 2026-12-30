import { z } from "zod";
import { addressedByName, contactName, groupAddressText } from "./squad-intent";
import type { SquadNoticeState, SquadOptions, SquadProfile } from "./squad-routing";

export const squadRoles = ["lead", "maker", "specialist", "partner"] as const;
export const groupFocuses = ["research", "design", "implement", "review"] as const;
export type GroupFocus = typeof groupFocuses[number];
export const groupStrategies = ["auto", "discuss", "review"] as const;
export type GroupStrategy = typeof groupStrategies[number];
export const groupAllNames = ["all", "所有人"];
export const squadRole = z.enum(squadRoles);
export type SquadRole = z.infer<typeof squadRole>;

const budget = z.object({
  tokens: z.int().min(256).max(2_000_000),
  usd: z.number().min(0.0001).max(10_000).nullable(),
}).strict();
const route = z.string().regex(/^[a-f0-9]{64}$/);
const identifier = z.string().trim().min(1).max(300);
export const squadMember = z.object({
  role: squadRole,
  focus: z.enum(groupFocuses).optional(),
  name: z.string().trim().regex(/^[\p{L}\p{N}_-]{1,20}$/u),
  provider: identifier, model: identifier, route, budget,
}).strict();
export const squadTeam = z.object({
  members: z.array(squadMember).min(1).max(4), budget,
}).strict().refine(team => {
  const names = team.members.map(member => member.name.toLowerCase());
  return team.members.every((member, i) => member.role === squadRoles[i]) &&
    !names.some(name => groupAllNames.includes(name)) && new Set(names).size === names.length;
});
export type SquadBudget = z.infer<typeof budget>;
export type SquadMember = z.infer<typeof squadMember>;
export type SquadTeam = z.infer<typeof squadTeam>;
export interface SquadSettings { version: string | null; team: SquadTeam | null }
export interface SquadModel {
  provider: string;
  model: string;
  modelName?: string;
  route: string;
  host: string;
  priced: boolean;
}

// 群聊只选择实际接收消息的模型。沿用旧成员槽位，委派任务的预算与分工不参与群聊。
export const groupMembers = z.array(squadMember.omit({ budget: true, role: true })).min(1).max(squadRoles.length)
  .refine(members => {
    const names = members.map(item => item.name.toLowerCase());
    return !names.some(name => groupAllNames.includes(name)) && new Set(names).size === names.length &&
      new Set(members.map(item => item.route)).size === members.length;
  });
export type GroupMember = z.infer<typeof groupMembers>[number];
export const groupExecution = z.object({
  workspace: route,
  mode: z.enum(["readonly", "standard", "auto-review", "full"]),
}).strict();
export type GroupExecution = z.infer<typeof groupExecution>;
export interface GroupWorkspace { key: string; name: string; path: string; projectId?: string }

export function groupRoster(members: GroupMember[]): SquadTeam {
  // 兼容已有 team / runs 快照。只有旧版委派执行读取这些字段。
  const budget = { tokens: 60000, usd: null };
  return { budget, members: members.map((member, i) => ({ ...member, role: squadRoles[i]!, budget })) };
}

export const squadOperation = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("configure"), version: z.uuid().nullable(), team: squadTeam.nullable() }).strict(),
  z.object({ kind: z.literal("members"), version: z.uuid().nullable(), members: groupMembers }).strict(),
  z.object({ kind: z.literal("chat"), version: z.uuid().nullable(), id: z.uuid(), text: z.string().trim().min(1).max(24000),
    strategy: z.enum(groupStrategies).optional(),
    initial: groupMembers.optional(), quote: z.uuid().optional(), execution: groupExecution.optional() }).strict(),
  z.object({ kind: z.literal("interject"), runId: z.uuid(), id: z.uuid(), text: z.string().trim().min(1).max(24000),
    delivery: z.enum(["steer", "queue"]), quote: z.uuid().optional(), answerTo: z.uuid().optional(),
    audience: z.array(squadMember.shape.name).min(1).max(squadRoles.length).optional() }).strict(),
  z.object({ kind: z.literal("start"), version: z.uuid(), id: z.uuid(), revision: z.int().positive(), runId: z.uuid(),
    options: z.object({
      roles: z.array(squadRole).min(1).max(4), method: z.enum(["manual", "suggested", "auto", "adaptive"]),
      mlin: z.boolean(), wechat: route.optional(), materialIds: z.array(z.uuid()).max(4),
    }).strict().optional(),
  }).strict(),
  z.object({ kind: z.literal("stop"), id: z.uuid() }).strict(),
]);
export type SquadOperation = z.infer<typeof squadOperation>;
export type GroupInterjection = Extract<SquadOperation, { kind: "interject" }>;
export type GroupPhase = "open" | "discuss" | "inspect" | "plan" | "answer" | "execute" | "challenge" | "review" | "final";

export const squadProblems = ["budget", "unpriced", "model", "timeout", "cycle", "turns", "protocol", "review", "question", "superseded",
  "request", "uncertain", "source", "stopped", "conflict", "context", "truncated", "member", "distinct", "workspace", "tools"] as const;
export type SquadProblem = typeof squadProblems[number];
export type SquadStep = "chat" | "plan" | "produce" | "ask" | "answer" | "review" | "question";
export interface SquadUsage {
  /** Pi 开始的模型请求次数，不含传输层内部重试。早期记录没有该字段。 */
  requests?: number;
  input: number;
  output: number;
  cached: number;
  usd: number | null;
  estimated: boolean;
}
export interface SquadCall {
  id: string;
  contact?: { to: string; ask: string };
  problem?: SquadProblem;
  reason?: string;
  role: SquadRole;
  step: SquadStep;
  phase?: GroupPhase;
  topicId?: string;
  updateIds?: string[];
  to?: SquadRole;
  replyTo?: string;
  inputs: string[];
  manifests?: { id: string; role: SquadRole; files: { name: string; sha256: string }[] }[];
  startedAt: number;
  endedAt?: number;
  text?: string;
  truncated?: boolean;
  usage?: SquadUsage;
  responseModel?: string;
  modelName?: string;
  actions?: GroupAction[];
  verdict?: "pass" | "revise";
  workers?: SquadRole[];
}
export interface SquadEvidence {
  id: string;
  name: string;
  sha256: string;
  bytes: number;
  author: SquadRole;
  callId: string;
  owner?: { name: string; provider: string; model: string; revision: number };
  previous?: { id: string; revision: number };
}
export interface SquadRun {
  strategy?: GroupStrategy;
  tasks?: GroupTask[];
  id: string;
  taskId: string | null;
  revision: number;
  team: SquadTeam;
  roles: SquadRole[];
  status: "running" | "paused" | "done";
  problem?: SquadProblem;
  startedAt: number;
  endedAt?: number;
  calls: SquadCall[];
  files: SquadEvidence[];
  profile?: SquadProfile;
  method?: SquadOptions["method"];
  mlin?: boolean;
  wechat?: SquadNoticeState;
  materialNames?: string[];
}
export interface SquadSpend {
  tokens: number;
  usd: number;
  unknown: boolean;
  estimated: boolean;
}
export interface SquadHistory {
  runs: SquadRun[];
  spent: SquadSpend;
  byRole: Partial<Record<SquadRole, SquadSpend>>;
  more: boolean;
}
export interface SquadSpeaker {
  inReplyTo?: { name: string; sequence: number };
  interrupted?: boolean;
  contact?: SquadCall["contact"];
  phase?: GroupPhase;
  name: string;
  role: SquadRole;
  provider: string;
  model: string;
  modelName?: string;
  responseModel?: string;
  actions?: GroupAction[];
  truncated?: boolean;
}
export interface GroupAction {
  tool: string; label: string; state: "running" | "ok" | "failed";
  id?: string;
  startedAt?: number;
  endedAt?: number;
  path?: string;
  change?: { added: number; removed: number; truncated: boolean; created: boolean };
}
export interface SquadPreview { id: string; name: string; text: string; actions?: GroupAction[]; continuing?: boolean; phase?: GroupPhase }
export interface GroupTask {
  id: string;
  name: string;
  task: string;
  targets?: string[];
  /** 本机用真实任务 ID 关联修正，模型仅使用本话题中可见的任务序号。 */
  retryOf?: string;
  resolvedBy?: string;
  problem?: SquadProblem;
  status: "queued" | "running" | "done" | "blocked" | "cancelled";
  reason?: "dependency" | "noEvidence" | "failure" | "redirected" | "choice";
  /** 已完成的操作，不能当作用户目标已通过验收。 */
  evidence?: { read: number; write: number; command: number };
  /** Names in the same dispatch, never model routes. */
  after: string[];
  readonly?: boolean;
}
export interface SquadTurn {
  strategy?: GroupStrategy;
  startedAt?: number;
  endedAt?: number;
  coordinator?: string;
  currentTopic?: { id: string; text: string };
  audience?: { name: string; route: string }[];
  active?: { name: string; phase?: GroupPhase }[];
  queued?: number;
  quotedGoalId?: string;
  tasks?: GroupTask[];
  question?: { id?: string; from: string; text: string; options: string[] };
  failures?: { callId: string; name: string; role: SquadRole; provider: string; model: string; persisted?: boolean;
    route: string; questionId?: string; original?: string;
    phase?: GroupPhase; problem: SquadProblem; reason?: string; actions?: GroupAction[] }[];
  waiting?: boolean;
  id: string;
  status: SquadRun["status"];
  problem?: SquadProblem;
  names: string[];
  spent: SquadSpend;
  workspace?: string;
  mode?: GroupExecution["mode"];
  interruptedActions?: GroupAction[];
  hasTruncatedReply?: boolean;
}
export type SquadRecipient = { members: SquadMember[]; unknown?: string };

// 只识别显式提及，不把邮箱、网址或引用里的 @ 当成新增收件人。
export function squadRecipients(team: Pick<SquadTeam, "members">, text: string): SquadRecipient {
  const found = new Set<SquadMember>();
  for (const match of groupAddressText(text).matchAll(/(?:^|[\s，,、。！？!?:：])[@＠]([\p{L}\p{N}_-]+)/gu)) {
    const name = match[1]!.toLowerCase();
    if (groupAllNames.includes(name)) team.members.forEach(member => found.add(member));
    else {
      const member = team.members.find(item => item.name.toLowerCase() === name);
      if (!member) return { members: [], unknown: match[1] };
      found.add(member);
    }
  }
  const directed = !found.size && addressedByName(team.members, text);
  const unknown = !found.size && !directed && contactName(text);
  if (unknown) return { members: [], unknown };
  return { members: found.size ? [...found] : directed ? [directed] : team.members.slice(0, 1) };
}

// 插话限于本轮参与者。无点名时发给全体，明确点名时仅交给被点名者。
export function groupTargets(members: SquadMember[], text: string) {
  if (!/(?:^|[\s，,、。！？!?:：])[@＠][\p{L}\p{N}_-]/u.test(groupAddressText(text))) {
    const directed = addressedByName(members, text);
    return directed ? [directed] : contactName(text) ? [] : members;
  }
  return squadRecipients({ members }, text).members;
}

export function squadSpend(usages: SquadUsage[]): SquadSpend {
  return usages.reduce<SquadSpend>((total, usage) => ({
    tokens: total.tokens + usage.input + usage.output + usage.cached, usd: total.usd + (usage.usd ?? 0),
    unknown: total.unknown || usage.usd === null, estimated: total.estimated || usage.estimated,
  }), { tokens: 0, usd: 0, unknown: false, estimated: false });
}
