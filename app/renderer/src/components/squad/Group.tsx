import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { SquadMessage } from "@shared/squad";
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
import { SquadLive } from "./SquadLive";
import { addressMember, audienceKey, groupChoices, roomMembers } from "./group-members";
import { Failure } from "./Parts";
import { MemberPicker } from "./TeamDialog";
import { openSquad, squadError, useSquadQuery, type useSquadTeam } from "./state";
import { SQUAD_TASKS_ENABLED } from "./availability";
import { groupIntent, withoutGroupAddress } from "@shared/squad-intent";

const searchHistory = (query: string, page: number) => window.electronAPI.squad.questions(query, page);

export function Group({ draft, setDraft, settings, onProviders }: {
  draft: GroupDraft;
  setDraft: Dispatch<SetStateAction<GroupDraft>>;
  settings: ReturnType<typeof useSquadTeam>;
  onProviders?: () => void;
}) {
  const locale = useUiLocale();
  const [page, setPage] = useState(0);
  const [live, setLive] = useState(false);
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
  const choices = useMemo(() => groupChoices(catalog.value ?? [], providers), [catalog.value, providers, locale]);
  const members = useMemo(() => roomMembers(settings.value, choices, providers), [settings.value, choices, providers]);
  const rows = query.value?.items;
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
  function jump(sequence: number) {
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
  }
  const quote = useCallback((message: SquadMessage) => {
    const author = message.speaker;
    const recipient = author && members.find(member => author.provider === member.provider && author.model === member.model);
    setDraft(previous => {
      const text = !previous.text.trim() && recipient ? "@" + recipient.name + " " : previous.text;
      return { ...previous, text, audience: audienceKey(members, text, turn),
        quote: { id: message.id, text: message.text, name: author?.name ?? uiText("squad.you") } };
    });
    input.current?.focus();
  }, [members, setDraft, turn]);
  function address(name: string) {
    const text = addressMember(draft.text, name === "all" ? uiText("squad.allTag") : name);
    if (text.length > 24000) return;
    setDraft({ ...draft, text, audience: audienceKey(members, text, turn) });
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
  const retry = useCallback(async (failure: NonNullable<SquadMessage["failure"]>) => {
    if (turn || retrying.current) return;
    const member = members.find(item => item.route === failure.route);
    if (!member || !settings.value?.version || failure.workspace && !folders.value?.some(item => item.key === failure.workspace)) {
      toast(uiText("squad.memberUnavailable"));
      configure();
      return;
    }
    const greeting = ["greet", "contact"].includes(groupIntent(failure.original));
    const canWork = !failure.phase || failure.phase === "execute";
    const mode = !canWork || failure.mode === "readonly" || draft.mode === "readonly" ? "readonly" :
      failure.mode === "auto-review" && draft.mode === "auto-review" ? "auto-review" : "standard";
    const question = greeting ? withoutGroupAddress(failure.original) : uiText(canWork ? "squad.retryText" : "squad.retryReview");
    retrying.current = true;
    try {
      await window.electronAPI.squad.commit({ kind: "chat", id: crypto.randomUUID(), version: settings.value.version,
        text: "@" + member.name + " " + question, quote: greeting ? undefined : failure.questionId ?? failure.runId,
        execution: failure.workspace ? { workspace: failure.workspace, mode } : undefined });
      bottom();
    } catch (error) { toast(squadError(error)); }
    finally { retrying.current = false; }
  }, [members, turn, settings.value, folders.value, configure, log, draft.mode]);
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
  const last = !page && !turn && !draft.text && !draft.quote && rows?.slice().reverse().find(item => item.turn);
  const continuation = last && last.turn && (last.turn.problem === "uncertain" || last.turn.problem === "stopped" ||
    groupIntent(last.text, last.turn.quotedGoalId) === "opinion") &&
    last.turn.names.length > 1 && last.turn.names.every(name => members.some(member => member.name === name)) &&
    last.turn.workspace === folders.value?.find(item => draft.workspace ? item.key === draft.workspace : !item.projectId)?.key
    ? last : undefined;
  function prepareExecution() {
    if (!continuation?.turn) return;
    const prior = continuation.turn;
    const text = prior.names.map(name => "@" + name).join(" ") + " " + uiText("squad.runPlanText");
    setDraft({ ...draft, text, audience: audienceKey(members, text), fullFor: undefined,
      mode: draft.mode === "full" ? "standard" : draft.mode,
      quote: { id: prior.quotedGoalId ?? continuation.id, name: uiText("squad.you"),
        text: prior.quotedGoalId && continuation.quote ? continuation.quote : continuation.text } });
    input.current?.focus();
  }
  const closeLive = (name?: string, sequence?: number) => {
    setLive(false);
    if (name) address(name);
    if (sequence !== undefined) jump(sequence);
    else requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  };
  return <><div className="chat-workspace absolute inset-0 flex flex-col" data-squad-chat="" aria-label={uiText("squad.group")}
    inert={live} style={{ visibility: live ? "hidden" : undefined }}>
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
          {ready && !members.length && <button type="button" className="settings-action group-start" onClick={configure}>
            <RoundedIcon name="add" size={15} />{uiText(choices.length ? "squad.chooseMember" : "squad.manageProviders")}
          </button>}
        </div> :
        <div ref={content} className="chat-message-content">
          {(page > 0 || query.value.more) && <div className="group-pages">
            {query.value.more && <button type="button" onClick={() => { follow.current = true; setPage(page + 1); }}>{uiText("squad.older")}</button>}
            {page > 0 && <button type="button" onClick={() => { follow.current = false; setPage(page - 1); }}>{uiText("squad.newer")}</button>}
          </div>}
          {rows?.map((message, index) => <GroupMessage key={message.id} message={message} index={index}
            highlighted={highlight === message.id} choices={choices} quote={quote} configure={replace}
            contact={contact} active={!!turn} retry={retry} />)}
          {!live && !page && turn && <Streaming key={turn.id} turn={turn} members={members} choices={choices} />}
        </div>}
    </div>
    <div className="relative shrink-0">
      {hasMessages && <div className="chat-bottom-blur-mask" aria-hidden="true" />}
      {continuation && <div className="group-notice relative z-10">
        <button type="button" onClick={prepareExecution}>{uiText("squad.runPlan")}</button>
      </div>}
      <GroupComposer members={members} choices={choices} workspaces={folders.value ?? []} refreshWorkspaces={folders.retry}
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
  </div>{live && <SquadLive key={recent?.id} turn={recent} items={latest.value?.items ?? []} members={members} choices={choices}
    workspace={folders.value?.find(item => item.key === recent?.workspace)} close={closeLive} />}</>;
}
