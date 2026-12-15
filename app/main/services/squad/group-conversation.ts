import type { Model, Api } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import type { GroupTask, SquadTurn } from "../../../shared/squad-team";
import { groupExecutionRequested } from "../../../shared/squad-intent";
import { groupTargets, type GroupExecution, type GroupInterjection, type GroupPhase, type SquadCall,
  type SquadMember, type SquadRole } from "../../../shared/squad-team";
import type { GroupBrief, GroupDirective } from "./group-dialogue";
import type { GroupTurn } from "./group-execution";
import type { GroupDirectory } from "./group-workspace";
import type { SquadLedger } from "./ledger";
import type { SquadInput } from "./models";
import { chatInput } from "./protocol";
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
  ledger: SquadLedger;
  signal: AbortSignal;
  directory?: GroupDirectory;
  execution?: GroupExecution;
  changed(): void;
  call(round: GroupRound): Promise<SquadCall>;
}
interface Topic { text: string; quote?: string; members: SquadMember[]; queued?: Note }
interface Reply { member: SquadMember; call: SquadCall; audience: SquadMember[]; files?: string[] }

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
  readonly tasks: GroupTask[] = [];
  question?: SquadTurn["question"];
  private answer?: Note;
  private repair = false;
  private userQuestions = 0;
  private get requiresWork() {
    return this.direction === "direct" || this.direction === "resume" || groupExecutionRequested(this.topic.text);
  }

  constructor(private readonly options: Options) {}
  get names() { return this.topic?.members.map(member => member.name); }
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
      .map(action => action.label) ?? [];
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
    let cursor = 0;
    const startingRevision = this.updates.length;
    let sharedThrough = this.replies.length;
    const staged: Note[] = [];
    if (this.topic.queued) staged.push(this.topic.queued);
    const pending = () => this.updates.slice(cursor).filter(note => note.targets.includes(member));
    return {
      pending: () => pending().length > 0,
      // 定向插话只向收件人披露正文，但其他正在执行的成员也必须停下旧计划。
      pauseWork: () => phase === "execute" && this.updates.slice(startingRevision).some(note => !note.targets.includes(member)),
      news: () => {
        const incoming = this.replies.slice(sharedThrough).filter(item => item.call.text && !item.call.truncated && !item.call.problem &&
          item.member !== member && item.audience.includes(member));
        sharedThrough = this.replies.length;
        if (!incoming.length) return;
        inputs.push(...incoming.map(item => item.call.id));
        return JSON.stringify({ peerUpdates: incoming.map(item => ({ name: item.member.name, text: item.call.text })) });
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
        return JSON.stringify({ userUpdates: fresh.map(note => ({ text: note.text, quoted: note.quoted })) });
      },
      acknowledge: () => {
        const ids: string[] = [];
        for (const note of staged.splice(0)) {
          if (note.received.has(member.role)) continue;
          note.received.add(member.role);
          if (note.received.size === note.targets.length) ids.push(note.id);
        }
        if (ids.length) { ledger.sent(id, ids); changed(); }
      },
    };
  }

  private async speak(member: SquadMember, phase?: GroupPhase, assignment?: string, canAsk = true,
    replyTo?: { call: SquadCall; question?: GroupBrief["question"] }) {
    const { id, signal, directory, execution, ledger, version, models, members, call } = this.options;
    signal.throwIfAborted();
    this.stage.signal.throwIfAborted();
    if (++this.speaking > 32) throw Error("SQUAD_TURNS");
    const topic = this.topic;
    const tools = directory && execution && this.direction !== "skipChecks" &&
      (!phase || ["execute", "review", "final"].includes(phase));
    if (phase === "execute") this.lastWorker = member;
    const reviewing = phase === "review" || phase === "final";
    const readOnly = reviewing || (phase === "execute" &&
      this.tasks.some(task => task.name === member.name && task.status === "running" && task.readonly));
    const shared = this.replies.filter(item => topic.members.includes(item.member) &&
      topic.members.every(person => item.audience.includes(person)));
    const brief: GroupBrief | undefined = phase && {
      phase, assignment, question: replyTo?.question, permission: readOnly ? "readonly" : execution?.mode,
      dispatchRequired: !!execution && phase === "plan" && this.requiresWork,
      repair: this.repair || undefined,
      allowUser: !!execution && canAsk && !this.question && (phase === "execute" || phase === "plan" && this.requiresWork)
        && this.userQuestions < 3,
      direction: this.direction,
      unavailable: topic.members.filter(person => this.unavailable.has(person)).map(person => person.name),
      participants: topic.members.map((person, index) => {
        const model = models[members.indexOf(person)];
        return { name: person.name, coordinator: index === 0, model: model?.name || person.model,
          capabilities: [...model?.input ?? [], ...model?.reasoning ? ["reasoning"] : []] };
      }),
      progress: shared.filter(item => item.call.actions?.length || item.call.truncated || item.call.problem).slice(-6).map(item => ({
        name: item.member.name, phase: item.call.phase, files: item.files,
        incomplete: item.call.truncated || !!item.call.problem || item.call.reason === "interrupted" || undefined,
        operations: (item.call.actions ?? []).slice(-12).map(({ tool, state, path }) =>
          ({ tool, state, path: state === "ok" && path && path.length <= 256 ? path : undefined })),
      })),
      allowQuestion: canAsk && !this.direction && this.questions < 4 && phase !== "answer" && phase !== "final"
        && topic.members.some(person => person !== member && !this.unavailable.has(person)),
      allowAssignment: !!execution && (phase === "plan" || phase === "review"),
    };
    const context = ledger.context(member, id, version, topic.quote);
    const peers = shared.filter(item => item.call.text && !item.call.truncated && !item.call.problem);
    const contacts = !phase && member.role === "lead"
      ? this.options.roster.filter(person => person !== member).map(person => person.name) : [];
    const turn: GroupTurn | undefined = tools ? {
      directory, mode: readOnly ? "readonly" : execution.mode,
      question: topic.text, owner: "squad-" + id + "-" + this.speaking,
    } : undefined;
    const { input, inputs, includedPeers } = chatInput(member, topic.text, { ...context,
      replies: peers.map(item => ({ name: item.member.name, text: item.call.text! })) },
      models[members.indexOf(member)] ?? { contextWindow: 32768, maxTokens: 8192 },
      turn && { mode: turn.mode, cwd: directory!.workspace.path }, brief, contacts);
    if (topic.quote) inputs.push(topic.quote);
    if (topic.queued) inputs.push(topic.queued.id);
    inputs.push(...peers.slice(peers.length - includedPeers).map(item => item.call.id));
    const updateIds: string[] = [];
    const round: GroupRound = { step: "chat", member, input, inputs, execution: turn, brief, contacts, phaseSignal: this.stage.signal,
      topicId: topic.queued?.id, updateIds, replyTo: replyTo?.call.id, inbox: this.inbox(member, inputs, updateIds, phase) };
    const reply = await call(round);
    const entry = { member, call: reply, audience: topic.members };
    this.replies.push(entry);
    await this.attachWritten(entry);
    this.stage.signal.throwIfAborted();
    if (reply.problem) {
      this.unavailable.add(member);
      this.lastProblem = reply.problem;
      if (!phase || ["open", "plan", "execute", "review", "final"].includes(phase)) this.incomplete ??= reply.problem;
      return { reply, directive: undefined };
    }
    this.truncated ||= !!reply.truncated;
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

  private async discuss() {
    const [lead, ...others] = this.topic.members;
    if (!others.length) {
      await this.speak(lead!);
      return;
    }
    if (!this.direction) {
      const opening = await this.exchange(lead!, "open");
      // 只邀请尚未回答过开场问题的人。已得到的回复可直接进入决策。
      const participants = others.filter(person => !this.unavailable.has(person) &&
        !this.replies.some(item => item.member === person && item.call.topicId === this.topic.queued?.id &&
          item.call.phase === "answer" && !item.call.truncated));
      const proposals = await Promise.all(participants.map(member => this.speak(member, "discuss")));
      for (const [index, proposal] of proposals.entries()) {
        await this.resolveQuestion(participants[index]!, "discuss", proposal, this.updates.length);
      }
      if (this.unavailable.has(lead!)) return this.local("coordinatorFailed");
      if (opening.reply.truncated) return;
    }
    let plan = await this.decision(lead!, "plan");
    if (!plan.directive && !plan.reply.problem && !plan.reply.truncated && this.options.execution && this.requiresWork) {
      this.repair = true;
      try { plan = await this.decision(lead!, "plan"); }
      finally { this.repair = false; }
      if (!plan.directive && !plan.reply.problem && !plan.reply.truncated) {
        this.incomplete ??= "uncertain";
        return this.local("notDispatched");
      }
    }
    // A promise is not consent. Keep ambiguous requests in discussion and let the
    // user choose whether to run the proposed plan, even outside the intent vocabulary.
    if (!plan.directive && !plan.reply.problem && !plan.reply.truncated && this.options.execution &&
      /(?:我(?:们)?(?:这边)?(?:接下来|现在|马上|来|先|负责|将)|接下来由我).{0,32}(?:落第一步|落地|动手|改|写|实现|开工|执行|处理|调整|合并)|\b(?:I|we)(?:'ll| will) (?:now )?(?:implement|write|edit|change|update|start)\b/iu.test(plan.reply.text ?? "")) {
      this.incomplete ??= "uncertain";
      return this.local("notDispatched");
    }
    const start = this.tasks.length;
    for (let pass = 0; pass < 2; pass++) {
      if (!plan.directive || !("assign" in plan.directive)) break;
      await this.dispatch(plan.directive.assign);
      if (this.unavailable.has(lead!)) break;
      plan = await this.decision(lead!, pass ? "final" : "review");
    }
    const remaining = new Set<string>();
    for (const task of this.tasks.slice(start)) {
      if (task.status === "done") remaining.delete(task.name);
      else if (task.status === "blocked") remaining.add(task.name);
    }
    if (!this.incomplete && !this.truncated && remaining.size) {
      this.incomplete = "uncertain";
      this.local("unverified");
    }
  }

  private saveTasks() {
    const { ledger, id, signal, changed } = this.options;
    if (signal.aborted) return;
    ledger.saveTasks(id, this.tasks);
    changed();
  }

  private async dispatch(parts: Extract<GroupDirective, { assign: unknown }>["assign"]) {
    const batch: GroupTask[] = parts.map(part => ({ id: randomUUID(), name: part.to, task: part.task,
      after: part.after ?? [], readonly: part.readonly || this.options.execution?.mode === "readonly", status: "queued" }));
    this.tasks.push(...batch);
    let revision = this.updates.length;
    const readyTasks = () => batch.filter(task => task.status === "queued" && task.after.every(
      name => batch.some(parent => parent.name === name && parent.status === "done")));
    const runWave = async (wave: GroupTask[]) => {
      for (const task of wave) task.status = "running";
      this.saveTasks();
      const work = wave.map(task => ({ task, person: this.topic.members.find(m => m.name === task.name)! }));
      const start = this.replies.length;
      const results = await Promise.all(work.map(({ person, task }) => this.speak(person, "execute", task.task)));
      for (const [index, { task, person }] of work.entries()) {
        const result = results[index]!;
        if (revision !== this.updates.length) { task.status = "cancelled"; continue; }
        const response = await this.resolveQuestion(person, "execute", result, revision, task.task, async () => {
          // Pause only the member asking for a decision. Keep unrelated, ready
          // assignments moving without granting any extra write slots.
          task.status = "blocked";
          this.saveTasks();
          while (this.question && revision === this.updates.length) {
            const next = readyTasks()[0];
            if (!next) break;
            await runWave([next]);
          }
        }, () => {
          task.status = "running";
          this.saveTasks();
        });
        if (result.directive && "askUser" in result.directive && this.updates.length === revision + 1) revision++;
        const actions = this.replies.slice(start).filter(item => item.member === person && item.call.phase === "execute")
          .flatMap(item => item.call.actions ?? []).filter(action => action.state === "ok");
        const needsMutation = !task.readonly && (this.requiresWork || groupExecutionRequested(task.task));
        const evidence = needsMutation ? actions.some(a => ["write", "edit", "bash", "powershell"].includes(a.tool)) : actions.length > 0;
        task.status = revision !== this.updates.length ? "cancelled" :
          response.reply.problem || response.reply.truncated || (!evidence && (this.requiresWork || needsMutation)) ? "blocked" : "done";
      }
    };
    try {
      while (batch.some(task => task.status === "queued")) {
        this.stage.signal.throwIfAborted();
        const ready = readyTasks();
        if (!ready.length) {
          for (const task of batch) if (task.status === "queued") task.status = "blocked";
          break;
        }
        // Always serialize workspace writers and shell commands. Independent read-only
        // inspections share the two request slots; dependencies wait for evidence.
        const wave = ready[0]!.readonly ? ready.filter(task => task.readonly).slice(0, 2) : [ready[0]!];
        await runWave(wave);
        if (revision !== this.updates.length) break;
      }
    } finally {
      for (const task of batch) if (task.status === "queued" || task.status === "running") task.status = "cancelled";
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
    "noGoal" | "unavailable" | "paused" | "coordinatorFailed" | "notDispatched" | "unverified", files?: GroupFile[], request = this.requestText ?? this.topic.text) {
    const { id, ledger, signal, changed } = this.options;
    signal.throwIfAborted();
    this.stage.signal.throwIfAborted();
    const locale = /[\p{Script=Han}]/u.test(request) ? "zh-CN" : "en";
    ledger.localReply(id, uiResources[locale].translation[`squad.local.${key}`], files);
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
        .map(action => action.label), row.answer, row.text,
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
      await Promise.all(recipients.map(person => this.speak(person, "answer", undefined, false)));
      return;
    }
    if (intent === "handoff" && (!control || ["greet", "contact", "empty", "opinion"].includes(groupIntent(text)))) {
      return this.local("noGoal");
    }
    if (intent === "direct" && !control) {
      // 独立的“执行”只能承接这些收件人都能看到的最近任务，不能把私聊内容转发给新成员。
      const latest = members.map(member => ledger.recentGroup(this.options.directory?.workspace.key, member)[0]);
      const previous = latest[0];
      const sameTopic = previous && latest.every(row => row?.id === previous.id) &&
        ["normal", "opinion"].includes(groupIntent(previous.text));
      const sameRound = this.replies.some(item => item.call.text && members.every(member => item.audience.includes(member)));
      if (!this.topic.quote && !sameTopic && !sameRound) {
        if (queued) ledger.applied(id, [queued.id]);
        return this.local("noGoal");
      }
      this.direction = "direct";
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
      if (["greet", "contact", "empty", "opinion"].includes(groupIntent(text))) return this.local("noGoal");
    }
    await this.discuss();
    while (await this.addressPending()) {
      if (members.length > 1 && !this.unavailable.has(members[0]!)) await this.speak(members[0]!, "final", undefined, false);
    }
  }

  async run(text: string, quote?: string) {
    const { id, members, ledger, signal } = this.options;
    this.topic = { text, quote, members };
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
      const queued = this.queue.shift();
      if (!queued) break;
      const lead = queued.targets.indexOf(members[0]!);
      if (lead > 0) queued.targets.unshift(...queued.targets.splice(lead, 1));
      this.topic = { text: queued.text, quote: queued.quote, members: queued.targets, queued };
      this.updates = [];
      this.questions = 0;
      this.lastWorker = undefined;
      this.unavailable.clear();
      this.options.changed();
    }
    const noAnswer = this.lastProblem && !this.replies.some(item => item.call.text);
    ledger.finish(id, this.incomplete ?? (this.truncated ? "truncated" : noAnswer ? this.lastProblem : undefined));
  }
}
