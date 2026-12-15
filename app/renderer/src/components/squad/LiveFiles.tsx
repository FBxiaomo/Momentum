import { useState } from "react";
import type { GroupFileAction } from "@shared/squad";
import { uiText } from "../../lib/i18n";
import { RoundedIcon } from "../ui/RoundedIcon";
import { toast } from "../ui/Toast";
import { fileState, liveText, type LiveEvent } from "./live-model";
import { useSquadQuery } from "./state";

function Stats({ event }: { event: LiveEvent }) {
  const delta = event.action?.change;
  return delta && event.action?.state === "ok" && <small className="sl-stats">
    <span>+{delta.added}</span><span>−{delta.removed}</span></small>;
}

export function FileRows({ events, select }: { events: LiveEvent[]; select: (event: LiveEvent) => void }) {
  const groups = new Map<string, LiveEvent[]>();
  const seen = new Set<string>();
  for (const event of events) {
    const path = event.action?.path;
    if (!path) continue;
    const label = fileState(event);
    const key = JSON.stringify([event.name, path, label]);
    if (seen.has(key)) continue;
    seen.add(key);
    const items = groups.get(label) ?? [];
    items.push(event);
    groups.set(label, items);
  }
  if (!groups.size) return <p className="sl-muted">{liveText("noFiles")}</p>;
  return [...groups].map(([label, items]) => <section key={label}>
    <div className="sl-caption">{label} · {items.length}</div>
    {items.map(item => <button className="sl-item" key={item.key} onClick={() => select(item)}>
      <RoundedIcon name="file" /><span className="sl-fill">{item.action?.path}<small>{item.name}</small></span>
      <Stats event={item} />
    </button>)}
  </section>);
}

export function FileDetail({ event, related, member, select }: {
  event: LiveEvent; related: LiveEvent[]; member: (name: string) => void; select: (event: LiveEvent) => void;
}) {
  const action = event.action!;
  const [busy, setBusy] = useState(false);
  const id = action.state === "ok" ? action.id : undefined;
  const diff = useSquadQuery(id && action.change ? "diff:" + id : undefined, api => api.actionDiff(id!), () => false);
  const perform = async (method: GroupFileAction) => {
    if (busy || !id) return;
    setBusy(true);
    try {
      await window.electronAPI.squad.actionFile(id, method);
      if (method === "copy") toast(uiText("squad.copied"));
    } catch { toast(uiText("squad.file.unavailable")); }
    finally { setBusy(false); }
  };
  return <div className="sl-detail">
    <b className="selectable">{action.path}</b>
    <div className="sl-line"><button className="sl-link" onClick={() => member(event.name)}>{event.name}</button>
      <small>{fileState(event)}</small><Stats event={event} /></div>
    {id && <div className="sl-line">
      {/\.(?:html?|png|jpe?g|webp|gif|pdf|txt)$/i.test(action.path!) && <button className="sl-button" disabled={busy}
        onClick={() => void perform("preview")}><RoundedIcon name="external" />{uiText("squad.file.preview")}</button>}
      {(["reveal", "copy"] as const).map(method => <button className="sl-button" disabled={busy} key={method}
        onClick={() => void perform(method)}><RoundedIcon name={method === "reveal" ? "folderOpen" : "copy"} />
        {uiText("squad.file." + method)}</button>)}
    </div>}
    {action.tool !== "read" && (diff.value ? <>
      <small>{liveText(action.change?.truncated ? "excerpt" : "changes")}</small>
      <pre className="sl-diff selectable">{diff.value.split("\n").map((line, i) =>
        <span key={i} data-sign={line[0]}>{line}{"\n"}</span>)}</pre>
    </> : <small>{action.state === "running" && !event.interrupted ? liveText("pending") :
      id && action.change && diff.value === undefined && !diff.error ? uiText("squad.loading") : liveText("noDiff")}</small>)}
    {related.length > 1 && <section><div className="sl-caption">{liveText("linked")}</div>
      {related.map(other => <button key={other.key} className="sl-item" aria-pressed={other.key === event.key} onClick={() => select(other)}>
        <span className="sl-fill">{other.name} · {fileState(other)}</span>
        <small>{other.time && new Date(other.time).toLocaleTimeString()}</small></button>)}</section>}
  </div>;
}
