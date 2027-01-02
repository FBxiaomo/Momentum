import { randomUUID } from "node:crypto";
import { z } from "zod";
import { THINKING_ORDER } from "../../../shared/thinking-levels";
import type { MlinReadGrant } from "../../../shared/mlin-coordination";
import type { MlinCoordinationStore } from "./store";

export type Selection = { provider: string; model: string; thinkingLevel: string };
export type SettingsTarget = {
  projectPath: string; sessionId: string; label: string;
  // 同步核对原文件、项目归属和归档状态。引用只留在主进程。
  valid: () => boolean;
};
export type ModelOption = Omit<Selection, "thinkingLevel"> & { levels: string[] };
export type SettingsSnapshot = { current: Selection; revision: string; busy: boolean; turn: number };
export type SettingsHost = {
  resolve(projectRef: string, sessionRef: string, grant: MlinReadGrant): Promise<SettingsTarget | undefined>;
  snapshot(target: SettingsTarget): SettingsSnapshot;
  models(): Promise<ModelOption[]>;
  confirm(detail: string, signal: AbortSignal): Promise<boolean>;
  apply(target: SettingsTarget, next: Selection, guard: () => void, atSend: boolean): Promise<Selection>;
};

const refFields = { projectRef: z.string().regex(/^prj_[0-9a-f]{12}$/), sessionRef: z.string().regex(/^ses_[0-9a-f]{12}$/) };
const query = z.object(refFields).strict();
const proposal = query.extend({ optionRef: z.string().uuid(), thinkingLevel: z.enum(THINKING_ORDER) }).strict();
export function validSettingsParams(tool: string, value: unknown) {
  return (tool === "mlin_model_options" ? query : proposal).safeParse(value).success;
}
export function sameSelection(a: Partial<Selection>, b: Partial<Selection>) {
  return a.provider === b.provider && a.model === b.model && a.thinkingLevel === b.thinkingLevel;
}

type Ticket = {
  target: SettingsTarget; grant: MlinReadGrant; before: SettingsSnapshot; expires: number;
  projectRef: string; sessionRef: string; option: ModelOption; owner: string;
};
type Pending = Ticket & { next: Selection; operation: string };
const display = (s: Selection) => s.provider + " / " + s.model + " · " + s.thinkingLevel;
const safeLabel = (value: string) => value.length > 0 && value.length <= 160 &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && !/https?:|[\\@]|(?:sk-|ghp_)[\w-]{8,}/i.test(value);

/** 只接受已获准查看的目标。读取候选与实际修改分别由受信宿主确认。 */
export class MlinSettingsCoordinator {
  private readonly offers = new Map<string, Ticket>();
  private readonly pending = new Map<string, Pending>();
  private readonly deciding = new Set<string>();
  private readonly receipts = new Map<string, { owner: string; ticket: Ticket; state: string }>();
  constructor(private readonly store: MlinCoordinationStore, private readonly host: SettingsHost,
    private readonly now: () => number = Date.now) {}

  private audit(ref: string, outcome: "allowed" | "denied" | "unavailable", action: "settings_preview" | "settings_queued" | "settings_apply" | "settings_result") {
    this.store.recordAudit({ action, principalKind: "desktop-tab", targetRef: ref, outcome,
      tool: action === "settings_preview" ? "mlin_model_options" : "mlin_propose_settings",
      reasonCode: outcome === "allowed" ? "ok" : outcome === "denied" ? "denied_by_user" : "invalid_state" });
  }

  private check(ticket: Ticket, signal?: AbortSignal) {
    const { target, grant, before } = ticket;
    if (signal?.aborted || this.now() >= ticket.expires || !this.store.isGrantStillValid(grant.id) ||
        this.store.isRevoked({ tool: "mlin_model_options" }) || this.store.isRevoked({ tool: "mlin_propose_settings" }) ||
        !target.valid() || !this.store.isAuditWritable()) throw Error("设置授权已失效，请重新选择");
    const live = this.host.snapshot(target);
    if (live.revision !== before.revision || live.turn !== before.turn || !sameSelection(live.current, before.current))
      throw Error("目标设置或回合已变化，请重新核对");
    return live;
  }

  private async confirm(detail: string, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(60_000);
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
    return !stop.aborted && await this.host.confirm(detail, stop) && !stop.aborted;
  }

  async options(input: unknown, grant: MlinReadGrant, owner: string, signal?: AbortSignal) {
    const refs = query.parse(input);
    if (!owner || grant.capability !== "sessions" || grant.principalKind !== "desktop-tab" ||
        grant.projectRef !== refs.projectRef || (grant.sessionRef && grant.sessionRef !== refs.sessionRef) ||
        !this.store.isGrantStillValid(grant.id)) throw Error("会话不可用");
    const target = await this.host.resolve(refs.projectRef, refs.sessionRef, grant);
    if (!target || !target.valid() || signal?.aborted || !this.store.isGrantStillValid(grant.id)) throw Error("会话不可用");
    const before = this.host.snapshot(target);
    const ticket = { ...refs, target, grant, owner, before, expires: Math.min(grant.expiresAt, this.now() + 300_000) };
    const probe = { ...ticket, option: { ...before.current, levels: [] } };
    this.check(probe, signal);
    this.audit(refs.sessionRef, "allowed", "settings_preview");
    if (!await this.confirm("允许 Mlin 查看以下会话的当前设置与可选供应商、模型和思考档位？\n" + target.label +
        "\n这些名称会发给当前助理模型。此次不会修改会话。", signal)) {
      this.audit(refs.sessionRef, "denied", "settings_preview");
      return { state: "denied" };
    }
    this.check(probe, signal);
    const models = await this.host.models();
    this.check(probe, signal);
    const allowed = models.filter(m => safeLabel(m.provider) && safeLabel(m.model) && m.levels.length > 0);
    if (!allowed.some(m => m.provider === before.current.provider && m.model === before.current.model))
      throw Error("原供应商不可用，请在项目中重新选择");
    for (const [key, old] of this.offers) if (old.expires <= this.now() || old.owner === owner) this.offers.delete(key);
    const options = allowed.slice(0, 128).map(option => {
      const optionRef = randomUUID();
      this.offers.set(optionRef, { ...ticket, option });
      return { optionRef, ...option };
    });
    while (this.offers.size > 512) this.offers.delete(this.offers.keys().next().value!);
    return { state: "available", current: before.current, options, expiresAt: ticket.expires };
  }

  async propose(input: unknown, grant: MlinReadGrant, owner: string, signal?: AbortSignal) {
    const args = proposal.parse(input);
    const ticket = this.offers.get(args.optionRef);
    if (!ticket || ticket.owner !== owner || ticket.grant.id !== grant.id || ticket.projectRef !== args.projectRef ||
        ticket.sessionRef !== args.sessionRef || !ticket.option.levels.includes(args.thinkingLevel)) throw Error("请重新选择支持的模型和档位");
    const { target, option, before, sessionRef } = ticket;
    const id = target.sessionId;
    if (this.deciding.has(id) || this.pending.has(id)) throw Error("该会话已有待处理的设置");
    const live = this.check(ticket, signal);
    const next = { provider: option.provider, model: option.model, thinkingLevel: args.thinkingLevel };
    if (sameSelection(next, live.current)) return { state: "unchanged", current: live.current };
    this.offers.delete(args.optionRef);
    this.deciding.add(id);
    try {
      const when = live.busy ? "本轮保持不变，下一条用户消息（含已排队消息）发送前应用。" : "现在修改该会话，不会自动发送消息。";
      const detail = [target.label, "原设置  " + display(before.current), "新设置  " + display(next), when,
        (next.provider !== live.current.provider ? "将切换供应商。" : "") +
          "下次发送会将会话历史和必要上下文交给所选供应商，可能产生费用，金额未知。",
        "仅此次有效，最晚于 " + new Date(ticket.expires).toLocaleTimeString() + " 到期。"].join("\n");
      this.audit(sessionRef, "allowed", "settings_preview");
      if (!await this.confirm(detail, signal)) {
        this.audit(sessionRef, "denied", "settings_result");
        return { state: "denied" };
      }
      const after = this.check(ticket, signal);
      if (after.busy !== live.busy) throw Error("会话状态已变化，请重新确认");
      const change = { ...ticket, next, operation: randomUUID() };
      if (after.busy) {
        this.audit(sessionRef, "allowed", "settings_queued");
        this.pending.set(id, change);
        this.receipt(change, "pending");
        return { state: "pending", operation: change.operation, current: live.current, next };
      }
      return await this.apply(change, false, signal);
    } finally { this.deciding.delete(id); }
  }

  private receipt(change: Pending, state: string) {
    this.receipts.set(change.operation, { owner: change.owner, ticket: change, state });
    if (this.receipts.size > 256) this.receipts.delete(this.receipts.keys().next().value!);
  }

  status(operation: string, owner: string) {
    const record = this.receipts.get(operation);
    if (!record || record.owner !== owner || !this.store.isGrantStillValid(record.ticket.grant.id) ||
        !record.ticket.target.valid() || !this.store.isAuditWritable()) return { state: "unavailable" };
    return { state: record.state === "pending" && record.ticket.expires <= this.now() ? "expired" : record.state };
  }

  private async apply(change: Pending, atSend: boolean, signal?: AbortSignal) {
    const { target, next, sessionRef, operation } = change;
    try {
      const guard = () => { if (this.check(change, signal).busy) throw Error("请等待当前回合结束"); };
      guard();
      this.audit(sessionRef, "allowed", "settings_apply");
      const current = await this.host.apply(target, next, guard, atSend);
      if (!sameSelection(current, next)) throw Error("设置读回不一致");
      this.receipt(change, "applied");
      this.audit(sessionRef, "allowed", "settings_result");
      return { state: "applied", operation, current };
    } catch {
      this.receipt(change, "unconfirmed");
      this.audit(sessionRef, "unavailable", "settings_result");
      throw Error("未确认设置生效，请在目标会话核对后再发送");
    }
  }

  hasPending(id: string) { return this.pending.has(id); }

  async beforeSend(id: string, projectPath: string) {
    const change = this.pending.get(id);
    if (!change) return;
    if (change.target.projectPath !== projectPath) throw Error("会话所属项目已改变");
    this.pending.delete(id);
    return (await this.apply(change, true)).current;
  }
}
