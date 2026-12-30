import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { SquadMessage } from "@shared/squad";
import type { SquadTurn } from "@shared/squad-team";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import type { ChatMessage } from "../chat-utils";
import { MomentumBrandGlow } from "../MomentumBrandGlow";
import { useHistoryHighlight } from "../use-history-highlight";
import { QuestionHistory } from "../QuestionHistory";
import { RoundedIcon } from "../ui/RoundedIcon";
import { toast } from "../ui/Toast";
import { TypewriterGreeting } from "../ui/TypewriterGreeting";
import { GroupComposer, type GroupDraft } from "./GroupComposer";
import { GroupMessage, Streaming } from "./GroupMessage";
import { GroupProgress, RoundSummary } from "./GroupProgress";
import { useQuestionDraft } from "./LiveQuestion";
import { TeamWelcome } from "./GroupStrategyBar";
import { SquadLive } from "./SquadLive";
import { addressMember, audienceKey, groupChoices, roomMembers } from "./group-members";
import { Failure } from "./Parts";
import { MemberPicker } from "./TeamDialog";
import { openSquad, squadError, useSquadQuery, type useSquadTeam } from "./state";
import { SQUAD_TASKS_ENABLED } from "./availability";
import { groupIntent, withoutGroupAddress } from "@shared/squad-intent";

const searchHistory = (query: string, page: number) => window.electronAPI.squad.questions(query, page);

// 仅允许折叠有独立结论的过程。用户插话、附件、错误、截断和未完成的内容始终可见。
function summaries(rows: SquadMessage[] = []) {
  const result = new Map<string, { turn: SquadTurn; shownOn: string; foldable: Set<string> }>();
  for (const { turn } of rows) {
    if (!turn || turn.status === "running" || (turn.names.length < 2 && turn.strategy !== "review")) continue;
    const group = rows.filter(message => message.groupRunId === turn.id);
    const replies = group.filter(item => item.speaker);
    if (!replies.length && !turn.failures?.length) continue;
    const last = replies.at(-1);
    const canFold = !turn.problem && !group.some(item => item.interjection) && last?.speaker?.phase &&
      ["plan", "review", "final", "challenge"].includes(last.speaker.phase);
    const foldable = new Set(canFold ? replies.filter(item => item !== last && !item.files?.length &&
      !item.speaker?.truncated && !item.speaker?.interrupted && !item.speaker?.actions?.some(a => a.state !== "ok"))
      .map(item => item.id) : []);
    result.set(turn.id, { turn, shownOn: group.at(-1)?.id ?? turn.id, foldable });
  }
  return result;
}

export function Group({ draft, setDraft, settings, onProviders }: {
  draft: GroupDraft;
  setDraft: Dispatch<SetStateAction<GroupDraft>>;
  settings: ReturnType<typeof useSquadTeam>;
  onProviders?: () => void;
}) {
  const locale = useUiLocale();
  const [page, setPage] = useState(0);
  const [live, setLive] = useState<boolean | SquadTurn>(false);
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const [picker, setPicker] = useState<boolean | string>(false);
  const [highlight, highlightQuestion] = useHistoryHighlight<string>(page);
  const [target, setTarget] = useState<number>();
  const navigation = useRef(0);
  const [away, setAway] = useState(false);
  const [log, setLog] = useState<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const providers = useSettingsStore(s => s.apiProviders);
  const catalog = useSquadQuery("catalog", api => api.catalog(), event => event.kind === "catalog");
  const folders = useSquadQuery("workspaces", api => api.workspaces(), event => event.kind === "source");
  const latest = useSquadQuery("room", api => api.room(0), event => event.kind === "message");
  const earlier = useSquadQuery(page ? "room:" + page : undefined, api => api.room(page), event => event.kind === "message");
  const query = page ? earlier : latest;
  const turn = latest.value?.activeTurn ?? latest.value?.items.find(item => item.turn?.status === "running")?.turn;
  const questionDraft = useQuestionDraft(turn);
  const choices = useMemo(() => groupChoices(catalog.value ?? [], providers), [catalog.value, providers, locale]);
  const members = useMemo(() => roomMembers(settings.value, choices, providers), [settings.value, choices, providers]);
  const rows = query.value?.items;
  const rounds = useMemo(() => summaries(rows), [rows]);
  function toggleRound(id: string) {
    setFolded(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const questions = useMemo(() => rows?.map((message, index): ChatMessage => ({
    id: message.sequence ?? index, role: message.speaker || message.local ? "ai" : "user", text: message.text, timestamp: message.createdAt,
  })) ?? [], [rows]);
  const ready = !!(settings.value && latest.value && catalog.value && folders.value);
  const failure = [settings, catalog, folders, latest, earlier].find(item => item.error);
  const title = uiText("squad.configure");
  const hasMessages = !!rows?.length;
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    const body = content.current;
    if (!log || !body) return;
    const sync = () => {
      log.style.setProperty("--chat-scrollbar-width", (log.offsetWidth - log.clientWidth) + "px");
      if (follow.current) log.scrollTop = log.scrollHeight;
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(body);
    observer.observe(log);
    return () => observer.disconnect();
  }, [log, hasMessages, page, rows]);
  function bottom() {
    navigation.current++;
    setTarget(undefined);
    follow.current = true;
    setAway(false);
    setPage(0);
    if (log) log.scrollTop = log.scrollHeight;
  }
  useLayoutEffect(() => {
    if (target === undefined || !log || !rows) return;
    const index = questions.findIndex(item => item.id === target);
    const item = rows[index];
    if (!item) return;
    follow.current = false;
    highlightQuestion(item.id);
    setTarget(undefined);
    log.querySelector<HTMLElement>('[data-index="' + index + '"]')?.scrollIntoView?.({ block: "center" });
  }, [log, target, rows, questions, highlightQuestion]);
  const jump = useCallback((sequence: number) => {
    setFolded(new Set());
    const revision = ++navigation.current;
    if (questions.some(item => item.id === sequence)) {
      setTarget(sequence);
      return;
    }
    void window.electronAPI.squad.questionPage(sequence).then(next => {
      if (revision !== navigation.current) return;
      follow.current = false;
      setPage(next);
      setTarget(sequence);
    }, () => toast(uiText("squad.failed")));
  }, [questions]);
  const quote = useCallback((message: SquadMessage) => {
    const author = message.speaker;
    const recipient = author && members.find(member => author.provider === member.provider && author.model === member.model);
    setDraft(previous => {
      const text = !previous.text.trim() && recipient ? "@" + recipient.name + " " : previous.text;
      const audience = previous.text || previous.quote ? previous.audience : audienceKey(members, text, turn);
      return { ...previous, text, audience,
        quote: { id: message.id, text: message.text, name: author?.name ?? uiText("squad.you") } };
    });
    input.current?.focus();
  }, [members, setDraft, turn]);
  function address(name: string) {
    const text = addressMember(draft.text, name === "all" ? uiText("squad.allTag") : name);
    if (text.length > 24000) return;
    setDraft({ ...draft, text, audience: audienceKey(members, text, turn, name) });
    setPicker(false);
    input.current?.focus();
  }
  const configure = useCallback(() => {
    if (!choices.length && !members.length && onProviders) onProviders();
    else setPicker(true);
  }, [choices.length, members.length, onProviders]);
  const replace = useCallback((route: string) => {
    if (members.some(item => item.route === route)) setPicker(route);
    else configure();
  }, [members, configure]);
  const retrying = useRef(false);
  const hasDraft = !!draft.text.trim() || !!draft.quote;
  const selectedWorkspace = folders.value?.find(item => draft.workspace ? item.key === draft.workspace : !item.projectId);
  const retry = useCallback(async (failure: NonNullable<SquadMessage["failure"]>) => {
    if (turn || retrying.current) return;
    const member = members.find(item => item.route === failure.route);
    if (!member || !settings.value?.version) {
      toast(uiText("squad.memberUnavailable"));
      configure();
      return;
    }
    if (failure.workspace && failure.workspace !== selectedWorkspace?.key) {
      const previous = folders.value?.find(item => item.key === failure.workspace);
      toast(previous ? uiText("squad.strategy.wrongProject", { name: previous.name }) : uiText("squad.issue.workspace"));
      return;
    }
    const greeting = ["greet", "contact"].includes(groupIntent(failure.original));
    const canWork = !failure.phase || failure.phase === "execute";
    const mode = !canWork || failure.mode === "readonly" || draft.mode === "readonly" || draft.strategy === "discuss" ? "readonly" :
      failure.mode === "auto-review" && draft.mode === "auto-review" ? "auto-review" : "standard";
    const question = greeting ? withoutGroupAddress(failure.original) : uiText(canWork ? "squad.retryText" : "squad.retryReview");
    const text = "@" + member.name + " " + question;
    const source = failure.questionId ?? failure.runId;
    if (canWork && !greeting) {
      // 失败前文件可能已经改变。重试先进入草稿，让用户核对工作区、原始目标和权限。
      if (hasDraft) { toast(uiText("squad.strategy.keepDraft")); return; }
      setDraft(previous => ({ ...previous, mode, text, audience: audienceKey(members, text), fullFor: undefined,
        quote: { id: source, name: uiText("squad.you"), text: failure.original } }));
      input.current?.focus();
      return;
    }
    retrying.current = true;
    try {
      await window.electronAPI.squad.commit({ kind: "chat", id: crypto.randomUUID(), version: settings.value.version,
        text, strategy: draft.strategy === "discuss" ? "discuss" : "auto", quote: greeting ? undefined : source,
        execution: failure.workspace ? { workspace: failure.workspace, mode } : undefined });
      bottom();
    } catch (error) { toast(squadError(error)); }
    finally { retrying.current = false; }
  }, [members, turn, settings.value, folders.value, configure, log, draft.mode, draft.strategy, hasDraft, selectedWorkspace?.key, setDraft]);
  const contact = useCallback((name: string, ask: string) => {
    if (!members.some(member => member.name === name)) { configure(); return; }
    setDraft(previous => {
      const text = addressMember([ask, previous.text].filter(Boolean).join("\n"), name);
      if (text.length > 24000) return previous;
      return { ...previous, text, audience: audienceKey(members, text), mode: "readonly", fullFor: undefined };
    });
    input.current?.focus();
  }, [members, configure, setDraft]);
  const recent = turn ?? latest.value?.items.slice().reverse().find(item => item.turn)?.turn;
  const viewing = typeof live === "object" ? live : recent;
  const last = !page && !turn && !draft.text && !draft.quote && rows?.slice().reverse().find(item => item.turn);
  const continuation = last && last.turn && ["normal", "opinion", "direct", "resume"].includes(groupIntent(last.text, last.turn.quotedGoalId)) &&
    (last.turn.problem === "uncertain" || last.turn.problem === "stopped" ||
      last.turn.strategy === "discuss" || groupIntent(last.text, last.turn.quotedGoalId) === "opinion") &&
    !rows?.some(item => item.groupRunId === last.turn!.id && item.interjection) &&
    last.turn.names.length > 1 && last.turn.names.every(name => members.some(member => member.name === name)) &&
    last.turn.audience?.every(person => members.some(member => member.route === person.route && member.name === person.name)) !== false &&
    last.turn.workspace === selectedWorkspace?.key
    ? last : undefined;
  function prepareExecution() {
    if (!continuation?.turn) return;
    const prior = continuation.turn;
    const intent = groupIntent(continuation.text);
    const original = prior.quotedGoalId && (intent === "direct" || intent === "resume" ||
      intent !== "opinion" && groupIntent(continuation.text, prior.quotedGoalId) === "opinion");
    const text = prior.names.map(name => "@" + name).join(" ") + " " + uiText("squad.runPlanText");
    setDraft({ ...draft, text, strategy: "auto", audience: audienceKey(members, text), fullFor: undefined,
      mode: draft.mode === "full" ? "standard" : draft.mode,
      quote: { id: original ? prior.quotedGoalId! : continuation.id, name: uiText("squad.you"),
        text: original && continuation.quote ? continuation.quote : continuation.text } });
    input.current?.focus();
  }
  const closeLive = (name?: string, sequence?: number) => {
    setLive(false);
    if (name) address(name);
    if (sequence !== undefined) jump(sequence);
    else requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  };
  return <><div className="chat-workspace absolute inset-0 flex flex-col" data-squad-chat="" aria-label={uiText("squad.group")}
    inert={!!live} style={{ visibility: live ? "hidden" : undefined }}>
    {hasMessages && <div className="chat-top-blur-mask" aria-hidden="true" />}
    <div ref={setLog} tabIndex={0} className="chat-messages relative flex-1 overflow-y-auto overflow-x-hidden pb-8"
      style={{ fontSize: "var(--text-body)" }}
      onScroll={event => {
        const el = event.currentTarget;
        const far = el.scrollHeight - el.scrollTop - el.clientHeight > 64;
        follow.current = !far;
        setAway(far);
      }}>
      {failure?.error ? <div className="group-center"><Failure error={failure.error} retry={failure.retry} /></div> :
        !query.value ? <div className="group-center" role="status">{uiText("squad.loading")}</div> :
        !hasMessages && !page ? <div className="chat-empty-brand-stage">
          <MomentumBrandGlow size={88} />
          <TypewriterGreeting text={uiText("squad.welcome")} />
          {ready && <TeamWelcome members={members} choices={choices} configure={configure} address={address} />}
        </div> :
        <div ref={content} className="chat-message-content">
          {(page > 0 || query.value.more) && <div className="group-pages">
            {query.value.more && <button type="button" onClick={() => { follow.current = true; setPage(page + 1); }}>{uiText("squad.older")}</button>}
            {page > 0 && <button type="button" onClick={() => { follow.current = false; setPage(page - 1); }}>{uiText("squad.newer")}</button>}
          </div>}
          {rows?.map((message, index) => {
            // 正在等用户确认时，同一问题只在答复卡片里出现。结束后仍保留原始历史。
            if (!page && !live && turn?.question?.id === message.id && message.text === turn.question.text &&
              !message.speaker?.actions?.length && !message.files?.length) return null;
            const id = message.groupRunId;
            const summary = id && rounds.get(id);
            if (summary && folded.has(summary.turn.id) && summary.foldable.has(message.id)) return null;
            return <GroupMessage key={message.id} message={message} index={index}
              highlighted={highlight === message.id} choices={choices} quote={quote} configure={replace}
              contact={contact} active={!!turn} retry={retry} jump={jump}>
              {summary && summary.shownOn === message.id && <RoundSummary turn={summary.turn} canFold={!!summary.foldable.size}
                collapsed={folded.has(summary.turn.id)} toggle={() => toggleRound(summary.turn.id)} open={() => setLive(summary.turn)} />}
            </GroupMessage>;
          })}
          {!live && !page && turn && <Streaming key={turn.id} turn={turn} members={members} choices={choices} questionDraft={questionDraft} />}
        </div>}
    </div>
    <div className="relative shrink-0">
      {hasMessages && <div className="chat-bottom-blur-mask" aria-hidden="true" />}
      {turn && <GroupProgress turn={turn} open={() => setLive(true)} />}
      {continuation && <div className="group-notice relative z-10">
        <button type="button" onClick={prepareExecution}>{uiText("squad.runPlan")}</button>
      </div>}
      <GroupComposer active={!live} members={members} choices={choices} workspaces={folders.value ?? []} refreshWorkspaces={folders.retry}
        settings={settings.value} turn={turn} draft={draft} setDraft={setDraft} input={input}
        configure={configure} ready={ready} sent={bottom} />
      {(away || page > 0) && <button type="button" className="new-msg-bubble new-msg-bubble--icon" onClick={bottom}
        aria-label={uiText("ui.ChatPanel.latestMessage")}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3v9M4.5 8.5L8 12l3.5-3.5" /></svg>
      </button>}
    </div>
    <QuestionHistory sessionId="squad" messages={questions} scrollContainer={log} onJump={jump} searchHistory={searchHistory}
      action={<><button type="button" className="qh-trigger-btn no-drag flex items-center justify-center text-text-secondary sl-trigger"
        title={uiText("squad.live.title")} aria-label={uiText("squad.live.title")}
        data-state={turn?.question ? "question" : turn ? "active" : recent?.problem ? "error" : undefined}
        onClick={() => { setPicker(false); setLive(true); }}>
        <RoundedIcon name="activity" size={18} />
      </button>
      {SQUAD_TASKS_ENABLED && <button type="button" className="qh-trigger-btn no-drag flex items-center justify-center text-text-secondary"
        title={uiText("squad.tasks")} aria-label={uiText("squad.tasks")} onClick={() => openSquad({ mode: "tasks" })}>
        <RoundedIcon name="tasks" size={17} />
      </button>}
      <button ref={trigger} type="button" className="qh-trigger-btn no-drag flex items-center justify-center text-text-secondary"
        title={title} aria-label={title} aria-expanded={!!picker} aria-haspopup="dialog" disabled={!settings.value || !catalog.value}
        onClick={() => picker ? setPicker(false) : configure()}>
        <RoundedIcon name="squad" size={17} />
      </button></>} />
    {picker && settings.value && <MemberPicker anchor={trigger} members={members} choices={choices}
      initialReplace={typeof picker === "string" ? picker : undefined}
      version={settings.value.version} close={() => setPicker(false)} onProviders={onProviders} select={address} busy={!!turn} />}
  </div>{live && <SquadLive key={viewing?.id} turn={viewing} questionDraft={questionDraft}
    items={(typeof live === "object" ? rows : latest.value?.items) ?? []} members={members} choices={choices}
    workspace={folders.value?.find(item => item.key === viewing?.workspace)} close={closeLive} />}</>;
}
