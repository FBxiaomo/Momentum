import { memo, useState, type ReactNode } from "react";
import type { SquadMessage } from "@shared/squad";
import { groupIntent } from "@shared/squad-intent";
import type { GroupAction, GroupMember, GroupPhase, SquadProblem, SquadSpeaker, SquadTurn } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";
import { modelDisplay } from "../../lib/provider-brands";
import { useSettingsStore } from "../../stores/settings-store";
import { BubbleActions } from "../ChatBubbleActions";
import { UserMessageText } from "../UserMessageText";
import { RoundedIcon } from "../ui/RoundedIcon";
import { ProviderLogo } from "../ui/ProviderLogo";
import { SquadText, time } from "./Parts";
import { useSquadAction, useSquadQuery } from "./state";
import { GroupFiles } from "./GroupFiles";
import { LiveQuestion, type useQuestionDraft } from "./LiveQuestion";
import type { GroupChoice } from "./group-members";

function replyProblem(problem: SquadProblem) {
  if (problem === "stopped") return uiText("squad.stopped");
  if (problem === "truncated") return uiText("squad.outputLimit");
  if (problem === "protocol") return uiText("squad.invalidReply");
  if (problem === "turns") return uiText("squad.discussionLimit");
  // 旧版群聊可能因委派限制中断，保留记录但不再引导用户设置任务预算。
  if (["workspace", "tools", "model", "timeout", "context", "request", "uncertain", "member"].includes(problem)) {
    return uiText("squad.issue." + problem);
  }
  return uiText("squad.noReply");
}

function Identity({ speaker, choices, phase, children }: {
  children?: ReactNode;
  speaker: Pick<GroupMember | SquadSpeaker, "provider" | "model" | "name">;
  choices: GroupChoice[];
  phase?: GroupPhase;
}) {
  const providers = useSettingsStore(state => state.apiProviders);
  const display = choices.find(item => item.provider === speaker.provider && item.model === speaker.model)?.display
    ?? modelDisplay(providers, speaker);
  return <div className="msg-in msg-assistant-identity" title={display.label}>
    <ProviderLogo icon={display.icon} className="group-avatar" />
    <strong className="truncate">{speaker.name}</strong>
    {phase && <span className="group-phase">{uiText("squad.phase." + phase)}</span>}
    {children}
    <span className="group-byline truncate">{display.provider}{display.model !== speaker.name && " · " + display.model}</span>
  </div>;
}

function Actions({ actions, interrupted }: { actions?: GroupAction[]; interrupted?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  if (!actions?.length) return null;
  const failed = actions.some(item => item.state === "failed");
  const running = !interrupted && actions.find(item => item.state === "running");
  const name = (tool: string) => uiText("squad.tool." +
    (["read", "find", "grep", "ls", "write", "edit"].includes(tool) ? tool : "shell"));
  return <div className="group-execution">
    <button type="button" className="execution-process-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <span className="truncate">{running ? name(running.tool) + " · " + (running.label || uiText("squad.running")) :
        uiText(interrupted ? "squad.interruptedActions" : failed ? "squad.failedActions" : "squad.actions", { count: actions.length })}</span>
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
        strokeLinejoin="round" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
    </button>
    {expanded && <ol>
      {actions.map((item, index) => <li key={index} data-state={item.state}>
        <RoundedIcon name={item.state === "ok" ? "check" : item.state === "failed" ? "issue" : interrupted ? "stop" : "clock"} size={13} />
        <span>{name(item.tool)}</span>
        <span className="truncate" title={item.label}>{item.label}</span>
        <span className="sr-only">{uiText(interrupted && item.state === "running" ? "squad.tool.interrupted" : "squad.tool." + item.state)}</span>
      </li>)}
    </ol>}
  </div>;
}

function Assistant({ actions, interrupted, text, children }: {
  actions?: GroupAction[]; interrupted?: boolean; text: string; children?: ReactNode;
}) {
  return <div className="msg-in msg-ai-flow">
    <div className="msg-agent-row">
      <div className="msg-agent-content min-w-0 relative">
        <div className="assistant-flow">
          <Actions actions={actions} interrupted={interrupted} />
          {text && <div className="msg-conclusion"><SquadText text={text} /></div>}
        </div>
        {children}
      </div>
    </div>
  </div>;
}

type Failure = NonNullable<SquadMessage["failure"]>;
type Retry = (failure: Failure) => void;
type Contact = (to: string, ask: string) => void;

function MemberFailure({ failure, choices, retry, configure, active, children }: {
  failure: Failure; choices: GroupChoice[]; retry: Retry; configure: (route: string) => void; active: boolean; children?: ReactNode;
}) {
  const [dismissed, setDismissed] = useState(false);
  const reason = failure.reason || (failure.problem === "request" ? "request" : undefined);
  const prepare = (!failure.phase || failure.phase === "execute") && !["greet", "contact"].includes(groupIntent(failure.original));
  return <>
    <Identity speaker={failure} choices={choices} phase={failure.phase} />
    <div className="msg-in msg-ai-flow">
      <Actions actions={failure.actions} interrupted />
      {children}
      <div className="group-failure">
        <span role="status">{reason ? uiText("squad.reason." + reason) : replyProblem(failure.problem)}</span>
        {dismissed ? <span>{uiText("squad.skipNotice")}</span> : !active && <div>
          <button type="button" onClick={() => retry(failure)}>{uiText(prepare ? "squad.strategy.prepRetry" : "squad.retryMember")}</button>
          <button type="button" onClick={() => configure(failure.route)}>{uiText("squad.switchModel")}</button>
          <button type="button" onClick={() => setDismissed(true)}>{uiText("squad.skipMember")}</button>
        </div>}
      </div>
    </div>
  </>;
}

export const GroupMessage = memo(function GroupMessage({ message, index, choices, quote, highlighted, retry, configure, active, contact, children, jump }: {
  jump: (sequence: number) => void;
  children?: ReactNode;
  message: SquadMessage;
  index: number;
  choices: GroupChoice[];
  quote: (message: SquadMessage) => void;
  highlighted: boolean;
  retry: Retry;
  contact: Contact;
  configure: (route: string) => void;
  active: boolean;
}) {
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const { text, speaker, turn } = message;
  const visible = hover || focused;
  const reply = { label: uiText("squad.quote"), onClick: () => quote(message) };
  return <article className="chat-flow-row group-message" data-index={index} data-highlighted={highlighted || undefined}
    tabIndex={0} aria-label={speaker?.name ?? message.failure?.name ?? (message.local ? "Squad" : uiText("squad.you"))}
    onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    }}>
    {message.failure ? <MemberFailure failure={message.failure} choices={choices} retry={retry} configure={configure} active={active}>
      <GroupFiles files={message.files} messageId={message.id} />
    </MemberFailure> :
      message.local ? <div className="msg-in msg-ai-flow group-local" role="status">
        <span className="group-local-name"><RoundedIcon name="squad" size={16} />Squad</span>
        <span>{text}</span>
        <GroupFiles files={message.files} messageId={message.id} />
      </div> : speaker ? <>
      <Identity speaker={speaker} choices={choices} phase={speaker.phase}>
        {speaker.inReplyTo && <button type="button" className="group-reply-origin truncate"
          title={uiText("squad.live.jump")} onClick={() => jump(speaker.inReplyTo!.sequence)}>
          {uiText("squad.strategy.inReplyTo", { name: speaker.inReplyTo.name })}
        </button>}
      </Identity>
      <Assistant actions={speaker.actions} interrupted={speaker.interrupted} text={text}>
        <GroupFiles files={message.files} messageId={message.id} />
        {speaker.contact && <button type="button" className="group-contact" disabled={active}
          title={speaker.contact.ask} onClick={() => contact(speaker.contact!.to, speaker.contact!.ask)}>
          {uiText("squad.askMember", { name: speaker.contact.to })}
        </button>}
        {speaker.truncated && <p className="group-issue" role="status">
          {uiText(text ? "squad.partialReply" : "squad.outputLimit")}
        </p>}
        {text && <BubbleActions text={text} visible={visible} reply={reply} metadata={
          <time className="msg-output-meta text-[length:var(--text-2xs)] text-text-muted" dateTime={new Date(message.createdAt).toISOString()}>
            {time(message.createdAt)}
          </time>} />}
      </Assistant>
    </> : <>
      <div className="msg-in msg-in-user">
        <div className="flex justify-end">
          <div className="user-message-frame relative shrink-0 max-w-[60%] min-w-0">
            <div className="msg-bubble-user px-[15px] py-[9px] leading-[1.55] overflow-hidden min-w-0 [overflow-wrap:anywhere]">
              {message.quote && <div className="mlin-sent-quote">{message.quote}</div>}
              <UserMessageText text={text} />
            </div>
            <div className="flex items-center justify-end mt-0.5 min-h-6">
              {message.interjection && <span className="group-note-state" role="status">
                {uiText(message.interjection.delivery === "queue" && message.interjection.status === "sent" ?
                  "squad.strategy.noteQueue" : "squad.note." + (message.interjection.status === "pending" ? message.interjection.delivery : message.interjection.status))}
              </span>}
              <BubbleActions text={text} visible={visible} reply={reply} inline />
            </div>
          </div>
        </div>
      </div>
      {turn?.failures?.filter(item => !item.persisted).map(failure => <MemberFailure key={failure.callId}
        failure={{ ...failure, runId: turn.id, original: failure.original ?? text, workspace: turn.workspace, mode: turn.mode }}
        choices={choices} retry={retry} configure={configure} active={active} />)}
      {turn?.problem && !turn.hasTruncatedReply && (!turn.failures?.length || turn.problem === "stopped") && <div className="msg-in msg-ai-flow">
        <Actions actions={turn.interruptedActions} interrupted />
        <p className="group-issue" role={turn.problem === "stopped" || turn.problem === "truncated" ? "status" : "alert"}>
          {replyProblem(turn.problem)}
        </p>
      </div>}
    </>}
    {children}
  </article>;
});

export function Streaming({ turn, members, choices, questionDraft }: {
  questionDraft: ReturnType<typeof useQuestionDraft>;
  turn: SquadTurn;
  members: GroupMember[];
  choices: GroupChoice[];
}) {
  const action = useSquadAction();
  const preview = useSquadQuery("preview:" + turn.id, api => api.preview(turn.id), change =>
    (change.kind === "preview" && change.id === turn.id) || change.kind === "message");
  const items = preview.value;
  if (turn.question) return <div className="msg-in msg-ai-flow"><LiveQuestion turn={turn} draft={questionDraft} /></div>;
  if (turn.waiting) return <div className="group-failure" role="status">
    <span>{action.error || uiText("squad.pausedRun")}</span>
    <button type="button" disabled={action.busy} onClick={() => void action.commit({ kind: "interject", id: crypto.randomUUID(),
      runId: turn.id, delivery: "steer", audience: turn.names, text: uiText("squad.resumeRun") })}>{uiText("squad.resumeRun")}</button>
  </div>;
  if (!items?.length) return <div role="status" className="statusbar">
    {uiText("squad.replying", { names: turn.names.join(" · ") })}
  </div>;
  return items.map(item => {
    const member = members.find(candidate => candidate.name === item.name);
    return <div className="chat-flow-row" key={item.id} data-writing="">
      {member && <Identity speaker={member} choices={choices} phase={item.phase} />}
      <Assistant actions={item.actions} text={item.text}>
        {item.continuing ? <span role="status" className="group-thinking">{uiText("squad.continuing")}</span> :
          !item.text && !item.actions?.some(action => action.state === "running") &&
          <span role="status" className="group-thinking">{uiText("squad.replying", { names: item.name })}</span>}
      </Assistant>
    </div>;
  });
}
