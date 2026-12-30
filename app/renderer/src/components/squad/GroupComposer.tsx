import { useEffect, useId, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { SquadMessage } from "@shared/squad";
import type { GroupMember, GroupWorkspace, SquadSettings, SquadTurn } from "@shared/squad-team";
import { localGroupRequest } from "@shared/squad-intent";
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
import { ProviderMark } from "../ui/ProviderLogo";
import { addressMember, audienceKey, mentionAt, mentionOptions, roomAudience, turnMembers, type GroupChoice } from "./group-members";
import { useSquadAction } from "./state";

export interface GroupDraft {
  text: string;
  mode: PermissionMode;
  workspace?: string;
  quote?: Pick<SquadMessage, "id" | "text"> & { name: string };
  audience?: string;
  fullFor?: string;
}

export interface GroupComposerProps {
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

export function GroupComposer({ members, choices, workspaces, refreshWorkspaces, settings, turn,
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
  const workspace = workspaces.find(item => draft.workspace ? item.key === draft.workspace : !item.projectId);
  const available = turnMembers(members, turn);
  const recipients = roomAudience(members, draft.text, turn);
  const current = recipients.find(member => member.route === available[0]?.route) ?? recipients[0];
  const details = (member: GroupMember) => choices.find(item => item.route === member.route)?.display ?? modelDisplay(providers, member);
  const local = localGroupRequest(draft.text, draft.quote?.id);
  const unavailable = !turn && !local && recipients.length > 0 && recipients.every(member => !choices.some(item => item.route === member.route));
  const audience = JSON.stringify(recipients.map(member => member.route));
  const changed = !!(draft.text || draft.quote) && draft.audience !== undefined && draft.audience !== audience;
  const authority = JSON.stringify([workspace?.key, audience]);
  const mode = draft.mode === "full" && draft.fullFor !== authority ? "standard" : draft.mode;
  // 执行人或工作目录改变后丢弃原授权，即使随后切回也需要显式确认。
  useEffect(() => {
    if (!ready || draft.mode !== "full" || draft.fullFor === authority) return;
    setDraft(previous => previous.mode === "full" && previous.fullFor === draft.fullFor
      ? { ...previous, mode: "standard", fullFor: undefined } : previous);
  }, [authority, draft.mode, draft.fullFor, ready, setDraft]);
  const disabled = !ready || !settings || !workspace || !current || unavailable || changed || !draft.text.trim();
  const mention = picker && picker !== "menu" ? picker : undefined;
  const selected = current && details(current);
  const label = !current ? uiText("squad.chooseMember") : recipients.length > 1
    ? uiText("squad.participants", { name: current.name, count: recipients.length }) : current.name;
  const hint = [current && recipients.length > 1 && uiText("squad.allHelp", { name: current.name }),
    ...recipients.map(member => member.name + " · " + details(member).label)].filter(Boolean).join("\n");
  const placeholder = uiText(turn?.waiting ? "squad.pausedPlaceholder" : turn ? "squad.replyPlaceholder" : "squad.chatPlaceholder");
  const options = picker ? mentionOptions(available, choices, providers, uiText("squad.allTag"), mention, ready && !turn) : [];
  const index = Math.min(highlight, options.length - 1);
  const expanded = !!picker && (picker === "menu" || options.length > 0);
  useComposerHeight(input, draft.text);
  const prepareTranscript = useVoiceTranscript(input, draft.text, "squad");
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
    setDraft(previous => ({ ...previous, text, audience: audienceKey(next, text, turn) }));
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
    const key = JSON.stringify([text, draft.quote?.id, settings.version, audience, workspace.key, mode, turn?.id, delivery]);
    if (request.current?.key !== key) request.current = { id: crypto.randomUUID(), key };
    const id = request.current.id;
    setPicker(undefined);
    if (await action.commit(turn ? { kind: "interject", runId: turn.id, delivery, id, text, quote: draft.quote?.id,
      audience: recipients.map(member => member.name) } :
      { kind: "chat", id, text, quote: draft.quote?.id, version: settings.version,
      initial: settings.team ? undefined : members, execution: { workspace: workspace.key, mode } })) {
      request.current = undefined;
      // 回执到达前已输入的下一条内容保留。
      setDraft(previous => previous.text === draft.text && previous.quote === draft.quote ?
        { ...previous, text: "", audience: undefined, quote: undefined } : previous);
      sent();
      input.current?.focus({ preventScroll: true });
    }
  }
  const issue = !ready ? "" : !workspace ? uiText("squad.issue.workspace") :
    !current && draft.text && members.length ? (expanded && mention ? "" : uiText(turn ? "squad.outsideTurn" : "squad.issue.member")) : unavailable ? uiText("squad.issue.model") :
    changed ? uiText("squad.teamChanged") : "";
  return <div className="relative z-10">
    {draft.quote && <aside className="mlin-reply-preview">
      <div className="min-w-0"><strong>{uiText("mlin.quote.to", { v0: draft.quote.name })}</strong>
        <span className="mlin-reply-excerpt">{draft.quote.text}</span></div>
      <button type="button" aria-label={uiText("squad.unquote")} onClick={() => {
        setDraft({ ...draft, quote: undefined });
        input.current?.focus();
      }}>×</button>
    </aside>}
    {(issue || action.error) && <div role="alert" className="group-notice">
      {issue || action.error}
      {changed && !unavailable && current && <button type="button" onClick={() => setDraft({ ...draft, audience })}>
        {uiText("squad.confirmAudience", { name: label })}</button>}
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
        <GroupWorkspacePicker selected={turn?.workspace ? workspaces.find(item => item.key === turn.workspace) : workspace}
          options={workspaces} refresh={refreshWorkspaces}
          onChange={item => setDraft({ ...draft, workspace: item.key, mode: mode === "full" ? "standard" : mode, fullFor: undefined })}
          disabled={!!turn || action.busy} />
        <PermissionModePicker value={turn?.mode ?? mode} onChange={next => void changeMode(next)} disabled={!!turn || action.busy} />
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
          <VoiceInputButton active owner="squad" waveformTarget={draft.text ? voiceGap : voiceField} onText={text => edit(prepareTranscript(text))} />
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
