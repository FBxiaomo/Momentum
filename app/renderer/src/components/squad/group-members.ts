import type { ApiProvidersData } from "@shared/platform-presets";
import { groupAddressText } from "@shared/squad-intent";
import { groupAllNames, groupRoster, groupTargets, squadRecipients, squadRoles, type GroupMember, type SquadModel,
  type SquadSettings, type SquadTurn } from "@shared/squad-team";
import { modelDisplay } from "../../lib/provider-brands";

export interface GroupChoice extends SquadModel {
  display: ReturnType<typeof modelDisplay>;
}

export function groupChoices(catalog: SquadModel[], providers: ApiProvidersData | null): GroupChoice[] {
  return catalog.map(item => ({ ...item, display: modelDisplay(providers, item) }));
}

export function newMember(choice: GroupChoice, members: readonly GroupMember[]): GroupMember {
  const { model, provider, route, display } = choice;
  const used = new Set([...groupAllNames, ...members.map(item => item.name.toLowerCase())]);
  const first = display.model.split("/").at(-1)?.match(/[\p{L}][\p{L}\p{N}]*/u)?.[0] || "AI";
  const base = Array.from(first).slice(0, 16).join("");
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = base + i;
  return { name, provider, model, route };
}

export function replacementMember(previous: GroupMember, choice: GroupChoice, members: readonly GroupMember[], choices: readonly GroupChoice[]) {
  const others = members.filter(member => member.route !== previous.route);
  const next = newMember(choice, others);
  const original = choices.find(item => item.route === previous.route);
  // 自动昵称跟随模型，手动昵称和分工偏好跟随成员。旧线路下线后无法推断原昵称，保守保留。
  if (!original || previous.name !== newMember(original, others).name) next.name = previous.name;
  if (previous.focus) next.focus = previous.focus;
  return next;
}

export function roomMembers(settings: SquadSettings | undefined, catalog: GroupChoice[], providers: ApiProvidersData | null) {
  if (settings?.team) return settings.team.members.map(({ budget: _budget, role: _role, ...member }) => member);
  const current = providers?.current && providers.configs[providers.current];
  // 不把第一条可用的陌生线路当作已选的默认模型。
  const first = current ? catalog.find(item => item.provider === current.id && item.model === current.model)
    : catalog.length === 1 ? catalog[0] : undefined;
  return first ? [newMember(first, [])] : [];
}

export function turnMembers(members: GroupMember[], turn?: SquadTurn) {
  return turn ? turn.names.flatMap(name => members.find(member => member.name === name) ?? []) : members;
}

export function roomAudience(members: GroupMember[], text: string, turn?: SquadTurn) {
  const team = groupRoster(turnMembers(members, turn));
  return turn ? groupTargets(team.members, text) : squadRecipients(team, text).members;
}

// 输入法候选、电子邮箱和地址中的 @ 均不触发成员选择。
export function mentionAt(text: string, caret: number) {
  const match = groupAddressText(text.slice(0, caret)).match(/(?:^|[\s，,、。！？!?:：])[@＠]([\p{L}\p{N}_-]*)$/u);
  return match ? { start: caret - match[1]!.length - 1, end: caret, query: match[1]!.toLowerCase() } : undefined;
}

interface MentionOption {
  name: string;
  display?: GroupChoice["display"];
  invite?: GroupMember;
}

// 先匹配群内昵称，再匹配模型和供应商。输入 @G 时 GLM 应排在 Open Design 之前。
export function mentionOptions(members: GroupMember[], choices: GroupChoice[], providers: ApiProvidersData | null,
  all: string, mention: ReturnType<typeof mentionAt>, allowInvite: boolean): MentionOption[] {
  const query = mention?.query;
  function rank(item: MentionOption) {
    if (!query || item.name.toLowerCase() === query || !item.display && groupAllNames.includes(query)) return 0;
    if (item.name.toLowerCase().startsWith(query) || !item.display && groupAllNames.some(tag => tag.startsWith(query))) return 1;
    if (item.name.toLowerCase().includes(query)) return 2;
    return item.display?.label.toLowerCase().includes(query) ? 3 : -1;
  }
  const people: MentionOption[] = members.map(member => ({ name: member.name,
    display: choices.find(item => item.route === member.route)?.display ?? modelDisplay(providers, member) }));
  if (members.length > 1) people.push({ name: all });
  const options = people.filter(item => rank(item) >= 0).sort((a, b) => rank(a) - rank(b));
  if (!mention || !allowInvite || members.length >= squadRoles.length) return options;
  // 这里直接按展示名搜索，按需生成候选昵称，不为大型模型目录创建额外的成员对象。
  for (const choice of choices) {
    if (members.some(item => item.route === choice.route) || query && !choice.display.label.toLowerCase().includes(query)) continue;
    const invite = newMember(choice, members);
    options.push({ name: invite.name, display: choice.display, invite });
    if (options.length >= 8) break;
  }
  return options;
}

export function addressMember(text: string, name: string, range?: ReturnType<typeof mentionAt>) {
  const tag = "@" + name + " ";
  if (range) return text.slice(0, range.start) + tag + text.slice(range.end).replace(/^ /, "");
  // 从成员按钮重新选择时替换句首的收件人，保留正文中的提及。
  return tag + text.replace(/^\s*(?:[@＠][\p{L}\p{N}_-]+(?:[\s，,、。！？!?:：]+|$))+/u, "");
}

export function audienceKey(members: GroupMember[], text: string, turn?: SquadTurn, selected?: string) {
  // 点选具体成员表示只发给此人。正文另有提及时，保留原文并要求确认实际收件人。
  if (selected && !groupAllNames.includes(selected.toLowerCase())) {
    const target = turnMembers(members, turn).find(member => member.name === selected);
    if (target) return JSON.stringify([target.route]);
  }
  return JSON.stringify(roomAudience(members, text, turn).map(member => member.route));
}
