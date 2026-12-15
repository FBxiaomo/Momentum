import { useEffect, useState } from "react";
import type { SquadSource } from "@shared/squad";
import { uiText, useUiLocale } from "../../lib/i18n";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { Modal } from "../ui/Modal";
import { delegateToSquad, openSquad, squadError, useSquadAction, type Delegation } from "./state";

export function DelegateDialog({ request }: { request: Delegation }) {
  useUiLocale();
  const [id] = useState(() => crypto.randomUUID());
  const [source, setSource] = useState<SquadSource | null>(() => request.kind === "project" ? null :
    request.kind === "group" ? { kind: request.kind, messageId: request.messageId } : request);
  const [brief, setBrief] = useState(request.kind === "group" ? request.text.slice(0, 4000) : "");
  const [criteria, setCriteria] = useState("");
  const [failure, setFailure] = useState("");
  const { commit, busy, error } = useSquadAction();
  const close = () => { if (!busy) delegateToSquad(); };
  useEffect(() => {
    if (request.kind !== "project") return;
    let current = true;
    void window.electronAPI.squad.prepare(request.target).then(snapshot => {
      if (!current) return;
      if (!snapshot) { setFailure(uiText("squad.noPrompt")); return; }
      setSource({ kind: "project", ...request.target, entryId: snapshot.entryId });
      setBrief(snapshot.prompt);
    }, reason => { if (current) setFailure(squadError(reason)); });
    return () => { current = false; };
  }, [request]);

  async function submit() {
    if (!source || busy || !brief.trim()) return;
    if (await commit({ kind: "create", id, source, brief, criteria })) {
      delegateToSquad();
      openSquad({ mode: "tasks", id });
    }
  }
  return <Modal onClose={close} overlayClose="press-release" overlayClassName="sq-overlay">
    <form role="dialog" aria-modal="true" aria-labelledby="sq-dialog-title" className="sq-dialog motion-card-in"
      onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="sq-line"><h2 id="sq-dialog-title">{uiText(request.kind === "direct" ? "squad.new" : "squad.delegate")}</h2>
        <DialogCloseButton onClick={close} disabled={busy} /></div>
      <p className="sq-note">{uiText("squad.destination")}　{request.kind === "project" ? request.title :
        uiText(request.kind === "group" ? "squad.groupOrigin" : "squad.directOrigin")}</p>
      {failure ? <p role="alert">{failure}</p> : !source ? <p role="status">{uiText("squad.loading")}</p> : <>
        <label>{uiText("squad.brief")}<textarea className="em-input" rows={5} maxLength={4000} required disabled={busy}
          value={brief} onChange={event => setBrief(event.target.value)} /></label>
        <label>{uiText("squad.criteria")}<textarea className="em-input" rows={2} maxLength={2000} disabled={busy}
          value={criteria} onChange={event => setCriteria(event.target.value)} /></label>
        <p className="sq-note">{uiText("squad.scope")}</p>
        {request.kind === "group" && request.text.length > 4000 && <p className="sq-note">{uiText("squad.shortened")}</p>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="sq-line sq-end">
        <button type="button" className="settings-action" onClick={close} disabled={busy}>{uiText("common.cancel")}</button>
        <button type="submit" className="settings-action" data-tone="accent" disabled={busy || !source || !brief.trim()}>
          {uiText("squad.confirm")}
        </button>
      </div>
    </form>
  </Modal>;
}
