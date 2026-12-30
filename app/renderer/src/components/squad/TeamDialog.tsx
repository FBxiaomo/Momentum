import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { groupFocuses, groupMembers, squadRoles, type GroupFocus, type GroupMember, type SquadRole } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";
import { modelDisplay } from "../../lib/provider-brands";
import { useSettingsStore } from "../../stores/settings-store";
import { ComposerPopover } from "../ui/ComposerPopover";
import { navigateMenu } from "../ui/menu";
import { RoundedIcon } from "../ui/RoundedIcon";
import { ProviderMark } from "../ui/ProviderLogo";
import { SelectionIndicator } from "../ui/SelectionIndicator";
import { type GroupChoice, newMember, replacementMember } from "./group-members";
import { useSquadAction } from "./state";
import "./team-dialog.css";

export function MemberAvatar({ role }: { role: SquadRole }) {
  return <span className="sq-avatar" data-role={role} aria-hidden="true">
    <RoundedIcon name={({ lead: "wand", maker: "code", specialist: "notes", partner: "check" } as const)[role]} size={16} />
  </span>;
}

interface MemberProps {
  initialReplace?: string;
  anchor: RefObject<HTMLButtonElement | null>;
  members: GroupMember[];
  choices: GroupChoice[];
  version: string | null;
  close: () => void;
  onProviders?: () => void;
  select: (name: string) => void;
  busy: boolean;
}

type Edit = { kind: "replace" | "edit"; route: string; version: string | null };

function MemberEditor({ member, members, save, cancel, disabled }: {
  member: GroupMember;
  members: GroupMember[];
  save: (next: GroupMember[]) => void;
  cancel: () => void;
  disabled: boolean;
}) {
  const id = useId();
  const [name, setName] = useState(member.name);
  const [focus, setFocus] = useState<GroupFocus | undefined>(member.focus);
  const [removing, setRemoving] = useState(false);
  const next = members.map(item => item === member ? { ...item, name: name.trim(), focus } : item);
  const valid = groupMembers.safeParse(next).success;
  const changed = name.trim() !== member.name || focus !== member.focus;
  const lead = members[0] === member;
  if (removing) return <div className="team-removal" onKeyDown={event => {
    if (event.key === "Escape") { event.preventDefault(); setRemoving(false); }
  }}>
    <p>{uiText(lead ? "squad.team.nextLead" : "squad.team.remove", { name: member.name, next: members[1]?.name })}</p>
    <div className="team-editor-actions">
      <button type="button" className="team-button" autoFocus onClick={() => setRemoving(false)}>{uiText("common.cancel")}</button>
      <button type="button" className="team-button team-danger" disabled={disabled}
        onClick={() => save(members.filter(item => item !== member))}>{uiText("common.remove")}</button>
    </div>
  </div>;
  return <form className="group-rename" onSubmit={event => {
    event.preventDefault();
    if (!disabled && changed && valid) save(next);
  }}>
    <label className="team-name">
      {uiText("squad.nickname")}
      <input autoFocus className="provider-search" maxLength={20} value={name} disabled={disabled}
        aria-invalid={!valid} aria-describedby={valid ? undefined : id + "-error"}
        onFocus={event => event.target.select()} onChange={event => setName(event.target.value)} />
    </label>
    {!valid && <p role="alert" id={id + "-error"} className="group-picker-note">{uiText("squad.nameRules")}</p>}
    <fieldset disabled={disabled} aria-describedby={id + "-help"}>
      <legend>{uiText("squad.team.focus")}</legend>
      <div className="team-focus">
        <SelectionIndicator value={focus ?? "auto"} selector="label:has(input:checked)" />
        {[undefined, ...groupFocuses].map(value => <label key={value ?? "auto"}>
          <input type="radio" name={id} value={value ?? "auto"} checked={value === focus} onChange={() => setFocus(value)} />
          <span>{uiText("squad.focus." + (value ?? "auto"))}</span>
        </label>)}
      </div>
      <p className="team-hint" id={id + "-help"}>{uiText("squad.team.focusHint")}</p>
    </fieldset>
    <div className="team-editor-actions">
      {members.length > 1 && <button type="button" className="team-button team-danger" disabled={disabled}
        aria-label={uiText("squad.removeMember", { name: member.name })} onClick={() => setRemoving(true)}>
        <RoundedIcon name="trash" size={14} />{uiText("common.remove")}
      </button>}
      <button type="button" className="team-button" onClick={cancel}>{uiText("common.cancel")}</button>
      <button type="submit" className="team-button team-primary" disabled={disabled || !valid || !changed}>
        {uiText("squad.team.save")}
      </button>
    </div>
  </form>;
}

const pageSize = 24;
function ModelList({ available, replacing, choose, disabled }: {
  available: GroupChoice[];
  replacing: boolean;
  choose: (item: GroupChoice) => void;
  disabled: boolean;
}) {
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const matches = useMemo(() => {
    const terms = filter.toLowerCase().trim().split(/\s+/u);
    if (!terms[0]) return available;
    return available.filter(item => {
      const label = (item.display.label + " " + item.model).toLowerCase();
      return terms.every(term => label.includes(term));
    });
  }, [available, filter]);
  // 翻页后把键盘焦点交给首个新增选项，避免跳过整页。
  useEffect(() => {
    if (limit > pageSize) list.current?.querySelectorAll<HTMLButtonElement>(".group-model-row")[limit - pageSize]?.focus();
  }, [limit]);
  function search(value: string) {
    setFilter(value);
    setLimit(pageSize);
    if (list.current) list.current.scrollTop = 0;
  }
  const label = uiText(replacing ? "squad.searchReplace" : "squad.searchAdd");
  return <>
    <input ref={input} className="provider-search" type="search" value={filter} placeholder={label} aria-label={label}
      onChange={event => search(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape" && filter) { event.preventDefault(); search(""); return; }
        if (disabled || !matches.length) return;
        if (event.key === "Enter" && matches.length === 1 && filter.trim()) {
          event.preventDefault();
          choose(matches[0]!);
        } else if (event.key === "ArrowDown" || event.key === "Enter") {
          event.preventDefault();
          list.current?.querySelector("button")?.focus();
        }
      }} />
    <div className="group-choices" ref={list} onKeyDown={event => {
      if (event.key === "ArrowUp" && event.target === list.current?.querySelector("button")) {
        event.preventDefault();
        input.current?.focus();
      }
    }}>
      {matches.slice(0, limit).map(item => <button className="md-menu-item group-model-row" key={item.route} type="button"
        disabled={disabled} title={item.display.label} onClick={() => choose(item)}
        aria-label={uiText(replacing ? "squad.team.useModel" : "squad.team.addModel", { model: item.display.label })}>
        <ProviderMark icon={item.display.icon} />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{item.display.model}</span>
          <span className="group-model-detail">{item.display.provider}</span>
        </span>
        <RoundedIcon name={replacing ? "retry" : "add"} size={15} />
      </button>)}
      {!matches.length && <p className="group-picker-note" role="status">{uiText("ui.ChatInput.noMatches")}</p>}
      {matches.length > limit && <button type="button" className="md-menu-item team-more"
        onClick={() => setLimit(limit + pageSize)}>{uiText("squad.team.more", { remaining: matches.length - limit })}</button>}
    </div>
  </>;
}

export function MemberPicker({ anchor, members, choices, version, close, onProviders, select, busy, initialReplace }: MemberProps) {
  const panel = useRef<HTMLDivElement>(null);
  const providers = useSettingsStore(state => state.apiProviders);
  const [edit, setEdit] = useState<Edit | undefined>(() => initialReplace ? { kind: "replace", route: initialReplace, version } : undefined);
  const action = useSquadAction();
  const target = edit && members.find(member => member.route === edit.route);
  const stale = !!edit && (!target || edit.version !== version);
  const disabled = action.busy || busy || stale;
  const replacing = edit?.kind === "replace";
  const editing = edit?.kind === "edit";
  const available = useMemo(() => choices.filter(item => !members.some(member => member.route === item.route)), [members, choices]);
  const full = members.length >= squadRoles.length && !replacing;
  const hint = !members.length ? "squad.team.first" : members.length === 1 ? "squad.team.solo" : "squad.team.together";
  function cancel() { setEdit(undefined); }
  async function save(next: GroupMember[]) {
    if (disabled || !groupMembers.safeParse(next).success) return;
    if (await action.commit({ kind: "members", version, members: next })) cancel();
  }
  function choose(item: GroupChoice) {
    // 编辑期间成员可能在其他窗口变动。目标消失时不得把替换误当成新增。
    if (disabled || editing) return;
    if (!replacing) { void save([...members, newMember(item, members)]); return; }
    if (target) void save(members.map(member => member === target ? replacementMember(target, item, members, choices) : member));
  }
  useEffect(() => {
    if (editing && !stale) return;
    const element = panel.current?.querySelector<HTMLInputElement>("input[type=search]") ??
      panel.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    element?.focus();
  }, [edit, editing, stale, version]);
  return <ComposerPopover anchor={anchor} panel={panel} align="end" className="group-picker team-picker"
    aria-label={uiText("squad.configure")} onDismiss={reason => {
      close();
      if (reason === "escape") anchor.current?.focus();
    }} onKeyDown={event => {
      if (event.defaultPrevented) return;
      if (event.nativeEvent.isComposing || event.keyCode === 229) { event.stopPropagation(); return; }
      if (event.key === "Escape" && edit) { event.preventDefault(); cancel(); return; }
      if (!(event.target instanceof HTMLInputElement)) navigateMenu(event);
    }}>
    <div className="group-picker-heading">
      <strong>{uiText("squad.configure")}</strong>
      <span className="provider-count">{members.length} / {squadRoles.length}</span>
      {!edit && members.length > 1 && <button type="button" className="group-picker-all" disabled={disabled} onClick={() => select("all")}>
        {uiText("squad.everyone")}
      </button>}
    </div>
    {busy ? <p className="team-hint" role="status">{uiText("squad.waitForReply")}</p> :
      !edit && choices.length > 0 && <p className="team-hint">{uiText(hint)}</p>}
    {members.map((member, i) => {
      const choice = choices.find(item => item.route === member.route);
      const display = choice?.display ?? modelDisplay(providers, member);
      const primary = i === 0, editingHere = editing && target === member;
      const detail = choice || display.provider === uiText("pi.unavailable") ? display.label :
        uiText("pi.unavailable") + " · " + display.label;
      const focus = uiText("squad.focus." + (member.focus ?? "auto"));
      const makeLead = uiText("squad.team.makeLead", { name: member.name });
      return <div key={member.route} className="group-picker-member" data-editing={editingHere || undefined}
        data-replacing={replacing && target === member || undefined}>
        <button className="md-menu-item group-model-row" type="button" title={member.name + "\n" + detail}
          disabled={disabled || !!edit || !choice}
          aria-label={uiText("squad.address", { name: member.name })} onClick={() => select(member.name)}>
          <ProviderMark icon={display.icon} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5"><strong className="truncate">{member.name}</strong>
              {primary && <span className="provider-current">{uiText("squad.team.lead")}</span>}</span>
            <span className={choice ? "group-model-detail" : "group-model-detail text-danger"}>{detail}</span>
          </span>
        </button>
        {editingHere && <MemberEditor member={member} members={members} disabled={disabled} save={save} cancel={cancel} />}
        {!edit && <div className="team-actions">
          {!primary && choice && <button type="button" className="inp-icon-btn" disabled={disabled}
            title={makeLead} aria-label={makeLead} onClick={() => void save([member, ...members.filter(item => item !== member)])}>
            <RoundedIcon name="pin" size={14} />
          </button>}
          <button type="button" className="team-button team-edit" disabled={disabled} data-focus={member.focus}
            title={uiText("squad.team.edit", { name: member.name })} aria-label={uiText("squad.rename", { name: member.name })}
            aria-description={uiText("squad.team.focus") + " · " + focus}
            onClick={() => setEdit({ kind: "edit", route: member.route, version })}>
            {focus}<RoundedIcon name="edit" size={13} />
          </button>
          {available.length > 0 && <button type="button" className={choice ? "inp-icon-btn" : "team-button team-repair"}
            disabled={disabled} title={uiText("squad.team.replace", { name: member.name })} aria-label={uiText("squad.switchModel")}
            aria-description={member.name} onClick={() => setEdit({ kind: "replace", route: member.route, version })}>
            <RoundedIcon name="retry" size={14} />{!choice && <span>{uiText("squad.switchModel")}</span>}
          </button>}
        </div>}
      </div>;
    })}
    {stale && !action.busy && <div className="team-stale">
      <p className="group-picker-note" role="alert">{uiText("squad.conflict")}</p>
      <button type="button" className="team-button" onClick={cancel}>{uiText("common.back")}</button>
    </div>}
    {action.error && !stale && <p className="group-picker-note" role="alert">{action.error}</p>}
    {!editing && !stale && !busy && <>
      {(!full && available.length > 0 || replacing) && <div className="team-catalog">
        <strong>{replacing ? uiText("squad.team.replace", { name: target?.name }) : uiText("squad.team.add")}</strong>
        {replacing && <button className="team-button" type="button" onClick={cancel}>{uiText("common.cancel")}</button>}
      </div>}
      {!choices.length ? <p className="group-picker-note">{uiText("squad.emptyCatalog")}</p> :
        full || !available.length ? <p className="group-picker-note">{uiText(full ? "squad.team.full" : "squad.team.allAdded")}</p> :
        <ModelList key={JSON.stringify([edit?.route, version])} available={available} replacing={replacing} choose={choose} disabled={disabled} />}
    </>}
    {onProviders && !editing && <button type="button" className="md-menu-item group-manage" disabled={action.busy || busy}
      onClick={() => { close(); onProviders(); }}>
      <RoundedIcon name="settings" size={15} />{uiText("squad.manageProviders")}
    </button>}
  </ComposerPopover>;
}
