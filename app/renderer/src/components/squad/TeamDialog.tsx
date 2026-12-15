import { useEffect, useRef, useState, type RefObject } from "react";
import { groupMembers, squadRoles, type GroupMember, type SquadRole } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";
import { modelDisplay } from "../../lib/provider-brands";
import { useSettingsStore } from "../../stores/settings-store";
import { ComposerPopover } from "../ui/ComposerPopover";
import { navigateMenu } from "../ui/menu";
import { RoundedIcon } from "../ui/RoundedIcon";
import { ProviderMark } from "../ui/ProviderLogo";
import { type GroupChoice, newMember } from "./group-members";
import { useSquadAction } from "./state";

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

export function MemberPicker({ anchor, members, choices, version, close, onProviders, select, busy, initialReplace }: MemberProps) {
  const panel = useRef<HTMLDivElement>(null);
  const providers = useSettingsStore(state => state.apiProviders);
  const [filter, setFilter] = useState("");
  const [rename, setRename] = useState<{ route: string; name: string }>();
  const [replace, setReplace] = useState(initialReplace);
  const action = useSquadAction();
  const disabled = action.busy || busy;
  const needle = filter.trim().toLowerCase();
  const available = choices.filter(item => !members.some(member => member.route === item.route));
  const matches = available.filter(item => !needle || item.display.label.toLowerCase().includes(needle) ||
    item.model.toLowerCase().includes(needle));
  const full = members.length === squadRoles.length && !replace;
  const editing = members.find(member => member.route === rename?.route);
  const updated = members.map(member => member === editing ? { ...member, name: rename!.name.trim() } : member);
  const valid = groupMembers.safeParse(updated).success;
  const add = (choice: GroupChoice) => {
    const previous = members.find(member => member.route === replace);
    const others = members.filter(member => member !== previous);
    const next = newMember(choice, others);
    if (!previous) { void save([...members, next]); return; }
    // 切换模型时更新自动昵称，保留用户为成员起的名字。
    const original = choices.find(item => item.route === replace);
    if (!original || previous.name !== newMember(original, others).name) next.name = previous.name;
    void save(members.map(member => member === previous ? next : member));
  };
  async function save(next: GroupMember[]) {
    if (disabled || !groupMembers.safeParse(next).success) return;
    if (await action.commit({ kind: "members", version, members: next })) {
      setRename(undefined);
      setReplace(undefined);
      setFilter("");
    }
  }
  useEffect(() => {
    panel.current?.querySelector<HTMLInputElement>("input[type=search]")?.focus();
  }, [replace]);
  return <ComposerPopover anchor={anchor} panel={panel} align="end" className="group-picker"
    aria-label={uiText("squad.configure")} onDismiss={reason => {
      close();
      if (reason === "escape") anchor.current?.focus();
    }} onKeyDown={event => {
      if (event.key === "Escape" && (rename || replace || filter)) {
        event.preventDefault();
        if (rename) setRename(undefined);
        else if (filter) setFilter("");
        else setReplace(undefined);
        return;
      }
      if (event.target instanceof HTMLInputElement) {
        if (event.key === "ArrowDown" && event.target.type === "search") {
          event.preventDefault();
          panel.current?.querySelector<HTMLButtonElement>(".group-choices button:not(:disabled)")?.focus();
        }
        return;
      }
      navigateMenu(event);
    }}>
    <div className="group-picker-heading">
      <strong>{uiText("squad.configure")}</strong>
      <span className="provider-count">{members.length} / {squadRoles.length}</span>
      {members.length > 1 && <button type="button" className="group-picker-all" onClick={() => select("all")}>
        {uiText("squad.everyone")}
      </button>}
    </div>
    {members.map((member, i) => {
      const choice = choices.find(item => item.route === member.route);
      const display = choice?.display ?? modelDisplay(providers, member);
      const primary = i === 0;
      return <div key={member.route} className="group-picker-member" data-replacing={replace === member.route || undefined}>
        {editing === member && rename ? <form className="group-rename" onSubmit={event => {
          event.preventDefault();
          if (valid) void save(updated);
        }}>
          <input autoFocus className="provider-search flex-1" maxLength={20} value={rename.name}
            aria-label={uiText("squad.nickname")} aria-invalid={!valid}
            onFocus={event => event.target.select()}
            onChange={event => setRename({ route: member.route, name: event.target.value })} />
          <button className="inp-icon-btn" type="submit" disabled={!valid || disabled} aria-label={uiText("squad.saveName")}>
            <RoundedIcon name="check" size={15} />
          </button>
          <button className="inp-icon-btn" type="button" onClick={() => setRename(undefined)} aria-label={uiText("common.cancel")}>
            <RoundedIcon name="close" size={15} />
          </button>
        </form> : <>
          <button className="md-menu-item group-model-row" type="button" title={display.label}
            aria-label={uiText("squad.address", { name: member.name })} onClick={() => select(member.name)}>
            <ProviderMark icon={display.icon} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5"><strong className="truncate">{member.name}</strong>
                {primary && <span className="provider-current">{uiText("ui.ProviderSettings.current")}</span>}</span>
              <span className={choice ? "group-model-detail" : "group-model-detail text-danger"}>{choice ? display.label : uiText("pi.unavailable")}</span>
            </span>
          </button>
          {!primary && <button type="button" className="inp-icon-btn" disabled={disabled}
            title={uiText("squad.makeDefault")} aria-label={uiText("squad.makeDefault")}
            onClick={() => void save([member, ...members.filter(item => item !== member)])}>
            <RoundedIcon name="pin" size={14} />
          </button>}
          <button type="button" className="inp-icon-btn" disabled={disabled}
            title={uiText("squad.nickname")} aria-label={uiText("squad.rename", { name: member.name })}
            onClick={() => { setReplace(undefined); setRename({ route: member.route, name: member.name }); }}>
            <RoundedIcon name="edit" size={14} />
          </button>
          {available.length > 0 && <button type="button" className="inp-icon-btn" disabled={disabled} aria-pressed={replace === member.route}
            title={uiText("squad.switchModel")} aria-label={uiText("squad.switchModel")}
            onClick={() => { setRename(undefined); setReplace(replace === member.route ? undefined : member.route); }}>
            <RoundedIcon name="retry" size={14} />
          </button>}
          {members.length > 1 && <button type="button" className="inp-icon-btn" disabled={disabled}
            title={uiText("squad.removeMember", { name: member.name })} aria-label={uiText("squad.removeMember", { name: member.name })}
            onClick={() => void save(members.filter(item => item !== member))}>
            <RoundedIcon name="close" size={14} />
          </button>}
        </>}
      </div>;
    })}
    {editing && !valid && <p className="group-picker-note" role="alert">{uiText("squad.nameRules")}</p>}
    {action.error && <p className="group-picker-note" role="alert">{action.error}</p>}
    {busy && <p className="group-picker-note">{uiText("squad.waitForReply")}</p>}
    {!full && !editing && !!available.length && <>
      <input className="provider-search" type="search" value={filter} onChange={event => setFilter(event.target.value)}
        placeholder={uiText(replace ? "squad.searchReplace" : "squad.searchAdd")}
        aria-label={uiText(replace ? "squad.searchReplace" : "squad.searchAdd")} />
      <div className="group-choices">
        {matches.map(item => <button className="md-menu-item group-model-row" key={item.route} type="button"
          disabled={disabled} title={item.display.label} onClick={() => add(item)}>
          <ProviderMark icon={item.display.icon} />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{item.display.model}</span>
            <span className="group-model-detail">{item.display.provider}</span>
          </span>
          <RoundedIcon name={replace ? "retry" : "add"} size={15} />
        </button>)}
        {!matches.length && <p className="group-picker-note">{uiText("ui.ChatInput.noMatches")}</p>}
      </div>
    </>}
    {!choices.length && <p className="group-picker-note">{uiText("squad.emptyCatalog")}</p>}
    {onProviders && <button type="button" className="md-menu-item group-manage" onClick={() => { close(); onProviders(); }}>
      <RoundedIcon name="settings" size={15} />{uiText("squad.manageProviders")}
    </button>}
  </ComposerPopover>;
}
