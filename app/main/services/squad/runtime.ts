import { createHash, randomUUID } from "node:crypto";
import { squadCommand, type SquadChange, type SquadTask } from "../../../shared/squad";
import { groupRoster, squadOperation, squadProblems, squadRecipients, type GroupAction, type SquadCall, type SquadMember, type SquadPreview,
  type SquadProblem, type SquadRole, type SquadTeam, type SquadUsage } from "../../../shared/squad-team";
import { cancellable } from "../form-assist-service";
import { invokeSquad, physical, reserveUsage, squadCatalog, validateTeam, type SquadBackend, type SquadInput } from "./models";
import { interpret, SquadQuestions, taskInput, type WorkStep } from "./protocol";
import { GroupConversation, type GroupRound } from "./group-conversation";
import { contactSuggestion, groupPreview, groupReply } from "./group-dialogue";
import type { SquadStore } from "./store";
import { recommendedRoles, squadProfile, type SquadChannels, type SquadMaterial,
  type SquadOptions } from "../../../shared/squad-routing";
import { outputFiles } from "./artifacts";
import type { GroupDirectory, GroupWorkspaces } from "./group-workspace";
import type { GroupTurn } from "./group-execution";
import { replyInGroup } from "./group-reply";
import { groupFailureReason } from "./group-recovery";
import { groupInspectionRequested, localGroupRequest } from "../../../shared/squad-intent";
import { assertGitWorkspaceAvailable } from "../git-workbench-reservations";

export interface SquadNotifier {
  channels(): SquadChannels;
  wechat(key: string, delivered: boolean): Promise<boolean>;
}

interface Active {
  id: string; controller: AbortController; team: SquadTeam; task?: SquadTask;
  previews: Map<string, SquadPreview>; lastUpdate: number;
  options?: SquadOptions;
  choices?: SquadRole[][];
  staged?: Map<SquadRole, SquadCall>;
  directory?: GroupDirectory;
  conversation?: GroupConversation;
}
interface Round {
  member: SquadMember; step: WorkStep | "chat"; input: SquadInput; inputs: string[];
  target?: SquadRole; replyTo?: string; review?: { member: SquadMember; input: SquadInput };
  execution?: GroupTurn;
  brief?: GroupRound["brief"];
  topicId?: string;
  updateIds?: string[];
  directive?: GroupRound["directive"];
  inbox?: GroupRound["inbox"];
  phaseSignal?: AbortSignal;
  contacts?: string[];
}

// 只有实际请求占用名额。成员等待对方回复时不持锁，也不占用推理槽。
class Slots {
  private count = 0;
  private queue = new Set<() => void>();
  async run<T>(signal: AbortSignal, work: () => Promise<T>) {
    signal.throwIfAborted();
    if (this.count >= 2) {
      await new Promise<void>((resolve, reject) => {
        const cancel = () => { this.queue.delete(resume); reject(signal.reason); };
        const resume = () => { this.queue.delete(resume); signal.removeEventListener("abort", cancel); resolve(); };
        this.queue.add(resume);
        signal.addEventListener("abort", cancel, { once: true });
      });
    } else this.count++;
    try { signal.throwIfAborted(); return await work(); }
    finally {
      const next = this.queue.values().next().value;
      if (next) next();
      else this.count--;
    }
  }
}
function issue(error: unknown): SquadProblem {
  return squadProblems.find(name => error instanceof Error && error.message === "SQUAD_" + name.toUpperCase()) ?? "request";
}
function manifest(call: SquadCall) {
  const files = outputFiles(call).files.map(file => ({
    name: file.name, sha256: createHash("sha256").update(file.content).digest("hex"),
  }));
  return { id: call.id, role: call.role, files };
}

export class SquadRuntime {
  private readonly active = new Map<string, Active>();
  private readonly slots = new Slots();
  private closed = false;
  constructor(private readonly store: SquadStore, private readonly backend: () => Promise<SquadBackend>,
    private readonly notify: (change: SquadChange) => void, private readonly timeout = 120000,
    private readonly notifier?: SquadNotifier, private readonly workspaces?: GroupWorkspaces) {
    store.recoverOnOpen();
  }
  hasRunningProjectWork(matches: (directory: string) => boolean): boolean {
    return [...this.active.values()].some(job => job.directory && matches(job.directory.workspace.path));
  }
  async catalog() { return squadCatalog((await this.backend()).runtime); }
  room(page: number) {
    const room = this.store.room(page);
    const turn = room.activeTurn ?? room.items.find(item => item.turn?.status === "running")?.turn;
    const job = turn && this.active.get(turn.id);
    const conversation = job?.conversation;
    if (turn && job && conversation?.names) {
      turn.names = conversation.names;
      turn.coordinator = conversation.coordinator;
      turn.currentTopic = conversation.currentTopic;
      turn.active = Array.from(job.previews.values(), ({ name, phase }) => ({ name, phase }));
      turn.queued = conversation.queued;
      turn.waiting = conversation.waiting;
      turn.question = conversation.question;
      turn.tasks = conversation.tasks.map(task => ({ ...task }));
    }
    return room;
  }
  monitor() {
    const job = [...this.active.values()].find(item => item.conversation);
    const group = job?.conversation;
    if (!job || !group) return [];
    return (group.names ?? []).map(name => {
      const preview = [...job.previews.values()].find(item => item.name === name);
      const action = preview?.actions?.slice().reverse().find(item => item.state === "running");
      const task = group.tasks.slice().reverse().find(item => item.name === name);
      const status = group.question?.from === name ? "question" : group.waiting && !group.question ? "paused" :
        action ? "tool" : preview?.phase ?? (preview ? "chat" : task?.status ?? "idle");
      return { name, status, detail: (status === "question" ? group.question?.text ?? "" :
        action?.path || action?.label || task?.task || "").slice(0, 120) };
    });
  }
  preview(id: string) {
    // 按界面刷新频率隐藏末尾的调度指令，避免每个流式片段都重新扫描长段落。
    return [...this.active.get(id)?.previews.values() ?? []].map(item => ({ ...item, text: groupPreview(item.text) }));
  }
  channels() { return this.notifier?.channels() ?? {}; }
  private suggest(task: SquadTask, team: SquadTeam) {
    const profile = squadProfile([task.brief, task.criteria, ...task.changes.map(change => change.note)].join("\n"));
    return recommendedRoles(team, profile, this.store.ledger.metrics(profile));
  }
  async recommend(id: string) {
    const task = await this.store.detail(id);
    const { team } = this.store.ledger.settings();
    return task && team ? this.suggest(task, team) : null;
  }

  async commit(input: unknown, resolveMaterials?: (id: string, revision: number, ids: string[]) => SquadMaterial[]) {
    if (this.closed) throw Error("SQUAD_CONFLICT");
    const parsed = squadOperation.safeParse(input);
    if (!parsed.success) {
      const command = squadCommand.parse(input);
      await this.store.commit(command);
      if (command.kind === "cancel" || command.kind === "revise") for (const job of this.active.values()) {
        if (job.task?.id === command.id && job.task.revision === (command.revision ?? 1)) {
          this.stop(job, command.kind === "cancel" ? "stopped" : "superseded");
        }
      }
      return;
    }
    const command = parsed.data;
    const { ledger } = this.store;
    if (command.kind === "interject") {
      const group = this.active.get(command.runId)?.conversation;
      if (!group) throw Error("SQUAD_CONFLICT");
      group.interject(command);
      return;
    }
    if (command.kind === "configure" || command.kind === "members") {
      const team = command.kind === "members" ? groupRoster(command.members) : command.team;
      if (team) {
        const { runtime } = await this.backend();
        if (command.kind === "configure") validateTeam(runtime, team);
        else {
          // 多个供应商同时下线时也能逐个移除或更换。新加入的线路始终校验，发送前另行校验实际收件人。
          const saved = ledger.settings().team?.members ?? [];
          for (const member of team.members) {
            const retained = saved.some(item => item.route === member.route &&
              item.provider === member.provider && item.model === member.model);
            if (!retained) physical(runtime, member);
          }
        }
      }
      if (this.closed) throw Error("SQUAD_CONFLICT");
      if (command.kind === "members" && [...this.active.values()].some(job => !job.task)) throw Error("SQUAD_BUSY");
      ledger.configure(command.version, team);
      for (const job of this.active.values()) this.stop(job, "model");
      this.notify({ kind: "settings" });
      return;
    }
    if (command.kind === "stop") {
      const job = this.active.get(command.id);
      if (job) this.stop(job, "stopped");
      return;
    }
    const directory = command.kind === "chat" && command.execution ? this.workspaces?.resolve(command.execution.workspace) : undefined;
    if (command.kind === "chat" && command.execution && !directory) throw Error("SQUAD_WORKSPACE");
    let version = command.version;
    let initialRuntime: SquadBackend["runtime"] | undefined;
    if (command.kind === "chat" && command.initial) {
      const team = groupRoster(command.initial);
      if (ledger.settings().team || !squadRecipients(team, command.text).members.length) throw Error("SQUAD_CONFLICT");
      initialRuntime = (await this.backend()).runtime;
      for (const member of team.members) physical(initialRuntime, member);
      if (this.closed) throw Error("SQUAD_CONFLICT");
      ledger.configure(version, team);
      version = ledger.settings().version;
      this.notify({ kind: "settings" });
    }
    if (!version) throw Error("SQUAD_MODEL");
    const team = ledger.team(version);
    const job: Active = { id: command.kind === "chat" ? command.id : command.runId,
      team, controller: new AbortController(), previews: new Map(), lastUpdate: 0 };
    if (command.kind === "chat") {
      const { members } = squadRecipients(team, command.text);
      if (!members.length) throw Error("SQUAD_MEMBER");
      const local = localGroupRequest(command.text, command.quote);
      const runtime = local ? undefined : initialRuntime ?? (await this.backend()).runtime;
      if (this.closed) throw Error("SQUAD_CONFLICT");
      const lead = members.findIndex(member => member.role === "lead");
      if (lead > 0) members.unshift(...members.splice(lead, 1));
      const models = members.map(member => {
        if (!runtime) return;
        try { return physical(runtime, member); }
        catch (error) {
          if (members.length === 1) throw error;
          // 单个离线成员留在收件名单，调度时单独标记其失败，其他成员仍可回应。
          return undefined;
        }
      });
      directory?.check();
      if (directory) assertGitWorkspaceAvailable(directory.workspace.path);
      job.directory = directory;
      const restrict = command.strategy === "discuss" || command.strategy && groupInspectionRequested(command.text);
      const execution = restrict && command.execution ? { ...command.execution, mode: "readonly" as const } : command.execution;
      if (!ledger.start({ id: job.id, taskId: null, version, revision: 1,
        roles: members.map(item => item.role), text: command.text, quote: command.quote, execution,
        strategy: command.strategy })) return;
      // 预检已经确认无法绑定的线路不能进入派工与复核候选。保留失败卡，便于单独修复。
      const offline = command.strategy && runtime ? members.filter((_, i) => !models[i]) : [];
      for (const person of offline) {
        const callId = randomUUID();
        ledger.reserve(job.id, { id: callId, role: person.role, step: "chat", phase: "discuss", inputs: [], startedAt: Date.now(),
          usage: { requests: 0, input: 0, output: 0, cached: 0, usd: 0, estimated: false } });
        ledger.failCall(job.id, callId, "model");
      }
      const conversation = job.conversation = new GroupConversation({ id: job.id, version, members, models, ledger, roster: team.members, offline,
        signal: job.controller.signal, directory, execution, strategy: command.strategy,
        changed: () => this.changed(job), call: round => this.call(job, round) });
      this.launch(job, () => conversation.run(command.text, command.quote));
    } else {
      const task = await this.store.detail(command.id);
      if (!task?.linked) throw Error("SQUAD_SOURCE");
      if (task.question) throw Error("SQUAD_QUESTION");
      if (this.closed) throw Error("SQUAD_CONFLICT");
      const options: SquadOptions = command.options ?? { roles: ["lead", "maker"], method: "manual", mlin: false, materialIds: [] };
      const { roles, method } = options;
      const members = team.members.filter(member => roles.includes(member.role));
      const suggestion = this.suggest(task, team);
      const valid = (expected?: SquadRole[]) => JSON.stringify(expected) === JSON.stringify(roles);
      const adaptive = suggestion.alternatives;
      const pool = adaptive && team.members.map(item => item.role).filter(role => adaptive.some(group => group.includes(role)));
      if (!valid(members.map(member => member.role)) || roles[0] !== "lead" ||
        method === "auto" && !valid(suggestion.auto) || method === "suggested" && !valid(suggestion.suggested) ||
        method === "adaptive" && !valid(pool)) throw Error("SQUAD_CONFLICT");
      const change = task.changes.at(-1);
      const kept = Object.keys(change?.kept ?? {});
      if (change?.planId && (roles.length === 1 || method !== "manual") ||
        change?.scope === "output" && roles.length === kept.length + 1 ||
        kept.some(role => !roles.includes(role as SquadRole)) ||
        change?.scope === "review" && roles.length !== kept.length + 1) throw Error("SQUAD_CONFLICT");
      if (options.wechat && this.channels().wechat?.key !== options.wechat) throw Error("SQUAD_CHANNEL");
      const materials = resolveMaterials?.(task.id, task.revision, options.materialIds) ?? [];
      if (materials.length !== options.materialIds.length || materials.length && task.source.kind !== "project") throw Error("SQUAD_MATERIAL");
      job.task = task;
      job.options = options;
      if (method === "adaptive") job.choices = adaptive;
      job.team = { ...team, members };
      if (!ledger.start({ id: job.id, taskId: task.id, version: command.version, revision: command.revision, roles,
        options, profile: suggestion.profile, materialNames: materials.map(item => item.name + " · " + item.sha256) })) return;
      this.launch(job, () => this.work(job, task, materials));
    }
  }
  private launch(job: Active, work: () => Promise<void>) {
    this.active.set(job.id, job);
    this.changed(job);
    void work().catch(reason => {
      if (!this.closed && !job.controller.signal.aborted) {
        job.controller.abort();
        this.store.ledger.finish(job.id, issue(reason));
      }
    }).finally(() => {
      if (this.active.get(job.id) === job) this.active.delete(job.id);
      if (!this.closed) {
        this.changed(job);
        if (job.task && job.options?.wechat) void this.sendNotice(job.task.id, job.id, job.options.wechat)
          .catch(() => console.warn("[squad] 无法保存提醒状态"));
      }
    }).catch(() => console.warn("[squad] 无法保存执行状态，重启后将核对未完成请求"));
  }
  private async sendNotice(taskId: string, runId: string, key: string) {
    let sent = false;
    try {
      const current = await this.store.detail(taskId);
      if (this.closed || !current?.linked || current.runId !== runId || !this.notifier ||
        !["open", "delivered"].includes(current.status)) return;
      const run = this.store.ledger.history(taskId, 0).runs[0];
      if (run?.id !== runId || run.wechat !== "pending" ||
        run.problem && ["stopped", "source", "superseded", "model", "conflict"].includes(run.problem)) return;
      sent = await this.notifier.wechat(key, run.status === "done");
    } catch { sent = false; }
    finally {
      if (!this.closed) {
        this.store.ledger.completeNotice(runId, sent);
        this.notify({ kind: "run", id: taskId });
      }
    }
  }
  private changed(job: Active) {
    this.notify(job.task ? { kind: "task", id: job.task.id, source: job.task.source } : { kind: "message" });
  }
  private progress(job: Active) {
    this.notify(job.task ? { kind: "run", id: job.task.id } : { kind: "message" });
  }
  private stop(job: Active, reason: SquadProblem) {
    this.store.ledger.finish(job.id, reason);
    job.controller.abort();
    this.active.delete(job.id);
    this.changed(job);
  }
  detach(projectId: string, sessionId?: string) {
    this.store.detach(projectId, sessionId);
    for (const job of this.active.values()) {
      const source = job.task?.source;
      if (!sessionId && job.directory?.workspace.projectId === projectId) this.stop(job, "workspace");
      if (source?.kind === "project" && source.projectId === projectId && (!sessionId || source.sessionId === sessionId)) {
        this.stop(job, "source");
      }
    }
  }
  async recheck(sessionId?: string) {
    for (const job of this.active.values()) {
      const source = job.task?.source;
      if (source?.kind !== "project" || sessionId && source.sessionId !== sessionId) continue;
      const current = await this.store.detail(job.task!.id).catch(() => null);
      if (!this.closed && !current?.linked && this.active.get(job.id) === job) this.stop(job, "source");
    }
  }
  close() {
    this.closed = true;
    for (const job of this.active.values()) job.controller.abort();
    this.active.clear();
    this.store.close();
  }
  private async call(job: Active, round: Round) {
    const { member, step, target, replyTo, inputs, review } = round;
    const active = round.phaseSignal ? AbortSignal.any([job.controller.signal, round.phaseSignal]) : job.controller.signal;
    return this.slots.run(active, async () => {
      const timer = new AbortController();
      const timeout = setTimeout(() => timer.abort(), round.execution ? this.timeout * 5 :
        step === "answer" ? Math.min(this.timeout, 60000) : this.timeout);
      const signal = AbortSignal.any([active, timer.signal]);
      const { ledger } = this.store;
      const id = randomUUID();
      let reserved = false;
      let failureReason: string | undefined;
      let observed: SquadUsage = { input: 0, output: 0, cached: 0, usd: 0, estimated: false };
      // 在新阶段接管前同步保存检查点。不能等旧流的异步清理结束后再更新进度。
      const interrupted = () => {
        if (!reserved) return;
        try {
          const checkpoint = ledger.interruptCall(job.id, id, observed);
          if (checkpoint?.actions?.length && round.phaseSignal?.aborted && !job.controller.signal.aborted) {
            job.conversation?.interrupted(member, checkpoint);
          }
        } catch {
          console.warn("[squad] 未能保存本次中断的操作记录");
        }
      };
      try {
        const backend = await cancellable(this.backend(), signal);
        signal.throwIfAborted();
        const { runtime } = backend;
        if (job.task) {
          validateTeam(runtime, job.team);
          if (job.task.source.kind === "project" && !(await cancellable(this.store.detail(job.task.id), signal))?.linked) throw Error("SQUAD_SOURCE");
        }
        signal.throwIfAborted();
        // 等待并发名额后再取清单。只分享已提交且格式正确的文件名和摘要，不复制其他成员的正文。
        const manifests = step === "produce" || step === "answer" ?
          Array.from(job.staged?.values() ?? []).filter(part => part.role !== member.role).map(manifest) : [];
        const input = manifests.length ? { ...round.input, body: JSON.stringify({
          ...JSON.parse(round.input.body) as Record<string, unknown>, completedFiles: manifests,
        }) } : round.input;
        const model = physical(runtime, member);
        const usage = reserveUsage(runtime, model, input);
        const call: SquadCall = { id, role: member.role, step, inputs, manifests: manifests.length ? manifests : undefined,
          modelName: model.name, replyTo, startedAt: Date.now(), usage, phase: round.brief?.phase,
          topicId: round.topicId, updateIds: round.updateIds };
        let hold: { role: SquadRole; usage: SquadUsage } | undefined;
        if (review) {
          const reserved = reserveUsage(runtime, physical(runtime, review.member), review.input);
          hold = { role: review.member.role, usage: reserved };
        }
        ledger.reserve(job.id, call, hold);
        reserved = true;
        if (step === "chat") active.addEventListener("abort", interrupted, { once: true });
        const update = (text: string, actions?: GroupAction[], changed = false, continuing = false) => {
          if (signal.aborted) return;
          // 仅在实际续写时给讨论成员新的响应时间，执行成员仍受整轮工具时限约束。
          if (continuing && !round.execution) timeout.refresh();
          if (changed) {
            call.actions = actions;
            ledger.progress(job.id, call);
          }
          job.previews.set(id, { id, name: member.name, text, actions, continuing, phase: round.brief?.phase });
          if (changed || Date.now() - job.lastUpdate >= 80) {
            job.lastUpdate = Date.now();
            this.notify({ kind: "preview", id: job.id });
          }
        };
        if (step === "chat") update("");
        this.progress(job);
        const guard = () => { ledger.guard(job.id); };
        const result = await cancellable(step === "chat" ?
          replyInGroup({ callId: id, backend, member, input, reservation: usage, signal, guard, preview: update, turn: round.execution,
            inbox: round.inbox, brief: round.brief, account: usage => { observed = usage; } }) :
          invokeSquad(backend, member, input, usage, signal, guard), signal);
        signal.throwIfAborted();
        ledger.settle(job.id, call, result.usage);
        const message = result.message;
        if (message.stopReason === "length" && step !== "chat") throw Error("SQUAD_TRUNCATED");
        if (message.stopReason !== "stop" && message.stopReason !== "length") {
          failureReason = groupFailureReason(message.errorMessage);
          throw Error(failureReason === "timeout" ? "SQUAD_TIMEOUT" : "SQUAD_REQUEST");
        }
        if (message.provider !== member.provider || message.model !== member.model) throw Error("SQUAD_MODEL");
        if (message.content.some(block => block.type === "toolCall")) throw Error("SQUAD_PROTOCOL");
        const text = message.content.flatMap(block => block.type === "text" ? block.text : []).join("");
        if (message.stopReason === "length") {
          const partial = round.brief ? groupPreview(text.trimEnd()) : text;
          return ledger.record(job.id, id, { step: "chat", truncated: true,
            text: partial.trim() ? interpret("chat", partial).text : "", responseModel: message.responseModel?.slice(0, 300) });
        }
        const parsed = round.brief && groupReply(text, round.brief, member);
        round.directive = parsed?.directive;
        const suggestion = round.contacts?.length ? contactSuggestion(text, round.contacts) : undefined;
        const output = interpret(step, parsed?.text ?? suggestion?.text ?? text, target);
        if (output.step === "plan") {
          if (job.choices) {
            const selected = job.choices.find(group => JSON.stringify(group.slice(1)) === JSON.stringify(output.workers));
            if (!selected) throw Error("SQUAD_MEMBER");
            ledger.selectRoles(job.id, selected);
            job.team = { ...job.team, members: job.team.members.filter(item => selected.includes(item.role)) };
          } else if (output.workers) throw Error("SQUAD_PROTOCOL");
        }
        const recorded = ledger.record(job.id, id, { ...output, contact: suggestion?.contact, replyTo, to: output.to ?? (output.step === "answer" ? target : undefined),
          responseModel: message.responseModel?.slice(0, 300) });
        if (recorded.step === "question") throw Error("SQUAD_QUESTION");
        if (recorded.step === "produce") {
          outputFiles(recorded);
          job.staged?.set(member.role, recorded);
        }
        return recorded;
      } catch (reason) {
        const problem = timer.signal.aborted ? "timeout" : issue(reason);
        if (step === "chat" && !active.aborted && !this.closed && problem !== "conflict" && problem !== "workspace") {
          if (!reserved) {
            ledger.reserve(job.id, { id, role: member.role, step, phase: round.brief?.phase, inputs,
              topicId: round.topicId, startedAt: Date.now(), usage: { input: 0, output: 0, cached: 0, usd: 0, estimated: false } });
          }
          const failed = ledger.failCall(job.id, id, problem, timer.signal.aborted ? "deadline" : failureReason ?? groupFailureReason(reason),
            reserved ? observed : undefined);
          if (["request", "timeout", "model", "context", "tools"].includes(problem)) {
            return failed;
          }
        }
        if (timer.signal.aborted) throw Error("SQUAD_TIMEOUT");
        throw reason;
      } finally {
        active.removeEventListener("abort", interrupted);
        clearTimeout(timeout);
        timer.abort();
        job.previews.delete(id);
        if (!this.closed && !job.controller.signal.aborted) this.progress(job);
      }
    });
  }
  private async work(job: Active, task: SquadTask, materials: SquadMaterial[]) {
    const lead = job.team.members[0];
    let workers = job.team.members.slice(1);
    const staged = job.staged = new Map<SquadRole, SquadCall>();
    const questions = new SquadQuestions();
    const change = task.changes.at(-1);
    const reference = change?.reference ? this.store.revisions(task.id, 0).items[0]?.previous : undefined;
    const roster = () => job.team.members.map(item => ({ role: item.role, name: item.name }));
    const shared = {
      previousDelivery: reference, files: materials.map(({ name, text, sha256 }) => ({ name, text, sha256 })),
      instructions: workers.length ? "Divide the work by role. Keep each output independently usable. Review interfaces across outputs."
        : "Work alone. If clarification is required, ask the user directly.",
    };
    const send = (member: SquadMember, step: WorkStep, peers: SquadCall[], target?: SquadMember, replyTo?: string) =>
      this.call(job, {
        member, step, input: taskInput(step, member, task, peers, { ...shared, roster: roster(), yourRole: member.role,
          workerChoices: step === "plan" ? job.choices?.map(group => group.slice(1)) : undefined }),
        inputs: peers.map(peer => peer.id), target: target?.role, replyTo,
        review: step === "review" || !workers.length ? undefined : {
          member: lead, input: taskInput("review", lead, task, [], { ...shared, roster: roster(), draft: " ".repeat(4096 * workers.length) }),
        },
      });
    const discuss = async (member: SquadMember, step: "produce" | "review", initial: SquadCall[], target: SquadMember) => {
      const peers = [...initial];
      for (;;) {
        const output = await send(member, step, peers, target);
        if (output.step !== "ask") return output;
        questions.ask(output);
        const recipient = job.team.members.find(item => item.role === output.to);
        if (!recipient) throw Error("SQUAD_MEMBER");
        // 回答者仅获得问题和已有方案。不会把其他成员正在生成的私有草稿搬进请求。
        const existing = staged.get(recipient.role);
        const answer = await send(recipient, "answer", [...initial.filter(peer => peer.step === "plan"),
          ...existing ? [existing] : [], output], member, output.id);
        if (answer.step === "ask") questions.ask(answer);
        questions.answer(answer);
        peers.push(output, answer);
      }
    };
    const drafts: SquadCall[] = [];
    if (!workers.length) {
      drafts.push(await send(lead, "produce", []));
    } else {
      const plan = this.store.ledger.peer(task.id, change?.planId) ?? await send(lead, "plan", [], workers[0]);
      workers = job.team.members.slice(1);
      for (const worker of workers) {
        const retained = this.store.ledger.peer(task.id, change?.kept?.[worker.role]);
        if (!retained) continue;
        if (retained.role !== worker.role) throw Error("SQUAD_CONFLICT");
        outputFiles(retained);
        staged.set(worker.role, retained);
      }
      // 各成员只提交自己的候选文件。独立命名空间以运行 ID、角色和调用 ID 区分同名文件。
      const parts = await Promise.all(workers.map(worker => staged.get(worker.role) ?? discuss(worker, "produce", [plan], lead)));
      drafts.push(...parts);
      const review = await discuss(lead, "review", [plan, ...drafts], workers[0]);
      if (review.verdict !== "pass") throw Error("SQUAD_REVIEW");
    }
    if (task.source.kind === "project" && !(await this.store.detail(task.id))?.linked) throw Error("SQUAD_SOURCE");
    job.controller.signal.throwIfAborted();
    const outputs = drafts.map(outputFiles);
    const result = outputs.map((part, i) => outputs.length > 1 ? "## " + workers[i].name + "\n\n" + part.summary : part.summary).join("\n\n");
    this.store.ledger.deliver(job.id, outputs.flatMap(item => item.files), result);
  }
}
