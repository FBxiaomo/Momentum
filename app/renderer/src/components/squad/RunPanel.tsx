import { useState } from "react";
import type { SquadTask } from "@shared/squad";
import { squadSpend, type SquadCall, type SquadEvidence, type SquadRun, type SquadSettings } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";
import { RoundedIcon } from "../ui/RoundedIcon";
import { CopyText, cost, Failure, Pages, SquadText, time } from "./Parts";
import { MemberAvatar } from "./TeamDialog";
import { squadError, useSquadQuery } from "./state";
import { RunSetup } from "./RunSetup";
import { Comparison } from "./Versions";

function Entry({ call, run, index }: { call: SquadCall; run: SquadRun; index: number }) {
  const [expanded, setExpanded] = useState(false);
  const member = run.team.members.find(item => item.role === call.role)!;
  const peer = run.team.members.find(item => item.role === call.to);
  const waiting = !call.endedAt && run.status === "running";
  const refs = run.calls.flatMap((item, i) => call.inputs.includes(item.id) ? ["#" + (i + 1)] : []);
  return <div className="sq-call">
    <MemberAvatar role={call.role} />
    <div className="sq-grow">
      <div className="sq-line">
        <strong>{member.name}</strong>
        <span className="sq-step">{uiText("squad.step." + call.step)}</span>
        {peer && <span className="sq-meta">→ {peer.name}</span>}
        <span className="sq-meta">#{index + 1}</span>
      </div>
      <div className="sq-meta">{member.provider} / {member.model}
        {call.responseModel && call.responseModel !== member.model && " · " + call.responseModel}
        {refs.length > 0 && " · " + uiText("squad.included", { refs: refs.join(" ") })}</div>
      {call.manifests?.map(item => <div key={item.id} className="sq-meta">{uiText("squad.sawManifest", {
        name: run.team.members.find(member => member.role === item.role)?.name ?? item.role,
        files: item.files.map(file => file.name).join(", "),
      })}</div>)}
      {waiting ? <span className="sq-note" role="status">{uiText("squad.generating")}</span> :
        !call.text ? <span className="sq-note">{uiText("squad.noReply")}</span> :
          call.step === "produce" || call.text.length > 420 ? <details className="sq-fold sq-call-body"
            onToggle={event => setExpanded(event.currentTarget.open)}>
            <summary>{uiText("squad.readMessage")}</summary>
            {expanded && <><SquadText text={call.text} /><CopyText text={call.text} /></>}
          </details> : <div className="sq-text">{call.text}</div>}
      {call.usage && !waiting && <div className="sq-meta">{cost(squadSpend([call.usage]))}</div>}
    </div>
  </div>;
}

function Evidence({ file }: { file: SquadEvidence }) {
  const prior = file.previous;
  const [status, setStatus] = useState<"export" | "exported" | "busy">("export");
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [compare, setCompare] = useState(false);
  const preview = useSquadQuery(expanded ? "artifact:" + file.id : undefined, api => api.artifact(file.id), () => false);
  const previous = useSquadQuery(expanded && compare && prior ? "artifact:" + prior.id : undefined,
    api => api.artifact(prior!.id), () => false);
  const save = async () => {
    setError("");
    setStatus("busy");
    try { setStatus(await window.electronAPI.squad.exportFile(file.id) ? "exported" : "export"); }
    catch (reason) { setStatus("export"); setError(squadError(reason)); }
  };
  return <div className="sq-evidence">
    <div className="sq-line"><RoundedIcon name="file" /><strong className="sq-grow">{file.name}</strong>
      <span className="sq-meta">{file.bytes.toLocaleString()} B</span>
      <button type="button" className="sq-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {uiText(expanded ? "squad.collapse" : "squad.previewFile")}</button>
      <button type="button" className="settings-action settings-action--compact" disabled={status === "busy"} onClick={() => void save()}>
        {uiText(status === "exported" ? "squad.exported" : "squad.export")}</button></div>
    <div className="sq-meta">{file.owner && <>{file.owner.name} · v{file.owner.revision} · {file.owner.provider} / {file.owner.model}　</>}
      <code title={file.sha256}>SHA-256 {expanded ? file.sha256 : file.sha256.slice(0, 12) + "…"}</code></div>
    {expanded && (preview.error ? <Failure error={preview.error} retry={preview.retry} /> :
      preview.value === undefined ? <span role="status">{uiText("squad.loading")}</span> :
        <>{prior && <button type="button" aria-pressed={compare} className="sq-link"
          onClick={() => setCompare(!compare)}>{uiText(compare ? "squad.showFile" : "squad.compare", { version: prior.revision })}</button>}
          {prior && compare ? previous.error ? <Failure error={previous.error} retry={previous.retry} /> :
            previous.value === undefined ? <span role="status">{uiText("squad.loading")}</span> :
              <Comparison before={previous.value} current={preview.value} /> :
            <pre className="sq-source">{preview.value}</pre>}
          <CopyText text={preview.value} /></>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function Run({ run, expanded }: { run: SquadRun; expanded: boolean }) {
  const [visible, setVisible] = useState(expanded);
  const spend = squadSpend(run.calls.flatMap(call => call.usage ?? []));
  return <section className="sq-run">
    <details className="sq-fold" open={expanded} onToggle={event => setVisible(event.currentTarget.open)}>
      <summary>{uiText("squad.discussion")} · v{run.revision}<span>{time(run.startedAt)}</span></summary>
      <div className="sq-meta">{run.method && uiText("squad.method." + run.method) + " · "}{cost(spend)}
        {run.endedAt && " · " + Math.max(0, (run.endedAt - run.startedAt) / 1000).toFixed(1) + " s"}</div>
      {!!run.materialNames?.length && <details className="sq-fold sq-call-body">
        <summary>{uiText("squad.sharedFiles")}</summary>
        {run.materialNames.map(name => <div key={name} className="sq-meta sq-fingerprint">{name}</div>)}
      </details>}
      {visible && run.calls.map((call, index) => <Entry key={call.id} call={call} run={run} index={index} />)}
    </details>
    {(run.mlin || run.wechat) && <div className="sq-meta">{[run.mlin && uiText("squad.mlinEnabled"),
      run.wechat && uiText("squad.wechat." + run.wechat)].filter(Boolean).join(" · ")}</div>}
    {run.problem && <div className="sq-warning" role="status">{uiText("squad.issue." + run.problem)}</div>}
    {run.files.map(file => <Evidence key={file.id} file={file} />)}
  </section>;
}

function ArchivedRun({ run }: { run: SquadRun }) {
  const [visible, setVisible] = useState(false);
  return <details className="sq-fold sq-archive" onToggle={event => setVisible(event.currentTarget.open)}>
    <summary>{uiText("squad.pastRun", { version: run.revision, count: run.files.length })}<span>{time(run.startedAt)}</span></summary>
    {visible && <Run run={run} expanded={false} />}
  </details>;
}

export function RunPanel({ task, settings, configure }: {
  task: SquadTask; settings?: SquadSettings; configure: () => void;
}) {
  const [page, setPage] = useState(0);
  const { id } = task;
  const latest = useSquadQuery("runs:" + id, api => api.history(id, 0), event =>
    (event.kind === "task" || event.kind === "run") && event.id === id);
  const older = useSquadQuery(page ? "runs:" + id + ":" + page : undefined, api => api.history(id, page), event =>
    event.kind === "task" && event.id === id);
  const history = page ? older : latest;
  const data = history.value;
  if (latest.error) return <Failure error={latest.error} retry={latest.retry} />;
  return <>
    {task.status === "open" && settings && latest.value && (settings.team && settings.version ?
      <RunSetup key={settings.version + ":" + (task.runId ?? "")} task={task} team={settings.team}
        version={settings.version} history={latest.value} configure={configure} /> :
      <div className="sq-run-setup sq-line">
        <p className="sq-grow sq-note">{uiText("squad.needTeam")}</p>
        <button className="settings-action" type="button" onClick={configure}><RoundedIcon name="settings" size={14} />
          {uiText("squad.configure")}</button>
      </div>)}
    {history.error ? <Failure error={history.error} retry={history.retry} /> : !data ?
      <p role="status">{uiText("squad.loading")}</p> :
      data.runs.map((run, index) => {
        const current = !page && !index && run.revision === task.revision;
        return current ? <Run key={run.id} run={run} expanded={run.status !== "done"} /> : <ArchivedRun key={run.id} run={run} />;
      })}
    {(data || page > 0) && <Pages page={page} more={!!data?.more} select={setPage} />}
  </>;
}
