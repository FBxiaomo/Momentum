import { useEffect, useState } from "react";
import type { MlinCapabilityProject, MlinEventRule, MlinProjectGrant, MlinRemoteGrant } from "@shared/mlin-project-capabilities";
import { uiText } from "../../lib/i18n";

export function MlinAutomation({ project, grant, selected, minutes }: {
  project: string; grant?: MlinProjectGrant; selected: string[]; minutes: number;
}) {
  const api = window.electronAPI.mlin.automation;
  const [open, setOpen] = useState(false);
  const [device, setDevice] = useState("");
  const [rule, setRule] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [snapshot, setSnapshot] = useState<{
    devices: MlinCapabilityProject[]; grants: MlinRemoteGrant[]; rules: MlinEventRule[];
    login: { supported: boolean; enabled: boolean };
  }>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!open) return;
    let active = true;
    void Promise.all([api.devices(), api.deviceGrants(), api.rules(), api.login()]).then(([devices, grants, rules, login]) => {
      if (active) setSnapshot({ devices, grants, rules, login });
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [open, api, revision, grant?.revision, grant?.expiresAt]);
  async function act(action: () => Promise<unknown>) {
    setPending(true);
    setFailed(false);
    try { await action(); refresh(value => value + 1); }
    catch { setFailed(true); }
    finally { setPending(false); }
  }
  const caption = (key: string) => uiText("mlin.automation." + key);
  return <section className="border-t border-divider pt-2">
    <button className="sb-tab" type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{caption("title")}</button>
    {open && <div className="grid gap-2 pt-2">
      {failed && <p role="alert" className="text-danger">{caption("failed")}</p>}
      {snapshot?.login.supported && <label>
        <input type="checkbox" checked={snapshot.login.enabled} disabled={pending} onChange={event => {
          const checked = event.target.checked;
          void act(() => api.login(checked));
        }} /> {caption("login")}
      </label>}
      <p>{caption("hint")}</p>
      {grant && selected.length > 0 && <>
        <p className="break-words">{grant.projectName} · {selected.join(", ")}</p>
        <div className="flex flex-wrap gap-2">
          <select className="em-input max-w-full" aria-label={caption("device")} value={device} onChange={event => setDevice(event.target.value)}>
            <option value="">{caption("device")}</option>
            {snapshot?.devices.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
          <button className="sb-tab" type="button" disabled={pending || !device || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440}
            onClick={() => void act(() => api.grantDevice(device, project, selected, grant.revision, minutes))}>{caption("grant")}</button>
        </div>
        <div className="flex flex-wrap gap-2">
          <input className="em-input" value={rule} maxLength={40} aria-label={caption("rule")} placeholder={caption("rule")} onChange={event => setRule(event.target.value)} />
          <button className="sb-tab" type="button" disabled={pending || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(rule)}
            onClick={() => void act(() => api.saveRule(rule, project, selected, grant.revision))}>{caption("save")}</button>
        </div>
      </>}
      {snapshot?.grants.map(row => <div key={row.deviceId + "/" + row.projectId} className="flex items-start justify-between gap-2">
        <p className="min-w-0 break-words">
          {snapshot.devices.find(device => device.id === row.deviceId)?.name ?? row.deviceId} · {row.projectName} · {row.paths.join(", ")}
          <br />{new Date(row.expiresAt).toLocaleString()}
        </p>
        <button className="sb-tab" type="button" disabled={pending} onClick={() => void act(() => api.revokeDevice(row.deviceId, row.projectId))}>{caption("revoke")}</button>
      </div>)}
      {snapshot?.rules.map(row => <div key={row.id} className="flex items-start justify-between gap-2">
        <div className="min-w-0 break-words">
          <strong>{row.id}</strong> · {row.paths.join(", ")}
          <code className="block select-all break-all">{JSON.stringify({ kind: "rule", ruleId: row.id, eventId: "unique-event-id" })}</code>
        </div>
        <button className="sb-tab" type="button" disabled={pending} onClick={() => void act(() => api.removeRule(row.id))}>{caption("remove")}</button>
      </div>)}
    </div>}
  </section>;
}
