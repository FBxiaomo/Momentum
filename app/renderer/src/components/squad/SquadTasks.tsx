import { useEffect, useState } from "react";
import type { SquadFilter, SquadListOptions, SquadProject, SquadReceipt, SquadTask } from "@shared/squad";
import { uiText } from "../../lib/i18n";
import type { SquadSettings } from "@shared/squad-team";
import { RunPanel } from "./RunPanel";
import { RevisionDialog, revisionLabel } from "./RevisionDialog";
import { Versions } from "./Versions";
import { time, Failure, Pages, SquadText, CopyText } from "./Parts";
import { confirmDialog } from "../ui/ConfirmDialog";
import { RoundedIcon } from "../ui/RoundedIcon";
import { SquadStatus } from "./SquadReceipt";
import { openSquad, useSquad, useSquadAction, useSquadQuery } from "./state";

function origin(item: SquadReceipt) {
  return item.source.kind === "project" ? item.origin : uiText(item.source.kind === "group" ? "squad.groupOrigin" : "squad.directOrigin");
}
function Tasks({ page = 0, filter = "all", search = "" }: SquadListOptions) {
  const [text, setText] = useState(search);
  const [needle, setNeedle] = useState(search);
  useEffect(() => {
    if (text === needle) return;
    const timer = setTimeout(() => {
      setNeedle(text);
      useSquad.setState(({ view }) => view.mode === "tasks" && !view.id ?
        { view: { mode: "tasks", filter, search: text } } : {});
    }, 160);
    return () => clearTimeout(timer);
  }, [text, needle, filter]);
  const filters: SquadFilter[] = ["all", "open", "running", "attention", "delivered", "closed"];
  if (filter === "mlin") filters.push("mlin");
  const query = useSquadQuery("list:" + JSON.stringify([page, filter, needle]), api => api.tasks(page, filter, needle),
    change => change.kind === "task" || change.kind === "source");
  return <section className="sq-scroll">
    <div className="sq-width">
      <div className="sq-line sq-section">
        <h2>{uiText("squad.assignments")}</h2>
        <label className="sq-search"><RoundedIcon name="search" size={15} />
          <input type="search" placeholder={uiText("squad.search")} aria-label={uiText("squad.search")}
            maxLength={160} value={text} onChange={event => setText(event.target.value)} />
        </label>
      </div>
      <div className="sq-line sq-filters" role="group" aria-label={uiText("squad.filterTitle")}>
        {filters.map(option => <button type="button" key={option} className="sq-link" aria-pressed={filter === option}
          onClick={() => openSquad({ mode: "tasks", filter: option, search: text })}>{uiText("squad.filter." + option)}</button>)}
      </div>
      {query.error ? <Failure error={query.error} retry={query.retry} /> : !query.value ?
        <p role="status">{uiText("squad.loading")}</p> : <>
        {!query.value.items.length && <div className="sq-empty">
          <span className="sq-mark"><RoundedIcon name="tasks" size={24} /></span>
          <h2>{uiText(needle ? "squad.noMatch" : filter !== "all" ? "squad.noneFiltered" : "squad.noTasks")}</h2>
          {!needle && filter === "all" && <p className="sq-note">{uiText("squad.help")}</p>}
        </div>}
        {query.value.items.map(item => <button type="button" key={item.id} className="sq-list-row"
          onClick={() => openSquad({ mode: "tasks", id: item.id, page, filter, search: needle })}>
          <span className="sq-list-main">
            <span className="sq-clamp">{item.brief}</span>
            <span className="sq-meta">{origin(item)} · v{item.revision} · {time(item.updatedAt)}</span>
          </span>
          <SquadStatus item={item} />
        </button>)}
        <Pages page={page} more={query.value.more} select={page => openSquad({ mode: "tasks", page, filter, search: needle })} />
      </>}
    </div>
  </section>;
}

interface WorkProps {
  settings?: SquadSettings;
  configure: () => void;
  onProject: (target: SquadProject) => void;
  draft: string;
  setDraft: (value: string) => void;
}
function Work({ task, onProject, draft, setDraft, reload, settings, configure }: WorkProps & { task: SquadTask; reload: () => void }) {
  const { error, busy, commit } = useSquadAction();
  const { id, source, status } = task;
  const [editing, setEditing] = useState(false);
  const [navigating, setNavigating] = useState(false);
  const [hadDraft] = useState(!!draft);
  const [backError, setBackError] = useState(false);
  async function back() {
    if (source.kind === "direct") return;
    setNavigating(true);
    setBackError(false);
    try {
      const current = await window.electronAPI.squad.detail(id);
      if (!current?.linked) { reload(); return; }
      if (source.kind === "group") openSquad({ mode: "group", messageId: source.messageId, page: current.groupPage });
      else {
        useSquad.setState({ jump: source });
        onProject({ projectId: source.projectId, sessionId: source.sessionId });
      }
    } catch { setBackError(true); }
    finally { setNavigating(false); }
  }
  async function cancel() {
    if (await confirmDialog({ title: uiText("squad.cancel"), message: uiText("squad.cancelHelp"),
      confirmText: uiText("squad.cancel"), danger: true })) {
      if (await commit({ kind: "cancel", id, revision: task.revision })) setDraft("");
    }
  }
  const linked = task.linked;
  return <article>
    <div className="sq-line"><SquadStatus item={task} /><span className="sq-meta sq-grow">v{task.revision} · {time(task.updatedAt)}</span>
      {linked && status !== "cancelled" && <button className="settings-action settings-action--compact" type="button"
        onClick={() => setEditing(true)}><RoundedIcon name="edit" size={14} />{revisionLabel(task)}</button>}
    </div>
    {editing && <RevisionDialog item={task} from="team" close={() => setEditing(false)} />}
    <h2 className="sq-heading">{uiText("squad.brief")}</h2>
    <p className="sq-text sq-brief">{task.brief}</p>
    {task.criteria && <><h2 className="sq-heading">{uiText("squad.criteriaShort")}</h2><p className="sq-text">{task.criteria}</p></>}
    <Versions task={task} />
    <div className="sq-origin">
      <span className="sq-note">{uiText("squad.destination")}　{origin(task)}</span>
      {linked && source.kind !== "direct" && <button type="button" className="sq-link" onClick={() => void back()} disabled={navigating}>
        {uiText(source.kind === "project" ? "squad.backProject" : "squad.backGroup")}<RoundedIcon name="external" size={14} /></button>}
      {!linked && <p role="alert">{uiText("squad.sourceChanged")}</p>}
      {backError && <p role="alert">{uiText("squad.failed")}</p>}
    </div>
    {task.question && <div className="sq-warning sq-line"><span className="sq-text sq-grow">{task.question.text}</span>
      <button type="button" className="settings-action" disabled={!linked} onClick={() => setEditing(true)}>{uiText("squad.answer")}</button></div>}
    {task.result && <section className="sq-delivery">
      <div className="sq-line">
        <h2 className="sq-grow">{uiText(task.activity === "done" ? task.solo ? "squad.soloResult" : "squad.autoResult" : "squad.result")}</h2>
        {status === "delivered" && <button type="button" className="settings-action" data-tone="accent"
          disabled={busy} onClick={() => void commit({ kind: "accept", id, revision: task.revision })}>
          <RoundedIcon name="check" size={15} />{uiText("squad.accept")}</button>}
      </div>
      <div className="sq-result"><SquadText text={task.result} /><CopyText text={task.result} /></div>
      <p className="sq-note">{uiText("squad.acceptHelp")}</p>
    </section>}
    <RunPanel key={task.revision} task={task} settings={settings} configure={configure} />
    {status === "open" && <>
      {task.activity !== "running" && <details className="sq-fold sq-manual" open={hadDraft || settings?.team === null}>
        <summary>{uiText("squad.manual")}</summary>
        <label className="sq-heading">
          <textarea className="em-input" value={draft} rows={5} maxLength={12000} readOnly={busy}
            aria-label={uiText("squad.manual")} placeholder={uiText("squad.resultHelp")}
            onChange={event => setDraft(event.target.value)} />
        </label>
        <div className="sq-line sq-end">
          <button type="button" className="settings-action" data-tone="accent" disabled={!linked || !draft.trim() || busy}
            onClick={async () => { if (await commit({ kind: "deliver", id, result: draft, revision: task.revision })) setDraft(""); }}>
            {uiText(source.kind === "direct" ? "squad.deliverLocal" : "squad.deliver")}
          </button>
        </div>
      </details>}
      <div className="sq-line sq-end">
        <button type="button" className="settings-action" data-tone="quiet" disabled={busy} onClick={() => void cancel()}>{uiText("squad.cancel")}</button>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
  </article>;
}

function Details({ id, page, filter, search, ...props }: WorkProps & SquadListOptions & { id: string }) {
  const query = useSquadQuery("task:" + id, api => api.detail(id), event =>
    event.kind === "source" || event.kind === "task" && event.id === id);
  return <section className="sq-scroll">
    <div className="sq-width">
      <button type="button" className="sq-link sq-back" onClick={() => openSquad({ mode: "tasks", page, filter, search })}>
        <RoundedIcon name="back" />{uiText("squad.assignments")}
      </button>
      {query.error ? <Failure error={query.error} retry={query.retry} /> : query.value === undefined ?
        <p role="status">{uiText("squad.loading")}</p> : !query.value ? <p>{uiText("squad.missing")}</p> :
          <Work task={query.value} reload={query.retry} {...props} />}
    </div>
  </section>;
}

// 委派入口暂停期间保留任务详情和历史版本组件，不随群聊载入。
export default function SquadTasks({ onProject, configure, settings }: Pick<WorkProps, "onProject" | "configure" | "settings">) {
  const view = useSquad(state => state.view);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  if (view.mode !== "tasks") return null;
  const { id, filter, page, search } = view;
  return <div className="sq-page">
    {id ? <Details key={id} id={id} page={page} filter={filter} search={search} onProject={onProject}
      settings={settings} configure={configure} draft={drafts[id] ?? ""} setDraft={value => setDrafts(previous => ({ ...previous, [id]: value }))} /> :
      <Tasks page={page} filter={filter} search={search} />}
  </div>;
}
