import { useEffect, useMemo, useState } from "react";
import type { SquadReceipt } from "@shared/squad";
import type { ChatMessage } from "../chat-utils";
import { uiText, useUiLocale } from "../../lib/i18n";
import { RoundedIcon } from "../ui/RoundedIcon";
import { openSquad, useSquad, useSquadAction, useSquadQuery } from "./state";
import { revisionLabel, RevisionDialog } from "./RevisionDialog";
import "./squad.css";
import { SQUAD_TASKS_ENABLED } from "./availability";

function excerpt(text: string) {
  return text.split(/\r?\n/).map(line => line.replace(/^#{1,6}\s+/, "").replace(/^\||\|$/g, "")
    .replace(/\s*\|\s*/g, " · ").replace(/(\*\*|__|`)/g, "").trim())
    .filter(line => line && !/^[-: ·]+$/.test(line)).join("　");
}

export function SquadStatus({ item }: { item: SquadReceipt }) {
  const status = item.status === "open" ? item.activity ?? "open" : item.status;
  return <span className="sq-status" data-status={status}>{uiText("squad.status." + status)}</span>;
}

export function SquadCard({ item, onReference }: { item: SquadReceipt; onReference?: (item: SquadReceipt) => void }) {
  useUiLocale();
  const { commit, busy, error } = useSquadAction();
  const [editing, setEditing] = useState(false);
  return <section className="sq-receipt" data-squad-receipt={item.id}>
    <div className="sq-line"><RoundedIcon name="squad" size={17} /><strong>Squad</strong>
      <span className="sq-meta">v{item.revision}</span><SquadStatus item={item} /></div>
    <p className="sq-text sq-clamp">{item.brief}</p>
    {item.result && <p className="sq-text sq-result sq-clamp">{excerpt(item.result)}</p>}
    {item.question && <p className="sq-text sq-warning">{item.question.text}</p>}
    <div className="sq-line">
      <button type="button" className="settings-action settings-action--compact"
        onClick={() => openSquad({ mode: "tasks", id: item.id })}>{uiText("squad.details")}</button>
      {item.status === "delivered" && <button type="button" className="settings-action settings-action--compact" data-tone="accent"
        disabled={busy} onClick={() => void commit({ kind: "accept", id: item.id, revision: item.revision })}>{uiText("squad.accept")}</button>}
      {item.status === "accepted" && onReference && <button type="button" className="settings-action settings-action--compact"
        data-tone="accent" onClick={() => onReference(item)}>{uiText("squad.continue")}</button>}
      {item.status !== "cancelled" && <button type="button" className="sq-link" onClick={() => setEditing(true)}>
        {revisionLabel(item)}</button>}
    </div>
    {editing && <RevisionDialog item={item} from="source" close={() => setEditing(false)} />}
    {error && <small role="alert">{error}</small>}
  </section>;
}

export function useSquadReceipts(projectId: string | undefined, sessionId: string, active: boolean,
  messages: ChatMessage[], onJump: (id: number) => void) {
  const jump = useSquad(state => active && state.jump?.projectId === projectId &&
    state.jump?.sessionId === sessionId ? state.jump : undefined);
  const key = SQUAD_TASKS_ENABLED && active && projectId && sessionId && !sessionId.startsWith("__new_")
    ? JSON.stringify([projectId, sessionId]) : undefined;
  const { value } = useSquadQuery(key, api => api.receipts({ projectId: projectId!, sessionId }), change =>
    change.kind === "source" ? (!change.projectId || change.projectId === projectId) && (!change.sessionId || change.sessionId === sessionId) :
    change.kind === "task" && change.source.kind === "project" && change.source.sessionId === sessionId && change.source.projectId === projectId);
  const byEntry = useMemo(() => {
    const map = new Map<string, SquadReceipt[]>();
    for (const item of value ?? []) {
      if (item.source.kind !== "project" || item.source.projectId !== projectId || item.source.sessionId !== sessionId) continue;
      const { entryId } = item.source;
      const rows = map.get(entryId) ?? [];
      rows.push(item);
      map.set(entryId, rows);
    }
    return map;
  }, [value, projectId, sessionId]);
  useEffect(() => {
    if (!jump || !byEntry.has(jump.entryId)) return;
    const message = messages.find(row => row.role === "user" && row.entryId === jump.entryId);
    if (!message) return;
    const frame = requestAnimationFrame(() => {
      if (useSquad.getState().jump !== jump) return;
      useSquad.setState({ jump: undefined });
      onJump(message.id);
    });
    return () => cancelAnimationFrame(frame);
  }, [jump, byEntry, messages, onJump]);
  return byEntry;
}
