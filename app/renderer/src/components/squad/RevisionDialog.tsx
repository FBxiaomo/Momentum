import { useMemo, useState } from "react";
import type { SquadReceipt, SquadScope, SquadTask } from "@shared/squad";
import { squadRoles, type SquadRole } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { Modal } from "../ui/Modal";
import { RoundedIcon } from "../ui/RoundedIcon";
import { openSquad, squadError, useSquadAction, useSquadQuery } from "./state";
import { revisionImpact } from "./impact";

export function revisionLabel(item: SquadReceipt) {
  return uiText(item.question ? "squad.answer" : item.status === "open" ? "squad.amend" : "squad.return");
}

function Form({ task, from, close }: { task: SquadTask; from: "source" | "team"; close: () => void }) {
  const action = useSquadAction();
  const [requestId] = useState(() => crypto.randomUUID());
  const [note, setNote] = useState("");
  const [reference, setReference] = useState(!!task.result);
  const [failure, setFailure] = useState("");
  const [loading, setLoading] = useState(false);
  const [scope, setScope] = useState<SquadScope>(task.reusable.plan ? "output" : "all");
  const [preserve, setPreserve] = useState<SquadRole[]>([]);
  const workers = (task.reusable.roles ?? []).filter(role => role !== "lead");
  const reusable = squadRoles.filter(role => task.reusable.parts[role]);
  const history = useSquadQuery(workers.length > 1 ? "impact:" + task.id : undefined, api => api.history(task.id, 0), () => false);
  const suggested = useMemo(() => history.value && revisionImpact(task.reusable, history.value.runs, note),
    [history.value, task.reusable, note]);
  const list = (roles: SquadRole[]) => roles.map(role => task.reusable.members?.[role] ?? uiText("squad.role." + role)).join(" · ");
  const busy = action.busy || loading;
  async function submit() {
    if (busy || task.status === "cancelled" || !note.trim()) return;
    const ok = await action.commit({ kind: "revise", id: task.id, revision: task.revision, status: task.status,
      scope, requestId, runId: task.runId, from, questionId: task.question?.id,
      preserve: scope === "output" ? preserve : [], reference: reference && scope !== "review", note });
    if (!ok) return;
    close();
    openSquad({ mode: "tasks", id: task.id });
  }
  async function includePrompt() {
    if (task.source.kind !== "project") return;
    setLoading(true);
    setFailure("");
    try {
      const { projectId, sessionId, entryId } = task.source;
      const prompt = await window.electronAPI.squad.prepare({ projectId, sessionId });
      if (!prompt || prompt.entryId === entryId) setFailure(uiText("squad.noNewPrompt"));
      else {
        const next = [note.trim(), prompt.prompt].filter(Boolean).join("\n\n");
        if (next.length > 4000) setFailure(uiText("squad.noteOverflow"));
        else setNote(next);
      }
    } catch (error) { setFailure(squadError(error)); }
    finally { setLoading(false); }
  }
  return <form onSubmit={event => { event.preventDefault(); void submit(); }}>
    <div className="sq-line"><h2 className="sq-grow" id="sq-revision-title">{revisionLabel(task)} · v{task.revision + 1}</h2>
      <DialogCloseButton disabled={busy} onClick={close} /></div>
    <p className="sq-note sq-clamp">{task.brief}</p>
    {task.question && <div className="sq-warning sq-text">{task.question.text}</div>}
    <label>{uiText(task.question ? "squad.decision" : "squad.newRequirements")}
      <textarea className="em-input" rows={3} maxLength={4000} required readOnly={busy} value={note}
        onChange={event => setNote(event.target.value)} placeholder={uiText("squad.exampleChange")} /></label>
    {task.source.kind === "project" && <button type="button" className="sq-link" onClick={() => void includePrompt()} disabled={busy}>
      <RoundedIcon name="add" size={14} />{uiText("squad.includeLatest")}</button>}
    {failure && <p role="alert">{failure}</p>}
    <div className="sq-scope" role="radiogroup" aria-label={uiText("squad.impact")}>
      {(["all", "output", "review"] as const).filter(value =>
        value === "all" || !!(value === "output" ? task.reusable.plan : task.reusable.draft)).map(value =>
        <label key={value} data-selected={scope === value}>
          <input type="radio" name="scope" value={value} checked={scope === value} onChange={() => setScope(value)} />
          <span><strong>{uiText("squad.scope." + value)}</strong>
            <span className="sq-meta">{uiText("squad.impact." + value)}</span></span>
        </label>)}
    </div>
    {scope === "output" && workers.length > 1 && reusable.length > 0 && <div className="sq-preserve">
      <p className="sq-note">{uiText("squad.preserveHelp")}</p>
      {suggested && <div className="sq-impact">
        <span>{uiText("squad.impactRedo", { names: list(suggested.redo) })}</span>
        {suggested.keep.length > 0 && <button type="button" className="sq-link" disabled={busy}
          onClick={() => setPreserve(suggested.keep)}>{uiText("squad.impactKeep", { names: list(suggested.keep) })}</button>}
        {preserve.some(role => suggested.redo.includes(role)) && <div className="sq-note">{uiText("squad.impactRisk")}</div>}
      </div>}
      <div className="sq-line">
        {reusable.map(role => <label key={role} className="sq-check">
          <input type="checkbox" checked={preserve.includes(role)} disabled={busy ||
            !preserve.includes(role) && preserve.length >= workers.length - 1}
            onChange={event => setPreserve(event.target.checked ? [...preserve, role] : preserve.filter(item => item !== role))} />
          {task.reusable.members?.[role] ?? uiText("squad.role." + role)}
        </label>)}
      </div>
    </div>}
    {task.result && scope !== "review" && <label className="sq-ref-option">
      <input type="checkbox" checked={reference} onChange={event => setReference(event.target.checked)} />
      {uiText("squad.includePrevious")}</label>}
    <p className="sq-note">{uiText("squad.revisionHelp")}</p>
    {action.error && <p role="alert">{action.error}</p>}
    <div className="sq-line sq-end">
      <button type="button" className="settings-action" disabled={busy} onClick={close}>{uiText("common.cancel")}</button>
      <button type="submit" className="settings-action" data-tone="accent" disabled={busy || !note.trim()}>
        {uiText("squad.saveRevision")}</button>
    </div>
  </form>;
}

export function RevisionDialog({ item, from, close }: { item: SquadReceipt; from: "source" | "team"; close: () => void }) {
  // 以打开时的版本为准。另一个窗口回答后，不将这里未提交的内容偷偷改绑到新问题。
  const [opened] = useState(() => item);
  const query = useSquadQuery("revise:" + opened.id, api => api.detail(opened.id), () => false);
  const task = query.value;
  const ready = task?.linked && task.revision === opened.revision && task.status === opened.status &&
    task.runId === opened.runId && task.question?.id === opened.question?.id;
  return <Modal overlayClose="press-release" overlayClassName="sq-overlay" onClose={close}>
    <div className="sq-dialog motion-card-in" role="dialog" aria-modal="true" aria-labelledby="sq-revision-title">
      {ready ? <Form task={task} from={from} close={close} /> :
        <div className="sq-line"><p className="sq-grow" id="sq-revision-title">{query.error ??
          uiText(task === undefined ? "squad.loading" : task?.linked ? "squad.conflict" : "squad.sourceChanged")}</p>
          <DialogCloseButton onClick={close} /></div>}
    </div>
  </Modal>;
}
