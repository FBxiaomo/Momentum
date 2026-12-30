import { useEffect, useId, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { SquadMessage } from "@shared/squad";
import type { GroupMember, GroupStrategy, GroupWorkspace, SquadSettings, SquadTurn } from "@shared/squad-team";
import { groupInspectionRequested, localGroupRequest, shareInspectionFiles, withoutGroupAddress } from "@shared/squad-intent";
import { uiText } from "../../lib/i18n";
import { modelDisplay } from "../../lib/provider-brands";
import { useVoiceTranscript } from "../../lib/use-voice-transcript";
import { useSettingsStore } from "../../stores/settings-store";
import { ComposerSendButton, PermissionModePicker, useComposerHeight, type PermissionMode } from "../ComposerControls";
import { VoiceInputButton } from "../VoiceInputButton";
import { confirmFullAccess } from "../permission-confirmation";
import { BlurMorphText } from "../ui/BlurMorphText";
import { ComposerPopover } from "../ui/ComposerPopover";
import { RoundedIcon } from "../ui/RoundedIcon";
import { GroupWorkspacePicker } from "./GroupWorkspacePicker";
import { StrategyBar } from "./GroupStrategyBar";
import { ProviderMark } from "../ui/ProviderLogo";
import { addressMember, audienceKey, mentionAt, mentionOptions, roomAudience, turnMembers, type GroupChoice } from "./group-members";
import { useSquadAction } from "./state";

export interface GroupDraft {
  text: string;
  strategy: GroupStrategy;
  mode: PermissionMode;
  workspace?: string;
  quote?: Pick<SquadMessage, "id" | "text"> & { name: string };
  audience?: string;
  fullFor?: string;
}

export interface GroupComposerProps {
  active: boolean;
  members: GroupMember[];
  choices: GroupChoice[];
  workspaces: GroupWorkspace[];
  refreshWorkspaces: () => void;
  settings?: SquadSettings;
  turn?: SquadTurn;
  draft: GroupDraft;
  setDraft: Dispatch<SetStateAction<GroupDraft>>;
  input: RefObject<HTMLTextAreaElement | null>;
  configure: () => void;
  ready: boolean;
  sent: () => void;
}

export function GroupComposer({ active, members, choices, workspaces, refreshWorkspaces, settings, turn,
  draft, setDraft, input, configure, ready, sent }: GroupComposerProps) {
  const providers = useSettingsStore(s => s.apiProviders);
  const action = useSquadAction();
  const request = useRef<{ id: string; key: string } | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const voiceField = useRef<HTMLDivElement>(null);
  const voiceGap = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [picker, setPicker] = useState<"menu" | ReturnType<typeof mentionAt>>();
  const [highlight, setHighlight] = useState(0);
  const workingIn = turn?.workspace ?? draft.workspace;
  const workspace = workspaces.find(item => workingIn ? item.key === workingIn : !item.projectId);
  const available = turnMembers(members, turn);
  const recipients = roomAudience(members, draft.text, turn);
  const current = recipients.find(member => member.route === available[0]?.route) ?? recipients[0];
  const details = (member: GroupMember) => choices.find(item => item.route === member.route)?.display ?? modelDisplay(providers, member);
  const local = localGroupRequest(draft.text, draft.quote?.id);
  const offline = !turn && !local ? recipients.filter(member => !choices.some(item => item.route === member.route)) : [];
  const unavailable = recipients.length > 0 && offline.length === recipients.length;
  const audience = JSON.stringify(recipients.map(member => member.route));
  const changed = !!(draft.text || draft.quote) && draft.audience !== undefined && draft.audience !== audience;
  const authority = JSON.stringify([workspace?.key, audience]);
  const discuss = (turn ? turn.strategy : draft.strategy) === "discuss";
  const inspect = !discuss && groupInspectionRequested(turn?.currentTopic?.text ?? (turn ? "" : draft.text));
  const split = inspect && recipients.length - offline.length > 1 && shareInspectionFiles(draft.text, recipients.length - offline.length);
  // 发送用户配置的权限上限。主进程会在落盘和派工前把只读检查限制在只读档。
  const mode = discuss ? "readonly" : draft.mode === "full" && (draft.fullFor !== authority || inspect) ? "standard" : draft.mode;
  // 执行人或工作目录改变后丢弃原授权，即使随后切回也需要显式确认。
  useEffect(() => {
    if (!ready || draft.mode !== "full" || draft.fullFor === authority) return;
    setDraft(previous => previous.mode === "full" && previous.fullFor === draft.fullFor
      ? { ...previous, mode: "standard", fullFor: undefined } : previous);
  }, [authority, draft.mode, draft.fullFor, ready, setDraft]);
  const disabled = !active || !ready || !settings || !workspace || !current || unavailable || changed ||
    !draft.text.trim() || !draft.quote && !withoutGroupAddress(draft.text);
  const mention = picker && picker !== "menu" ? picker : undefined;
  const selected = current && details(current);
  const label = !current ? uiText("squad.chooseMember") : recipients.length > 1
    ? uiText("squad.participants", { name: current.name, count: recipients.length }) : current.name;
  const hint = [current && recipients.length > 1 && uiText("squad.allHelp", { name: current.name }),
    ...recipients.map(member => member.name + " · " + details(member).label)].filter(Boolean).join("\n");
  const placeholder = uiText(turn?.question ? "squad.strategy.questionHint" :
    turn?.waiting ? "squad.pausedPlaceholder" : turn ? "squad.replyPlaceholder" : "squad.chatPlaceholder");
  const options = picker ? mentionOptions(available, choices, providers, uiText("squad.allTag"), mention, ready && !turn) : [];
  const index = Math.min(highlight, options.length - 1);
  const expanded = !!picker && (picker === "menu" || options.length > 0);
  useComposerHeight(input, draft.text);
  const prepareTranscript = useVoiceTranscript(input, draft.text, "squad", active);
  useEffect(() => {
    if (expanded) popup.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [expanded, index]);
  function edit(text: SetStateAction<string>, caret?: number) {
    setDraft(previous => {
      const next = (typeof text === "function" ? text(previous.text) : text).slice(0, 24000);
      return { ...previous, text: next, audience: changed && next ? previous.audience : audienceKey(members, next, turn) };
    });
    setHighlight(0);
    setPicker(caret === undefined || typeof text !== "string" ? undefined : mentionAt(text, caret));
  }
  async function select({ name, invite }: (typeof options)[number]) {
    const text = addressMember(draft.text, name, mention);
    if (text.length > 24000) return;
    const next = invite ? [...members, invite] : members;
    if (invite) {
      if (!settings || turn || action.busy) return;
      if (!await action.commit({ kind: "members", version: settings.version, members: next })) return;
      // 成员保存期间继续输入的内容优先，不用旧的 @ 片段覆盖它。
      if (input.current?.value !== draft.text) return;
    }
    setDraft(previous => ({ ...previous, text, audience: audienceKey(next, text, turn, mention ? undefined : name) }));
    setPicker(undefined);
    input.current?.focus();
    requestAnimationFrame(() => {
      const caret = mention ? mention.start + name.length + 2 : text.length;
      input.current?.setSelectionRange(caret, caret);
    });
  }
  async function changeMode(next: PermissionMode) {
    if (next === mode || (next === "full" && !(await confirmFullAccess()))) return;
    setDraft(previous => ({ ...previous, mode: next, fullFor: next === "full" ? authority : undefined }));
  }
  async function send(delivery: "steer" | "queue" = "steer") {
    if (disabled || action.busy || !workspace || !settings) return;
    const text = draft.text.trim();
    const key = JSON.stringify([text, draft.quote?.id, settings.version, audience, workspace.key, mode, draft.strategy, turn?.id, delivery]);
    if (request.current?.key !== key) request.current = { id: crypto.randomUUID(), key };
    const id = request.current.id;
    setPicker(undefined);
    if (await action.commit(turn ? { kind: "interject", runId: turn.id, delivery, id, text, quote: draft.quote?.id,
      audience: recipients.map(member => member.name) } :
      { kind: "chat", id, text, quote: draft.quote?.id, version: settings.version, strategy: draft.strategy,
      initial: settings.team ? undefined : members, execution: { workspace: workspace.key, mode } })) {
      request.current = undefined;
      // 回执到达前已输入的下一条内容保留。
      setDraft(previous => {
        const cleared = previous.text === draft.text && previous.quote === draft.quote ?
          { ...previous, text: "", audience: undefined, quote: undefined } : previous;
        return !turn && cleared.mode === "full" ? { ...cleared, mode: "standard", fullFor: undefined } : cleared;
      });
      sent();
      input.current?.focus({ preventScroll: true });
    }
  }
  const issue = !ready ? "" : !workspace ? uiText("squad.issue.workspace") :
    !current && draft.text && members.length ? (expanded && mention ? "" : uiText(turn ? "squad.outsideTurn" : "squad.issue.member")) : unavailable ? uiText("squad.issue.model") :
    changed ? uiText("squad.teamChanged") : "";
  return <div className="relative z-10">
    {!turn && ready && members.length > 0 && <StrategyBar members={members} recipients={recipients}
      strategy={draft.strategy} inspecting={inspect} fileCount={split ? split.flat().length : 0}
      disabled={action.busy} configure={configure}
      select={name => void select({ name })}
      choose={strategy => {
        setDraft(previous => ({ ...previous, strategy, mode: previous.mode === "full" ? "standard" : previous.mode, fullFor: undefined }));
        input.current?.focus({ preventScroll: true });
      }} />}
    {draft.quote && <aside className="mlin-reply-preview">
      <div className="min-w-0"><strong>{uiText("mlin.quote.to", { v0: draft.quote.name })}</strong>
        <span className="mlin-reply-excerpt">{draft.quote.text}</span></div>
      <button type="button" aria-label={uiText("squad.unquote")} onClick={() => {
        setDraft({ ...draft, quote: undefined });
        input.current?.focus();
      }}>×</button>
    </aside>}
    {ready && !issue && !action.error && offline.length > 0 && <div role="status" className="group-notice">
      {uiText("squad.strategy.unavailable", { names: offline.map(person => person.name).join(" · ") })}
      <button type="button" onClick={configure}>{uiText("squad.configure")}</button>
    </div>}
    {(issue || action.error) && <div role="alert" className="group-notice">
      {issue || action.error}
      {changed && recipients.length > 1 && uiText("squad.strategy.audienceConflict")}
      {changed && !unavailable && current && <button type="button" onClick={() => setDraft({ ...draft, audience })}>
        {uiText("squad.strategy.resolveAudience", { names: recipients.map(member => member.name).join(" · ") })}</button>}
      {unavailable && <button type="button" onClick={configure}>{uiText("squad.configure")}</button>}
    </div>}
    <div className="input-card">
      <div className="input-top">
        <div className="chat-input-field" ref={voiceField}>
          <textarea ref={input} aria-label={uiText("squad.group")} className="chat-input" rows={1} maxLength={24000}
            placeholder={placeholder} value={draft.text}
            aria-controls={expanded && mention ? listId : undefined}
            aria-activedescendant={expanded && mention ? listId + "-" + index : undefined}
            onChange={event => edit(event.target.value, event.target.selectionStart)}
            onClick={() => setPicker(undefined)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229 || (event.ctrlKey && event.altKey)) return;
              if (expanded && mention) {
                if (event.key === "Escape") { event.preventDefault(); setPicker(undefined); return; }
                if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                  event.preventDefault();
                  setHighlight((index + (event.key === "ArrowUp" ? -1 : 1) + options.length) % options.length);
                  return;
                }
                if ((event.key === "Tab" || event.key === "Enter") && !event.shiftKey) {
                  event.preventDefault();
                  void select(options[index]!);
                  return;
                }
                if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) setPicker(undefined);
              }
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send(turn && (event.ctrlKey || event.metaKey) ? "queue" : "steer");
              }
            }} />
          {!draft.text && <div className="chat-input-placeholder" aria-hidden="true">{placeholder}</div>}
        </div>
      </div>
      <div className="input-bar">
        <GroupWorkspacePicker selected={workspace}
          options={workspaces} refresh={refreshWorkspaces}
          onChange={item => setDraft({ ...draft, workspace: item.key, mode: draft.mode === "full" ? "standard" : draft.mode, fullFor: undefined })}
          disabled={!!turn || action.busy} />
        {discuss ? <span className="group-no-tools" title={uiText("squad.strategy.discussHelp")}>
          <RoundedIcon name="shield" size={15} /><span>{uiText("squad.strategy.noTools")}</span>
        </span> : inspect ? <button type="button" className="permission-mode-trigger group-no-tools" disabled
          title={uiText("squad.strategy.inspectOne")} aria-label={uiText("squad.phase.inspect")}>
          <RoundedIcon name="shield" size={15} /><span className="permission-mode-trigger-label">{uiText("squad.phase.inspect")}</span>
        </button> : <PermissionModePicker value={turn?.mode ?? mode} onChange={next => void changeMode(next)} disabled={!!turn || action.busy} />}
        <span className="inp-gap" ref={voiceGap} />
        <div className="composer-send-group">
          <button ref={trigger} type="button" className="model-thinking-trigger group-recipients"
            aria-label={uiText("squad.address", { name: label })} aria-haspopup="dialog"
            aria-expanded={picker === "menu"} title={hint || label}
            onKeyDown={event => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (!members.length) { configure(); return; }
                setPicker("menu");
                requestAnimationFrame(() => popup.current?.querySelector("button")?.focus());
              }
            }} onClick={() => {
              if (!members.length) configure();
              else { setHighlight(0); setPicker(picker === "menu" ? undefined : "menu"); }
            }}>
            {selected && recipients.length === 1 ? <ProviderMark icon={selected.icon} /> : <RoundedIcon name="squad" size={16} />}
            <BlurMorphText text={label} className="model-thinking-model" />
            {recipients.length > 1 && <span className="group-recipient-count" aria-hidden="true">
              {uiText("squad.shortCount", { count: recipients.length })}
            </span>}
          </button>
          {expanded && <ComposerPopover anchor={mention ? input : trigger} panel={popup} align={mention ? "start" : "end"}
            aria-label={uiText("squad.recipients")} className="group-recipient-menu"
            onKeyDown={event => {
              if (!options.length || event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              const next = (index + (event.key === "ArrowUp" ? -1 : 1) + options.length) % options.length;
              setHighlight(next);
              popup.current?.querySelectorAll("button")[next]?.focus();
            }}
            onDismiss={reason => { setPicker(undefined); if (reason === "escape" && !mention) trigger.current?.focus(); }}>
            <div id={listId} role="listbox" aria-label={uiText("squad.recipients")}>
              {options.map((item, i) => <button type="button" role="option" key={item.invite?.route ?? item.name} id={listId + "-" + i}
                aria-selected={i === index} className="md-menu-item group-model-row" data-invite={item.invite ? "" : undefined}
                disabled={!!item.invite && action.busy} title={item.display?.label}
                onMouseMove={() => setHighlight(i)} onFocus={() => setHighlight(i)}
                onMouseDown={event => event.preventDefault()} onClick={() => void select(item)}>
                {item.display ? <ProviderMark icon={item.display.icon} /> : <RoundedIcon name="squad" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{item.invite ? item.display?.model : "@" + item.name}</span>
                  <span className="group-model-detail">{item.invite ? item.display?.provider :
                    item.display?.label ?? uiText("squad.allHelp", { name: available[0]?.name })}</span>
                </span>
                {item.invite && <span className="group-invite"><RoundedIcon name="add" size={13} />{uiText("squad.inviteMention")}</span>}
              </button>)}
            </div>
            {!mention && <button type="button" className="md-menu-item group-manage"
              onClick={() => { setPicker(undefined); configure(); }}>
              <RoundedIcon name="squad" size={15} />{uiText("squad.configure")}
            </button>}
          </ComposerPopover>}
          <VoiceInputButton active={active} owner="squad" waveformTarget={draft.text ? voiceGap : voiceField} onText={text => edit(prepareTranscript(text))} />
          {turn && <ComposerSendButton key="primary" stop waiting={!!turn.waiting} disabled={action.busy} label={uiText("ui.AgentBar.stop")}
            onClick={() => void action.commit({ kind: "stop", id: turn.id })} />}
          {turn && draft.text.trim() && <button type="button" className="inp-icon-btn" disabled={action.busy || disabled}
            aria-label={uiText("squad.queue")} title={uiText("squad.queue")} onClick={() => void send("queue")}>
            <RoundedIcon name="clock" size={16} />
          </button>}
          {(!turn || !!draft.text.trim()) && <ComposerSendButton key={turn ? "steer" : "primary"} stop={false} disabled={action.busy || disabled}
            label={uiText(turn ? "squad.steer" : "ui.AskUserCard.send")} onClick={() => void send()} />}
        </div>
      </div>
    </div>
  </div>;
}
