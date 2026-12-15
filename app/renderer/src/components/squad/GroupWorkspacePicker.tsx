import { useEffect, useRef, useState } from "react";
import type { GroupWorkspace } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";
import { ComposerPopover } from "../ui/ComposerPopover";
import { navigateMenu } from "../ui/menu";
import { RoundedIcon } from "../ui/RoundedIcon";
import { toast } from "../ui/Toast";

export function GroupWorkspacePicker({ options, selected, onChange, refresh, disabled }: {
  options: GroupWorkspace[];
  selected?: GroupWorkspace;
  onChange: (workspace: GroupWorkspace) => void;
  refresh: () => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const title = uiText("squad.workspace") + (selected ? " · " + selected.path : "");
  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [open]);
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  return <>
    <button type="button" className="inp-icon-btn group-folder" ref={trigger}
      aria-label={title} title={title} aria-expanded={open} aria-haspopup="menu" disabled={disabled}
      onClick={() => { if (!open) refresh(); setOpen(!open); }}>
      <RoundedIcon name="folderOpen" size={17} />
      {selected?.projectId && <span className="truncate">{selected.name}</span>}
    </button>
    {open && !disabled && <ComposerPopover anchor={trigger} panel={panel} role="menu" className="group-workspaces"
      aria-label={uiText("squad.workspace")} onKeyDown={navigateMenu}
      onDismiss={reason => { setOpen(false); if (reason === "escape") trigger.current?.focus(); }}>
      <strong className="group-picker-heading">{uiText("squad.workspace")}</strong>
      {options.map(item => <button type="button" role="menuitemradio" aria-checked={selected?.key === item.key}
        key={item.key} title={item.path} className="md-menu-item group-model-row"
        onClick={() => { if (item.key !== selected?.key) onChange(item); close(); }}>
        <RoundedIcon name={item.projectId ? "folder" : "squad"} />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{item.projectId ? item.name : uiText("squad.privateFolder")}</span>
          <span className="group-model-detail">{item.path}</span>
        </span>
        {selected?.key === item.key && <RoundedIcon name="check" size={15} className="text-accent" />}
      </button>)}
      {selected && <button type="button" role="menuitem" className="md-menu-item group-manage"
        onClick={() => {
          close();
          void window.electronAPI.squad.openWorkspace(selected.key).catch(() => toast(uiText("squad.issue.workspace")));
        }}><RoundedIcon name="external" size={15} />{uiText("squad.openWorkspace")}</button>}
    </ComposerPopover>}
  </>;
}
