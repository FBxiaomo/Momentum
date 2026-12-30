import type { Model, Api } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import type { GroupStrategy, GroupTask, SquadTurn } from "../../../shared/squad-team";
import { expectsWorkspaceChange, groupExecutionRequested, groupInspectionRequested, inspectionFiles, shareInspectionFiles } from "../../../shared/squad-intent";
import { groupFileChecks } from "../../../shared/squad-evidence";
import { groupTargets, type GroupExecution, type GroupInterjection, type GroupPhase, type SquadCall,
  type SquadMember, type SquadRole } from "../../../shared/squad-team";
import type { GroupBrief, GroupDirective } from "./group-dialogue";
import type { GroupTurn } from "./group-execution";
import type { GroupDirectory } from "./group-workspace";
import type { SquadLedger } from "./ledger";
import type { SquadInput } from "./models";
import { chatInput, peerUpdatesPayload, userUpdatesPayload } from "./protocol";
import { discussionFocus, independentReviewer, nextAssignments, taskEvidence, unreadTargets } from "./group-coordination";
import { recentOperations } from "./group-history";
import { deliveryRequest, groupIntent, localGroupRequest, type GroupIntent } from "../../../shared/squad-intent";
import { findGroupFiles, groupFilesFromPaths } from "./group-delivery";
import { uiResources } from "../../../shared/i18n";
import type { GroupFile } from "../../../shared/squad";

interface Note extends GroupInterjection {
  quoted?: string;
  targets: SquadMember[];
  received: Set<SquadRole>;
}
export interface GroupInbox {
  pending(): boolean;
  pauseWork(): boolean;
  news(): string | undefined;
  take(): string | undefined;
  goal(): string;
  acknowledge(): void;
}
export interface GroupRound {
  member: SquadMember;
  step: "chat";
  input: SquadInput;
  inputs: string[];
  topicId?: string;
  updateIds: string[];
  replyTo?: string;
  phaseSignal: AbortSignal;
  contacts?: string[];
  execution?: GroupTurn;
  brief?: GroupBrief;
  directive?: GroupDirective;
  inbox: GroupInbox;
}
interface Options {
  id: string;
  version: string;
  members: SquadMember[];
  models: (Model<Api> | undefined)[];
  roster: SquadMember[];
  offline?: SquadMember[];
  ledger: SquadLedger;
  signal: AbortSignal;
  directory?: GroupDirectory;
  execution?: GroupExecution;
  strategy?: GroupStrategy;
  changed(): void;
  call(round: GroupRound): Promise<SquadCall>;
}
interface Topic { text: string; quote?: string; members: SquadMember[]; queued?: Note }
interface Reply { member: SquadMember; call: SquadCall; audience: SquadMember[]; files?: string[] }
interface PriorTopic { id: string; text: string; updates: Note[]; replies: Reply[] }

// 轮次只在主进程中调度。用户插话和模型发言分开处理，模型无法伪造用户授权或新增收件人。
export class GroupConversation {
  private readonly notes: Note[] = [];
  private readonly queue: Note[] = [];
  private readonly replies: Reply[] = [];
  private readonly unverified: Reply[] = [];
  private delivering = false;
  private requestText?: string;
  private truncated = false;
  private questions = 0;
  private speaking = 0;
  private topic!: Topic;
  private previous?: PriorTopic;
  private topicStart = 0;
  private host?: SquadMember;
  private updates: Note[] = [];
  private stage = new AbortController();
  private control?: Note;
  private resume?: () => void;
  private direction?: GroupBrief["direction"];
  private readonly unavailable = new Set<SquadMember>();
  private lastWorker?: SquadMember;
  private lastProblem?: SquadCall["problem"];
  private incomplete?: SquadCall["problem"];
  private readonly written = new Set<string>();
  private readonly history = new Map<SquadMember, { quote?: string; value: ReturnType<SquadLedger["context"]> }>();
  readonly tasks: GroupTask[] = [];
  question?: SquadTurn["question"];
  private answer?: Note;
  private repair = false;
  private userQuestions = 0;
  private get talkingOnly() {
    return this.options.strategy === "discuss" || this.direction === "opinion";
  }
  private get inspecting() {
    return !!this.options.strategy && !!this.options.execution && !this.talkingOnly && groupInspectionRequested(this.topic.text);
  }
  private get requiresWork() {
    return !this.talkingOnly && (this.direction === "direct" || groupExecutionRequested(this.topic.text) ||
      this.direction === "resume" && this.tasks.length > this.topicStart);
  }

  constructor(private readonly options: Options) {
    for (const member of options.offline ?? []) this.unavailable.add(member);
  }
  get names() { return this.topic?.members.map(member => member.name); }
  get coordinator() { return this.host?.name; }
  get currentTopic() {
    return { id: this.topic.queued?.id ?? this.options.id, text: this.topic.text };
  }
  get queued() { return this.queue.length; }
  get waiting() { return !!this.resume || !!this.question; }

  // 阶段被用户抢占时，保留已经发生的操作，绝不把中断的文字草稿转给其他成员。
  interrupted(member: SquadMember, call: SquadCall) {
    if (!call.actions?.length) return;
    const item = { member, call, audience: this.topic.members };
    this.replies.push(item);
    this.unverified.push(item);
  }

  private async attachWritten(item: Reply) {
    const { directory, ledger, signal } = this.options;
    if (!directory) return;
    const paths = item.call.actions?.filter(action => action.state === "ok" && ["edit", "write"].includes(action.tool))
      .map(action => action.path ?? action.label) ?? [];
    if (!paths.length) return;
    const files = await groupFilesFromPaths(directory, paths);
    signal.throwIfAborted();
    if (!files.length) return;
    item.files = files.map(file => file.path);
    for (const path of item.files) this.written.add(path);
    ledger.attachFiles(item.call.id, files);
  }

  interject(command: GroupInterjection) {
    const { ledger, changed } = this.options;
    if (command.answerTo && (command.delivery !== "steer" || this.question?.id !== command.answerTo)) {
      throw Error("SQUAD_CONFLICT");
    }
    const targets = command.answerTo ? this.topic.members : groupTargets(this.topic.members, command.text);
    if (!targets.length) throw Error("SQUAD_MEMBER");
    // 排队的下一条消息可能已改变参与者。不可将旧界面中的定向内容扩散到新话题。
    if (command.audience && (command.audience.length !== targets.length ||
      command.audience.some((name, index) => name !== targets[index]?.name))) throw Error("SQUAD_CONFLICT");
    if (this.control && groupIntent(this.control.text) === "stop" && command.id !== this.control.id) throw Error("SQUAD_CONFLICT");
    if (this.notes.length >= 24 && !this.notes.some(note => note.id === command.id)) throw Error("SQUAD_BUSY");
    const saved = ledger.interject(command);
    if (!saved) return;
    const note: Note = { ...saved, targets, received: new Set<SquadRole>() };
    this.notes.push(note);
    if (command.delivery === "queue") this.queue.push(note);
    else {
      const intent = groupIntent(command.text, command.quote);
      if (this.question && !this.answer && !["stop", "pause", "quiet", "deliver"].includes(intent)) {
        if (targets.some(person => person.name === this.question!.from)) {
          // A real answer is delivered only to the selected audience, never to the whole roster by default.
          this.answer = note;
          this.question = undefined;
          this.resume?.();
          changed();
          return;
        }
      }
      // 宿主控制指令可抢占在途请求，不必等当前模型先生成一份完整回复。
      if (["stop", "pause", "quiet", "direct", "skipChecks", "deliver", "handoff", "contact", "opinion"].includes(intent)
        || this.waiting && intent === "resume") {
        if (intent === "quiet" && (this.delivering || this.control && groupIntent(this.control.text) === "deliver")) {
          ledger.applied(this.options.id, [note.id]);
        } else {
          this.control = note;
          this.stage.abort();
          this.resume?.();
        }
      } else if (intent !== "empty") this.updates.push(note);
      else ledger.applied(this.options.id, [note.id]);
    }
    changed();
  }

  private inbox(member: SquadMember, inputs: string[], updateIds: string[], phase?: GroupPhase): GroupInbox {
    const { ledger, changed, id } = this.options;
    const contextWindow = this.options.models[this.options.members.indexOf(member)]?.contextWindow ?? 32768;
    let cursor = 0;
    const startingRevision = this.updates.length;
    let sharedThrough = this.replies.length;
    const staged: Note[] = [];
    if (this.topic.queued) staged.push(this.topic.queued);
    const pending = () => this.updates.slice(cursor).filter(note => note.targets.includes(member));
    return {
      pending: () => pending().length > 0,
      // 定向插话只向收件人披露正文，但其他正在执行的成员也必须停下旧计划。
      pauseWork: () => (phase === "execute" || phase === "inspect") &&
        this.updates.slice(startingRevision).some(note => !note.targets.includes(member)),
      news: () => {
        // 并行首轮独立作答。即使第三位成员需要等并发名额，也不会被先完成的答案带偏。
        if (this.options.strategy && (phase === "discuss" || phase === "inspect")) return;
        const incoming = this.replies.slice(sharedThrough).filter(item => item.call.text && !item.call.truncated && !item.call.problem &&
          item.member !== member && item.audience.includes(member));
        sharedThrough = this.replies.length;
        if (!incoming.length) return;
        const { body, includedPeerIndexes } = peerUpdatesPayload(incoming.map(item => ({
          name: item.member.name, phase: item.call.phase, text: item.call.text!,
        })), contextWindow);
        inputs.push(...includedPeerIndexes.map(index => incoming[index]!.call.id));
        return body || undefined;
      },
      goal: () => [this.topic.text, ...this.updates.slice(0, cursor)
        .filter(note => note.targets.includes(member)).map(note => note.text)].join("\n"),
      take: () => {
        const fresh = pending();
        cursor = this.updates.length;
        if (!fresh.length) return;
        staged.push(...fresh);
        inputs.push(...fresh.map(note => note.id));
        updateIds.push(...fresh.map(note => note.id));
        return userUpdatesPayload(fresh.map(note => ({ text: note.text, quoted: note.quoted })), contextWindow);
      },
      acknowledge: () => {
        const ids: string[] = [];
        let started = false;
        for (const note of staged.splice(0)) {
          if (note.received.has(member.role)) continue;
          note.received.add(member.role);
          // 排队消息是下一项任务。首位成员实际收到即已开始，后续可能只需要其中一人执行。
          if (note.delivery === "queue") {
            if (note.received.size === 1) {
              ledger.markTopicStarted(id, note.id, note.targets.map(person => person.role));
              started = true;
            }
          } else if (note.received.size === note.targets.length) ids.push(note.id);
        }
        if (ids.length) ledger.sent(id, ids);
        if (started || ids.length) changed();
      },
    };
  }

  private async speak(member: SquadMember, phase?: GroupPhase, assignment?: string, canAsk = true,
    replyTo?: { call: SquadCall; question?: GroupBrief["question"] }) {
    const { id, signal, directory, execution, ledger, version, models, members, call, strategy } = this.options;
    const stage = this.stage;
    signal.throwIfAborted();
    stage.signal.throwIfAborted();
    if (++this.speaking > 32) throw Error("SQUAD_TURNS");
    const topic = this.topic;
    const canWork = !!execution && !this.talkingOnly && this.direction !== "skipChecks";
    const tools = directory && canWork && (!phase || ["execute", "inspect", "challenge", "review", "final"].includes(phase));
    if (phase === "execute") this.lastWorker = member;
    const reviewing = phase === "challenge" || phase === "review" || phase === "final";
    const readOnly = reviewing || this.inspecting || (phase === "execute" &&
      this.tasks.some(task => task.name === member.name && task.status === "running" && task.readonly));
    const shared = this.replies.filter(item => topic.members.includes(item.member) &&
      topic.members.every(person => item.audience.includes(person)));
    const current = shared.filter(item => item.call.topicId === topic.queued?.id &&
      (phase !== "inspect" || item.member === member || item.call.phase !== "inspect"));
    const pending = !reviewing || !canWork ? [] : this.inspecting ?
      unreadTargets(inspectionFiles(topic.text), current.map(item => item.call)) : strategy === "review" ?
        groupFileChecks(current.map(item => item.call), topic.members.length === 1).pending : [];
    const targets = phase === "inspect" ? topic.members.length === 1 ? inspectionFiles(topic.text) :
      this.tasks.slice(this.topicStart).find(task => task.status === "running" && task.name === member.name)?.targets : undefined;
    const focus = strategy && discussionFocus(topic.members);
    const brief: GroupBrief | undefined = phase && {
      phase, strategy, assignment, question: replyTo?.question, permission: !canWork ? undefined : readOnly ? "readonly" : execution.mode,
      dispatchRequired: canWork && phase === "plan" && this.requiresWork,
      repair: this.repair || undefined,
      targets: targets?.length ? targets : undefined,
      uncheckedFiles: pending.length ? pending.filter(path => path.length <= 256).slice(0, 12) : undefined,
      allowUser: canWork && canAsk && !this.question && (phase === "execute" || phase === "plan" && this.requiresWork)
        && this.userQuestions < 3,
      direction: this.direction,
      tasks: this.tasks.length > this.topicStart ? this.tasks.slice(this.topicStart).map((task, i) => ({
        number: i + 1, resolved: task.resolvedBy ? true : undefined,
        name: task.name, task: task.task, status: task.status, after: task.after, readonly: task.readonly,
        reason: task.reason, evidence: task.evidence,
      })) : undefined,
      unavailable: topic.members.filter(person => this.unavailable.has(person)).map(person => person.name),
      participants: topic.members.map((person, index) => {
        const model = models[members.indexOf(person)];
        return { name: person.name, coordinator: person === (this.host ?? topic.members[0]),
          focus: focus?.[index] ?? person.focus, model: model?.name || person.model,
          capabilities: [...model?.input ?? [], ...model?.reasoning ? ["reasoning"] : []] };
      }),
      progress: current.filter(item => item.call.actions?.length || item.call.truncated || item.call.problem).slice(-6).map(item => ({
        name: item.member.name, phase: item.call.phase, files: item.files,
        incomplete: item.call.truncated || !!item.call.problem || item.call.reason === "interrupted" || undefined,
        operations: recentOperations(item.call.actions ?? []).map(({ tool, state, path }) =>
          ({ tool, state, path: state === "ok" && path && path.length <= 256 ? path : undefined })),
      })),
      allowQuestion: canAsk && (!this.direction || this.talkingOnly) && this.questions < 4 && phase !== "answer" && phase !== "final"
        && topic.members.some(person => person !== member && !this.unavailable.has(person)),
      allowAssignment: canWork && !this.inspecting && (phase === "plan" || phase === "review"),
    };
    // 同一时间只允许一轮群聊。已结束的历史在本轮内稳定，插话和在途成果另行传递。
    // 每位成员只留最近一次引用对应的快照，防止每次汇总都重复解码六轮历史。
    let saved = this.history.get(member);
    if (!saved || saved.quote !== topic.quote) {
      saved = { quote: topic.quote, value: ledger.context(member, id, version, topic.quote) };
      this.history.set(member, saved);
    }
    const context = { ...saved.value, history: saved.value.history.slice() };
    // 同模型复核使用新的工具会话。文件任务先给可查路径和原始目标，避免把作者的自评当成证据。
    const freshReview = phase === "challenge" && topic.members.length === 1;
    const blind = freshReview && current.some(item => item.files?.length);
    if (freshReview) {
      // “继续”仍需要先前的用户目标，不能把同一模型先前的结论当成这次核对的前提。
      const keepGoal = !topic.quote && ["direct", "resume"].includes(groupIntent(topic.text));
      context.history = keepGoal ? context.history.slice(-1).map(item => ({ ...item, reply: undefined, answer: "" })) : [];
    }
    const peers = blind ? [] : current.filter(item => item.call.text && !item.call.truncated && !item.call.problem);
    // 保留同一授权范围内上一话题的目标与检查点，旧结论不参与本轮的独立提案排序。
    const prior = this.previous;
    if (prior && (!freshReview || ["direct", "resume"].includes(groupIntent(topic.text)))) {
      const result = !freshReview && prior.replies.filter(item => item.call.text &&
        !item.call.truncated && !item.call.problem).at(-1)?.call;
      const additions = prior.updates.filter(note => note.targets.includes(member) && note.received.has(member.role));
      const operations = recentOperations(prior.replies.flatMap(item => item.call.actions ?? []))
        .map(({ tool, state, path }) => ({ tool, state, label: path ?? "" }));
      context.history.push({ id: prior.id, text: [prior.text, ...additions.map(note => note.text)].join("\n"),
        reply: result ? result.id : undefined, answer: result ? result.text! : "",
        incomplete: prior.replies.some(item => item.call.problem || item.call.truncated) ? 1 : 0,
        problem: undefined, operations: operations.length ? operations : undefined });
    }
    const contacts = !phase && member.role === "lead"
      ? this.options.roster.filter(person => person !== member).map(person => person.name) : [];
    const turn: GroupTurn | undefined = tools ? {
      directory, mode: readOnly ? "readonly" : execution.mode, memberRoute: member.route,
      question: topic.text, owner: "squad-" + id + "-" + this.speaking,
    } : undefined;
    const { input, inputs, includedPeerIndexes } = chatInput(member, topic.text, { ...context,
      replies: peers.map(item => ({ name: item.member.name, phase: item.call.phase, text: item.call.text! })) },
      models[members.indexOf(member)] ?? { contextWindow: 32768, maxTokens: 8192 },
      turn && { mode: turn.mode, cwd: directory!.workspace.path }, brief, contacts);
    if (topic.quote) inputs.push(topic.quote);
    if (topic.queued) inputs.push(topic.queued.id);
    inputs.push(...includedPeerIndexes.map(index => peers[index]!.call.id));
    const updateIds: string[] = [];
    const round: GroupRound = { step: "chat", member, input, inputs, execution: turn, brief, contacts, phaseSignal: stage.signal,
      topicId: topic.queued?.id, updateIds, replyTo: replyTo?.call.id, inbox: this.inbox(member, inputs, updateIds, phase) };
    const reply = await call(round);
    const entry = { member, call: reply, audience: topic.members };
    this.replies.push(entry);
    await this.attachWritten(entry);
    stage.signal.throwIfAborted();
    if (reply.problem) {
      this.unavailable.add(member);
      this.lastProblem = reply.problem;
      if (!phase || ["open", "challenge", "review", "final"].includes(phase) ||
        phase === "execute" && (!strategy || !assignment) ||
        phase === "plan" && !strategy) this.incomplete ??= reply.problem;
      return { reply, directive: undefined };
    }
    if (!strategy || phase !== "execute" || !assignment) this.truncated ||= !!reply.truncated;
    return { reply, directive: round.directive };
  }

  private async exchange(member: SquadMember, phase: GroupPhase, assignment?: string) {
    const revision = this.updates.length;
    const result = await this.speak(member, phase, assignment);
    return this.resolveQuestion(member, phase, result, revision, assignment);
  }

  private async resolveQuestion(member: SquadMember, phase: GroupPhase,
    result: { reply: SquadCall; directive?: GroupDirective }, revision: number, assignment?: string,
    whileWaiting?: () => Promise<void>, afterAnswer?: () => void) {
    if (result.directive && "askUser" in result.directive) {
      if (++this.userQuestions > 3) throw Error("SQUAD_TURNS");
      const { askUser, options } = result.directive;
      this.question = { id: result.reply.id, from: member.name, text: askUser, options };
      this.options.changed();
      try {
        await whileWaiting?.();
        this.stage.signal.throwIfAborted();
        if (!this.answer) await this.waitForResume();
        if (this.answer) this.updates.push(this.answer);
      } finally {
        this.answer = undefined;
        this.question = undefined;
        this.options.changed();
      }
      this.stage.signal.throwIfAborted();
      if (revision + 1 !== this.updates.length) return result;
      afterAnswer?.();
      return this.speak(member, phase, assignment, false, { call: result.reply });
    }
    if (!result.directive || !("ask" in result.directive)) return result;
    if (++this.questions > 4) throw Error("SQUAD_TURNS");
    const { to, ask } = result.directive;
    const target = this.topic.members.find(person => person.name === to)!;
    if (this.unavailable.has(target)) return this.speak(member, phase, assignment, false);
    const answer = await this.speak(target, "answer", undefined, false,
      { call: result.reply, question: { from: member.name, text: ask } });
    // 等待答复期间用户改口时，不能用新的一次工具调用把旧分工重新激活。
    if (answer.reply.truncated || phase === "execute" && (revision !== this.updates.length || answer.reply.problem)) return answer;
    return this.speak(member, phase, assignment, false, { call: answer.reply });
  }

  private async proposals(people: SquadMember[]) {
    const participants = people.filter(person => !this.unavailable.has(person) &&
      !this.replies.some(item => item.member === person && item.call.topicId === this.topic.queued?.id &&
        item.call.phase === "answer" && !item.call.truncated));
    const revision = this.updates.length;
    const proposals = await Promise.all(participants.map(member => this.speak(member, "discuss")));
    for (const [index, proposal] of proposals.entries()) {
      await this.resolveQuestion(participants[index]!, "discuss", proposal, revision);
    }
  }

  private async challenge(tasks: GroupTask[]) {
    const critic = independentReviewer(this.topic.members, tasks, this.unavailable);
    if (!critic || this.topic.members.filter(person => !this.unavailable.has(person)).length < 2) {
      this.incomplete ??= "uncertain";
      this.local("noReviewer");
      return;
    }
    // 复核中的疑点交还给实际参与者，再由提问者核对答复。追问沿用整轮上限。
    await this.exchange(critic, "challenge");
  }

  private async discuss() {
    const { strategy } = this.options;
    const { members } = this.topic;
    const lead = members[0]!;
    if (members.every(member => this.unavailable.has(member))) {
      this.incomplete ??= this.lastProblem ?? "model";
      return this.local("unavailable");
    }
    if (members.length === 1) {
      const resume = this.direction === "resume" && this.replies.some(item =>
        item.call.topicId === this.topic.queued?.id && item.call.actions?.length);
      const action = strategy && this.requiresWork && this.options.execution && !this.inspecting;
      const result = action ? await this.exchange(lead, "execute") :
        await this.speak(lead, this.talkingOnly ? "answer" : this.inspecting ? "inspect" : resume ? "execute" : undefined, undefined, false);
      if (action && !result.reply.problem && !result.reply.truncated && expectsWorkspaceChange(this.topic.text)) {
        const evidence = taskEvidence(this.replies.filter(item => item.call.topicId === this.topic.queued?.id)
          .flatMap(item => item.call.actions ?? []));
        if (!evidence.write && !evidence.command) {
          this.incomplete = "uncertain";
          return this.local("noChanges");
        }
      }
      if (this.inspecting && !result.reply.problem && !result.reply.actions?.some(action => action.state === "ok")) {
        this.incomplete ??= "uncertain";
        this.local("unverified");
      }
      if (strategy === "review" && !result.reply.problem && !result.reply.truncated && !result.reply.contact) {
        await this.speak(lead, "challenge", undefined, false);
      }
      return;
    }
    this.host = lead;
    if (this.unavailable.has(lead)) this.transferHost();
    if (this.inspecting) return this.inspect(this.host);
    const direct = this.direction === "direct" || this.direction === "resume";
    const dispatchFirst = !!strategy && this.requiresWork && !!this.options.execution;
    if (!direct && !dispatchFirst) {
      // 老客户端没有策略字段，保留主持开场。新群聊把独立意见放在同一轮并发收集。
      const opening = !strategy ? await this.exchange(lead, "open") : undefined;
      await this.proposals(opening ? members.slice(1) : members);
      if (opening?.reply.truncated) return;
      if (this.unavailable.has(this.host) && !this.transferHost()) {
        this.incomplete ??= this.lastProblem ?? "uncertain";
        return this.local("coordinatorFailed");
      }
      if (strategy === "review") await this.challenge([]);
    }
    // 只在分派前允许由用户已选的成员接替主持。写入失败后禁止自动重放。
    if (this.unavailable.has(this.host) && !this.transferHost()) {
      this.incomplete ??= this.lastProblem ?? "uncertain";
      return this.local("coordinatorFailed");
    }
    let plan = await this.decision(this.host, "plan");
    if (plan.reply.problem && this.transferHost()) plan = await this.decision(this.host, "plan");
    if (plan.reply.problem) { this.incomplete ??= plan.reply.problem; return; }
    if (!plan.directive && !plan.reply.problem && !plan.reply.truncated && this.options.execution && this.requiresWork) {
      this.repair = true;
      try { plan = await this.decision(this.host, "plan"); }
      finally { this.repair = false; }
      if (plan.reply.problem) { this.incomplete ??= plan.reply.problem; return; }
      if (!plan.directive && !plan.reply.truncated) {
        this.incomplete ??= "uncertain";
        return this.local("notDispatched");
      }
    }
    // 口头承诺不等于完成，也不能据此替用户确认派工。
    if (!this.talkingOnly && !plan.directive && !plan.reply.problem && !plan.reply.truncated && this.options.execution &&
      /(?:我(?:们)?(?:这边)?(?:接下来|现在|马上|来|先|负责|将)|接下来由我).{0,32}(?:落第一步|落地|动手|改|写|实现|开工|执行|处理|调整|合并)|\b(?:I|we)(?:'ll| will) (?:now )?(?:implement|write|edit|change|update|start)\b/iu.test(plan.reply.text ?? "")) {
      this.incomplete ??= "uncertain";
      return this.local("notDispatched");
    }
    const start = this.tasks.length;
    for (let pass = 0; pass < 2; pass++) {
      if (!plan.directive || !("assign" in plan.directive)) break;
      const batchStart = this.tasks.length;
      await this.dispatch(plan.directive.assign);
      if (this.unavailable.has(this.host)) break;
      const batch = this.tasks.slice(batchStart);
      // 主持自己动手时也让另一人核对，不能让 @所有人 退化成主持自评。
      if (!batch.some(task => task.status === "cancelled") &&
        (strategy === "review" && (!pass || batch.some(task => task.name === this.host?.name && task.evidence?.write)) ||
          !pass && strategy === "auto" && batch.every(task => task.name === this.host?.name))) {
        await this.challenge(batch);
      }
      if (this.unavailable.has(this.host)) break;
      plan = await this.decision(this.host, pass ? "final" : "review");
    }
    const remaining = this.tasks.slice(start).filter(task => task.status === "blocked" && !task.resolvedBy);
    if (!this.incomplete && !this.truncated && remaining.length) {
      this.incomplete = remaining.find(task => task.problem)?.problem ?? "uncertain";
      if (this.incomplete === "uncertain") this.local("unverified");
    } else if (strategy && !this.incomplete && this.requiresWork && this.tasks.length > start &&
        this.tasks.slice(start).every(task => task.status === "done" && task.readonly) &&
        groupExecutionRequested(this.topic.text)) {
      this.incomplete = "uncertain";
      this.local("noChanges");
    }
  }

  private async inspect(lead: SquadMember) {
    const { members, text } = this.topic;
    const focus = discussionFocus(members);
    const locale = /[\p{Script=Han}]/u.test(text) ? "zh-CN" : "en";
    const start = this.tasks.length;
    const available = members.filter(person => !this.unavailable.has(person));
    const split = shareInspectionFiles(text, available.length);
    await this.dispatch(available.map((person, i) => {
      const targets = split?.[i];
      const scope = targets ? "files" : focus[members.indexOf(person)]!;
      const label = uiResources[locale].translation[`squad.inspect.${scope}`];
      return { to: person.name, readonly: true, targets, task: targets ? label + " · " + targets.join(", ") : label };
    }), "inspect");
    const batch = this.tasks.slice(start);
    if (this.unavailable.has(lead) && !this.transferHost()) {
      this.incomplete ??= this.lastProblem ?? "uncertain";
      return this.local("unavailable");
    }
    if (this.options.strategy === "review" && batch.some(task => task.status === "done")) await this.challenge(batch);
    if (this.host && !this.unavailable.has(this.host)) await this.decision(this.host, "review");
    if (!this.incomplete && batch.some(task => task.status === "blocked")) {
      this.incomplete = "uncertain";
      this.local("unverified");
    }
  }

  private transferHost() {
    const next = this.options.strategy && this.topic.members.find(person => !this.unavailable.has(person) &&
      this.options.models[this.options.members.indexOf(person)]);
    if (!next || next === this.host) return false;
    this.host = next;
    this.local("newCoordinator", undefined, undefined, next.name);
    return true;
  }

  private saveTasks() {
    const { ledger, id, signal, changed } = this.options;
    if (signal.aborted) return;
    ledger.saveTasks(id, this.tasks);
    changed();
  }

  private async dispatch(parts: (Extract<GroupDirective, { assign: unknown }>["assign"][number] & { targets?: string[] })[],
    phase: "execute" | "inspect" = "execute") {
    const stage = this.stage;
    const previous = this.tasks.slice(this.topicStart);
    const batch: GroupTask[] = parts.map(part => ({ id: randomUUID(), name: part.to, task: part.task,
      retryOf: part.retryOf ? previous[part.retryOf - 1]?.id : undefined,
      targets: part.targets,
      after: part.after ?? [], readonly: part.readonly || this.options.execution?.mode === "readonly", status: "queued" }));
    this.tasks.push(...batch);
    let revision = this.updates.length;
    const runWave = async (wave: GroupTask[]) => {
      for (const task of wave) task.status = "running";
      this.saveTasks();
      const work = wave.map(task => ({ task, person: this.topic.members.find(m => m.name === task.name)! }));
      const start = this.replies.length;
      const results = await Promise.all(work.map(({ person, task }) => this.speak(person, phase, task.task, phase === "execute")));
      for (const [index, { task, person }] of work.entries()) {
        const result = results[index]!;
        if (revision !== this.updates.length) {
          task.evidence = taskEvidence(result.reply.actions ?? []);
          task.status = "cancelled";
          task.reason = "redirected";
          continue;
        }
        const response = await this.resolveQuestion(person, phase, result, revision, task.task, async () => {
          // 等待用户答复时，允许无依赖的任务继续，但不增加写入名额。
          task.status = "blocked";
          task.reason = "choice";
          this.saveTasks();
          while (this.question && revision === this.updates.length) {
            const next = nextAssignments(batch)[0];
            if (!next) break;
            await runWave([next]);
          }
        }, () => {
          task.status = "running";
          task.reason = undefined;
          this.saveTasks();
        });
        if (result.directive && "askUser" in result.directive && this.updates.length === revision + 1) revision++;
        const actions = this.replies.slice(start).filter(item => item.member === person && item.call.phase === phase)
          .flatMap(item => item.call.actions ?? []).filter(action => action.state === "ok");
        const original = task.retryOf && previous.find(item => item.id === task.retryOf);
        const needsMutation = !task.readonly && (this.requiresWork || groupExecutionRequested(task.task) || original && !original.readonly);
        task.evidence = taskEvidence(actions);
        const evidence = needsMutation ? task.evidence.write + task.evidence.command > 0 : actions.length > 0;
        task.problem = response.reply.problem ?? (response.reply.truncated ? "truncated" : undefined);
        task.reason = revision !== this.updates.length ? "redirected" :
          response.reply.problem || response.reply.truncated ? "failure" :
            !evidence && (this.requiresWork || needsMutation || original || phase === "inspect") ? "noEvidence" : undefined;
        task.status = task.reason === "redirected" ? "cancelled" : task.reason ? "blocked" : "done";
        if (original && task.status === "done") original.resolvedBy = task.id;
      }
    };
    try {
      if (phase === "inspect") {
        // 自动检查均为只读且无依赖。一个成员先完成时立即让下一位接手空出的请求槽。
        const inspectNext = async () => {
          while (revision === this.updates.length) {
            stage.signal.throwIfAborted();
            const task = batch.find(item => item.status === "queued");
            if (!task) return;
            await runWave([task]);
            this.saveTasks();
          }
        };
        await Promise.all([inspectNext(), inspectNext()]);
        return;
      }
      while (batch.some(task => task.status === "queued")) {
        stage.signal.throwIfAborted();
        const wave = nextAssignments(batch);
        if (!wave.length) {
          for (const task of batch) if (task.status === "queued") {
            task.status = "blocked";
            task.reason = "dependency";
          }
          break;
        }
        await runWave(wave);
        if (revision !== this.updates.length) break;
      }
    } finally {
      for (const task of batch) if (task.status === "queued" || task.status === "running" || task.reason === "choice") {
        task.status = "cancelled";
        task.reason = revision !== this.updates.length ? "redirected" : undefined;
      }
      this.saveTasks();
    }
  }

  private async decision(lead: SquadMember, phase: "plan" | "review" | "final") {
    await this.addressPending(lead);
    let plan = await this.exchange(lead, phase);
    // 决策期间点名其他成员时，先让对方回应。旧分工不得越过新意见开始执行。
    while (!this.unavailable.has(lead) && await this.addressPending(lead)) plan = await this.exchange(lead, phase);
    return plan;
  }

  private async addressPending(exclude?: SquadMember) {
    let replied = false;
    for (const member of this.topic.members) {
      if (member === exclude || this.unavailable.has(member) ||
        !this.updates.some(note => note.targets.includes(member) && !note.received.has(member.role))) continue;
      await this.speak(member, this.topic.members.length > 1 ? "answer" : undefined, undefined, false);
      replied = true;
    }
    return replied;
  }

  private local(key: "empty" | "delivered" | "missing" | "quiet" | "skipChecks" | "noActive" | "noWorker" |
    "noGoal" | "unavailable" | "paused" | "coordinatorFailed" | "notDispatched" | "unverified" |
    "newCoordinator" | "noReviewer" | "noChanges" | "checkMissing" | "readMissing",
    files?: GroupFile[], request = this.requestText ?? this.topic.text, name = "") {
    const { id, ledger, signal, changed } = this.options;
    signal.throwIfAborted();
    this.stage.signal.throwIfAborted();
    const locale = /[\p{Script=Han}]/u.test(request) ? "zh-CN" : "en";
    ledger.localReply(id, uiResources[locale].translation[`squad.local.${key}`].replace("{{name}}", name), files);
    changed();
  }

  private async deliver(text: string, quote?: string) {
    const { directory, ledger } = this.options;
    if (!directory) return this.local("missing", undefined, text);
    // 本地查找只读文件名。历史线索不发往外部模型，不执行项目、脚本或验证命令。
    const history = ledger.recentGroup(directory.workspace.key);
    const pinned = quote ? ledger.files(quote).filter(file => file.workspace === directory.workspace.key) : [];
    const hints = pinned.map(file => file.path).concat([...this.written].reverse(), history.flatMap(row => [
      ...(row.files ?? []).map(file => file.path),
      ...(row.reply ? ledger.files(row.reply).map(file => file.path) : []),
      ...row.actions.filter(action => action.state === "ok" && ["write", "edit", "read"].includes(action.tool))
        .map(action => action.path ?? action.label), row.answer, row.text,
    ]));
    const request = deliveryRequest(text);
    // 短追问承接上一次未送达的明确文件请求，避免把诊断截图当成可运行入口。
    const previous = history[0];
    const repeat = /^(?:(?:再|直接)?(?:发我|发给我|发过来|给我)|send (?:me )?it(?: again)?)$/iu.test(request);
    const prior = previous && previous.incomplete && !previous.files?.length && groupIntent(previous.text) === "deliver";
    const files = await findGroupFiles(directory, repeat && prior && !pinned.length ? deliveryRequest(previous.text) : request, hints);
    this.local(files.length ? "delivered" : "missing", files, text);
  }

  private async waitForResume() {
    const { signal, changed } = this.options;
    this.stage.signal.throwIfAborted();
    signal.throwIfAborted();
    await new Promise<void>(resolve => {
      const wake = () => {
        signal.removeEventListener("abort", wake);
        this.resume = undefined;
        resolve();
      };
      this.resume = wake;
      signal.addEventListener("abort", wake, { once: true });
      changed();
    });
    signal.throwIfAborted();
  }

  private async route(intent: GroupIntent, control?: Note) {
    const { members, queued, text } = this.topic;
    const { ledger, id, changed } = this.options;
    this.direction = undefined;
    if (!control && intent === "opinion" && this.inspecting) intent = "normal";
    this.requestText = control?.text ?? text;
    const recipients = control?.targets ?? members;
    if (control && intent !== "contact" && intent !== "opinion") {
      ledger.applied(id, [control.id]);
      changed();
    }
    if (queued && !control && localGroupRequest(text, queued.quote)) {
      ledger.applied(id, [queued.id]);
    }
    if (intent === "deliver") {
      this.delivering = true;
      try { return await this.deliver(control?.text ?? text, control?.quote ?? this.topic.quote); }
      finally { this.delivering = false; }
    }
    if (intent === "empty") return this.local("empty");
    if (intent === "quiet") return this.local("quiet");
    if (intent === "stop") {
      this.queue.length = 0;
      if (control) throw Error("SQUAD_STOPPED");
      return this.local("noActive");
    }
    if (intent === "pause") {
      if (!control) return this.local("noActive");
      this.local("paused");
      return this.waitForResume();
    }
    if (intent === "skipChecks") return this.local(control ? "skipChecks" : "noActive");
    if (intent === "greet" || intent === "opinion" || intent === "contact") {
      this.direction = intent === "opinion" ? "opinion" : "greeting";
      if (control) this.updates.push(control);
      if (!control && intent === "opinion" && this.options.strategy) {
        return this.discuss();
      }
      await Promise.all(recipients.filter(person => !this.unavailable.has(person)).map(person => this.speak(person, "answer", undefined, false)));
      return;
    }
    if (intent === "handoff" && (!control || this.talkingOnly || ["greet", "contact", "empty", "opinion"].includes(groupIntent(text)))) {
      return this.local("noGoal");
    }
    if (!control && (intent === "direct" || intent === "resume" && (members.length > 1 || queued))) {
      // 独立的“执行”只能承接这些收件人都能看到的最近任务，不能把私聊内容转发给新成员。
      const latest = members.map(member => ledger.recentGroup(this.options.directory?.workspace.key, member)[0]);
      const previous = latest[0];
      const sameTopic = previous && latest.every(row => row?.id === previous.id) &&
        ["normal", "opinion"].includes(groupIntent(previous.text));
      const sameRound = this.previous && ["normal", "opinion"].includes(groupIntent(this.previous.text)) &&
        this.previous.replies.some(item => item.call.text || item.call.actions?.length);
      if (!this.topic.quote && !(queued ? sameRound : sameTopic)) {
        if (queued) ledger.applied(id, [queued.id]);
        return this.local("noGoal");
      }
      this.direction = intent;
    }
    if (intent === "handoff") {
      const worker = recipients.find(person => person !== members[0] && person !== this.lastWorker && !this.unavailable.has(person));
      if (!worker) return this.local("noWorker");
      this.direction = "handoff";
      await this.speak(worker, "execute", text, false);
      if (!this.unavailable.has(members[0]!)) await this.speak(members[0]!, "final", undefined, false);
      return;
    }
    if (control && (intent === "direct" || intent === "resume")) {
      this.direction = intent;
      const priorIntent = groupIntent(text, this.topic.quote);
      if (["greet", "contact", "empty"].includes(priorIntent)) return this.local("noGoal");
      if (priorIntent === "opinion" && !this.inspecting) this.direction = "opinion";
    }
    if (this.options.strategy === "discuss") this.direction = "opinion";
    await this.discuss();
    while (await this.addressPending()) {
      const host = this.host ?? members[0]!;
      if (members.length > 1 && !this.unavailable.has(host)) await this.speak(host, "final", undefined, false);
    }
    if ((this.options.strategy === "review" || this.inspecting) && !this.incomplete && !this.truncated && !this.talkingOnly) {
      const calls = this.replies.filter(item => item.call.topicId === queued?.id).map(item => item.call);
      if (this.inspecting && unreadTargets(inspectionFiles(text), calls).length) {
        this.incomplete = "uncertain";
        this.local("readMissing");
      } else if (groupFileChecks(calls, members.length === 1).pending.length) {
        this.incomplete = "uncertain";
        this.local("checkMissing");
      }
    }
  }

  async run(text: string, quote?: string) {
    const { id, members, ledger, signal } = this.options;
    this.topic = { text, quote, members };
    let overall: SquadCall["problem"];
    for (;;) {
      const control = this.control;
      this.control = undefined;
      this.stage = new AbortController();
      try {
        for (const item of this.unverified.splice(0)) await this.attachWritten(item);
        this.stage.signal.throwIfAborted();
        await this.route(control ? groupIntent(control.text, control.quote) : groupIntent(this.topic.text, this.topic.quote), control);
      } catch (error) {
        if (!this.stage.signal.aborted || !this.control) throw error;
      }
      signal.throwIfAborted();
      if (this.control) continue;
      const replies = this.replies.filter(item => item.call.topicId === this.topic.queued?.id);
      const noAnswer = this.lastProblem && !replies.some(item => item.call.text);
      const problem = this.incomplete ?? (this.truncated ? "truncated" : noAnswer ? this.lastProblem : undefined);
      // 话题独立结算，避免后续排队请求把上一项未核实的结果覆盖，或继承其失败。
      if (problem) {
        ledger.recordTopic(id, this.topic.queued?.id ?? id, problem);
        overall ??= problem;
      }
      const queued = this.queue.shift();
      if (!queued) break;
      const lead = queued.targets.indexOf(members[0]!);
      if (lead > 0) queued.targets.unshift(...queued.targets.splice(lead, 1));
      // 只承接紧邻的话题。不能越过私聊，回头从更早的群聊猜测“继续”指的是哪个目标。
      this.previous = queued.targets.every(person => this.topic.members.includes(person)) ? {
        id: this.topic.queued?.id ?? id, text: this.topic.text, updates: this.updates, replies,
      } : undefined;
      this.topic = { text: queued.text, quote: queued.quote, members: queued.targets, queued };
      this.topicStart = this.tasks.length;
      this.host = undefined;
      this.updates = [];
      this.questions = 0;
      this.lastWorker = undefined;
      this.incomplete = undefined;
      this.lastProblem = undefined;
      this.truncated = false;
      this.unavailable.clear();
      for (const member of this.options.offline ?? []) this.unavailable.add(member);
      this.options.changed();
    }
    ledger.finish(id, overall);
  }
}
