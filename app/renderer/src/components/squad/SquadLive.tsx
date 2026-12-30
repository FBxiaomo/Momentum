import { useEffect, useMemo, useRef, useState } from "react";
import type { SquadMessage } from "@shared/squad";
import { groupFileChecks } from "@shared/squad-evidence";
import type { GroupMember, GroupWorkspace, SquadTurn } from "@shared/squad-team";
import { uiText, useUiLocale } from "../../lib/i18n";
import { modelDisplay } from "../../lib/provider-brands";
import { useSettingsStore } from "../../stores/settings-store";
import { ProviderMark } from "../ui/ProviderLogo";
import { RoundedIcon } from "../ui/RoundedIcon";
import { toast } from "../ui/Toast";
import type { GroupChoice } from "./group-members";
import { DeliveredFiles } from "./GroupFiles";
import { Duration } from "./GroupProgress";
import { strategyName } from "./GroupStrategyBar";
import { LiveComparison } from "./LiveComparison";
import { LiveQuestion, type useQuestionDraft } from "./LiveQuestion";
import { LiveStages, StageDetail, stagesFor } from "./LiveStages";
import { FileDetail, FileRows } from "./LiveFiles";
import { assignmentCount, assignmentLabel, eventsFor, fileState, liveExcerpt, liveText, memberState, requestCount, type LiveEvent } from "./live-model";
import { Failure, SquadText } from "./Parts";
import { useSquadAction, useSquadQuery } from "./state";
import "./live.css";

interface LiveProps {
  questionDraft?: ReturnType<typeof useQuestionDraft>;
  turn?: SquadTurn;
  items: SquadMessage[];
  members: GroupMember[];
  choices: GroupChoice[];
  workspace?: GroupWorkspace;
  close: (name?: string, sequence?: number) => void;
}
type Panel = { kind: "files" | "timeline" | "summary" } | { kind: "member"; name: string } |
  { kind: "stage"; id: string } | { kind: "detail"; key: string };

export function SquadLive({ turn, members, workspace, close, items, choices, questionDraft }: LiveProps) {
  useUiLocale();
  const active = turn?.status === "running";
  const [panel, setPanel] = useState<Panel>({ kind: "files" });
  const [flow, setFlow] = useState(false);
  const [filter, setFilter] = useState("");
  const rail = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => { back.current?.focus({ preventScroll: true }); }, []);
  const providers = useSettingsStore(s => s.apiProviders);
  const action = useSquadAction();
  const history = useSquadQuery(turn && "live:" + turn.id, api => api.history(turn!.id, 0),
    change => change.kind === "message" || change.kind === "run" && change.id === turn?.id);
  const run = history.value?.runs.find(r => r.id === turn?.id);
  const stages = useMemo(() => stagesFor(run), [run]);
  const checks = useMemo(() => groupFileChecks(run?.calls ?? [], run?.roles.length === 1), [run]);
  const preview = useSquadQuery(active ? "preview:" + turn.id : undefined, api => api.preview(turn!.id),
    change => change.kind === "message" || change.kind === "preview" && change.id === turn?.id);
  const events = useMemo(() => eventsFor(run, preview.value ?? [], active), [run, preview.value, active]);
  const stage = panel.kind === "stage" ? stages.find(item => item.id === panel.id) :
    panel.kind === "files" && !events.some(event => event.action?.path) ? stages.at(-1) : undefined;
  const tasks = turn?.tasks ?? run?.tasks ?? [];
  const question = items.find(item => item.id === turn?.id);
  const delivered = items.filter(item => turn && item.groupRunId === turn.id && item.files?.length);
  const people = (turn?.names ?? members.map(m => m.name)).map(name => {
    const member = (run?.team.members ?? members).find(m => m.name === name);
    const display = member && (choices.find(item => item.route === member.route)?.display ?? modelDisplay(providers, member));
    const current = preview.value?.find(item => item.name === name);
    const mine = events.filter(e => e.name === name);
    const work = tasks.filter(task => task.name === name);
    const state = memberState(name, turn, current, work, mine);
    return { name, display, mine, state, work, member, file: mine.find(e => e.action?.path) };
  });
  function view(next: Panel) {
    setFilter("");
    setPanel(next);
    requestAnimationFrame(() => {
      if (!rail.current) return;
      rail.current.scrollTop = 0;
      rail.current.focus({ preventScroll: true });
      rail.current.scrollIntoView?.({ block: "nearest" });
    });
  }
  function member(name: string) { view({ kind: "member", name }); }
  function file(e: LiveEvent) { view({ kind: "detail", key: e.key }); }
  function steer(text: string) {
    if (turn) void action.commit({ kind: "interject", delivery: "steer", runId: turn.id, audience: turn.names,
      id: crypto.randomUUID(), text });
  }
  const selected = panel.kind === "member" && people.find(p => p.name === panel.name);
  const focused = panel.kind === "detail" && events.find(e => e.key === panel.key);
  const failed = [history, preview].find(query => query.error);
  const decisions = events.filter(e => e.phase && ["plan", "challenge", "review", "final"].includes(e.phase));
  const timeline = (rows: LiveEvent[]) => <div className="sl-timeline">
    {!rows.length && <small>{liveText("noEvents")}</small>}
    {rows.map(e => {
      const source = items.find(item => item.id === e.callId)?.sequence;
      return <button className="sl-event" key={e.key} data-failed={e.failure || e.interrupted || undefined}
        onClick={() => e.action?.path ? file(e) : source !== undefined ? close(undefined, source) : member(e.name)}>
        <small>{e.time ? new Date(e.time).toLocaleTimeString([], { hour12: false }) : "–"}</small>
        <b>{e.name}</b>
        <span>{e.action && (e.interrupted ? uiText("squad.tool.interrupted") : uiText("squad.tool." + e.action.state)) + " · "}
          {e.phase && uiText("squad.phase." + e.phase) + " · "}{e.action ? e.text.slice(0, 180) : liveExcerpt(e.text)}</span>
      </button>;
    })}
  </div>;
  const title = turn?.currentTopic?.text || question?.text || workspace?.name || liveText("title");
  const status = !turn ? "idle" : turn.question ? "select" : turn.problem ? "needsCheck" : active ? "active" : "ended";
  const taskCount = assignmentCount(tasks);
  const requests = !active && run ? requestCount(run.calls) : undefined;
  return <section className="sl-root" aria-label={liveText("title")} onKeyDown={event => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.stopPropagation();
    if (panel.kind !== "files") view({ kind: "files" }); else close();
  }}>
    <div className="sl-page">
      <header className="sl-line">
        <span className="sl-hero"><RoundedIcon name="activity" size={28} /></span>
        <div className="sl-fill">
          <h2 title={title}>{title}</h2>
          <div className="sl-line sl-muted">
            <span>{turn?.waiting && !turn.question ? uiText("squad.pausedRun") : liveText(status)}</span>
            {turn?.strategy && <span>{strategyName(turn.strategy, turn.names.length === 1)}</span>}
            {turn?.coordinator && <span>{uiText("squad.strategy.leader", { name: turn.coordinator })}</span>}
            {run && (active || run.endedAt) && <Duration start={run.startedAt} end={run.endedAt} />}
            {taskCount && <span>{taskCount}</span>}
            {requests !== undefined && <span title={liveText("requestHint")}>{liveText("requests", { count: requests })}</span>}
            {workspace && <button title={workspace.path} className="sl-folder"
              onClick={() => void window.electronAPI.squad.openWorkspace(workspace.key).catch(() => toast(uiText("squad.issue.workspace")))}>
              <RoundedIcon name="folder" size={14} />{workspace.name}</button>}
          </div>
        </div>
        <div className="sl-line">
          {active && !turn.question && <button className="sl-button" disabled={action.busy}
            onClick={() => steer(turn.waiting ? uiText("squad.resumeRun") : liveText("pause"))}>
            {turn.waiting ? uiText("squad.resumeRun") : liveText("pause")}</button>}
          <button className="sl-button" aria-label={liveText("monitor")} title={liveText("monitor")}
            onClick={() => void window.electronAPI.squad.openMonitor().catch(() => toast(uiText("squad.failed")))}>
            <RoundedIcon name="pin" /></button>
          <button ref={back} className="sl-button" onClick={() => close()}><RoundedIcon name="chat" />{liveText("back")}</button>
        </div>
      </header>
      <LiveStages stages={stages} active={active} selected={stage?.id}
        onSelect={id => view({ kind: "stage", id })} />
      {action.error && <p role="alert">{action.error}</p>}
      {failed?.error && <Failure error={failed.error} retry={failed.retry} />}
      {turn?.question && <LiveQuestion turn={turn} draft={questionDraft} />}
      {!turn && <p className="sl-muted">{liveText("empty")}</p>}
      {turn?.problem && <div className="sl-notice" role="status">{uiText("squad.issue." + turn.problem)}</div>}
      <LiveComparison delivered={delivered} events={events} />
      <div className="sl-layout">
        <div className="sl-left">
          <div className="sl-line"><h3 className="sl-fill">{liveText("team")} <small>{people.length}</small></h3>
            <div className="sl-switch">
              <button aria-pressed={!flow} onClick={() => setFlow(false)}><RoundedIcon name="squad" />{liveText("members")}</button>
              <button aria-pressed={flow} onClick={() => setFlow(true)}><RoundedIcon name="branch" />{liveText("deps")}</button>
            </div>
          </div>
          {flow ? <div className="sl-flow">
            {!tasks.length && <small>{liveText("noDeps")}</small>}
            {tasks.map(task => <div className="sl-task" key={task.id}>
              <div className="sl-line">
                {task.after.map(name => <button className="sl-link" key={name} onClick={() => member(name)}>{name}</button>)}
                <RoundedIcon name={task.after.length ? "branch" : "activity"} />
                <button className="sl-link" onClick={() => member(task.name)}>{task.name}</button>
                <span className="sl-fill" />
                {task.readonly && <small>{liveText("readOnly")}</small>}<small>{assignmentLabel(task, tasks)}</small>
              </div>
              {task.task}
              {task.reason && !task.resolvedBy && <small className="sl-reason">{uiText("squad.taskReason." + task.reason)}</small>}
              {task.retryOf && <small>{liveText("retries", { name: tasks.find(item => item.id === task.retryOf)?.name })}</small>}
              {task.evidence && <small>{uiText("squad.strategy.evidence", { ...task.evidence })}</small>}
            </div>)}
          </div> : <div className="sl-people">
            {people.map(p => <article className="sl-card" data-selected={selected && selected.name === p.name} key={p.name}>
              <button className="sl-person" onClick={() => member(p.name)}>
                <span className="sl-line">
                  {p.display && <ProviderMark icon={p.display.icon} />}
                  <span className="sl-fill"><strong>{p.name}</strong><small title={p.display?.label}>
                    {p.display?.provider}{p.member?.focus && " · " + uiText("squad.focus." + p.member.focus)}
                  </small></span>
                  <span className="sl-state" data-tone={p.state.tone}>{p.state.label}</span>
                </span>
                <span className="sl-clamp">{p.state.text && liveExcerpt(p.state.text, 250)}</span>
              </button>
              {p.file && <button className="sl-file" onClick={() => file(p.file!)}>
                <RoundedIcon name="file" size={14} /><code className="sl-fill truncate">{p.file.action?.path}</code>
                <small>{fileState(p.file)}</small></button>}
            </article>)}
          </div>}
          <div className="sl-line sl-border"><h3 className="sl-fill">{liveText("recent")}</h3>
            <button className="sl-link" onClick={() => view({ kind: "summary" })}>{liveText("summary")}</button>
            <button className="sl-link" onClick={() => view({ kind: "timeline" })}>{liveText("timeline")}</button></div>
          {timeline(events.slice(0, 4))}
          <DeliveredFiles messages={delivered} />
        </div>
        <aside className="sl-rail" ref={rail} tabIndex={-1}>
          <div className="sl-line sl-rail-title">
            {panel.kind !== "files" && <button className="sl-link" aria-label={liveText("files")} title={liveText("files")} onClick={() => view({ kind: "files" })}>
              <RoundedIcon name="back" /></button>}
            <h3 className="sl-fill">{liveText(stage ? "stage" : panel.kind)}</h3>
            <RoundedIcon name={!stage && panel.kind === "files" ? "document" : "activity"} />
          </div>
          {stage && <StageDetail stage={stage} previews={preview.value ?? []} active={active} member={member} />}
          {panel.kind === "files" && !stage && <>
            {turn?.strategy === "review" && checks.total > 0 && <div className="sl-checks" data-pending={!!checks.pending.length || undefined}>
              <span>{uiText("squad.strategy.checkCount", { read: checks.read, total: checks.total })}</span>
              {!!checks.pending.length && <details>
                <summary>{uiText("squad.strategy.pendingFiles")}</summary>
                {checks.pending.map(path => <code key={path}>{path}</code>)}
              </details>}
            </div>}
            <FileRows events={events} select={file} />
          </>}
          {panel.kind === "detail" && (focused ? <FileDetail key={focused.key} event={focused} select={file} member={member}
            related={events.filter(e => e.action?.path === focused.action?.path)} /> : <small>{liveText("noFiles")}</small>)}
          {selected && <div className="sl-detail">
            <strong>{selected.name}</strong><small>{selected.display?.label}</small>
            {selected.work.map(job => <div key={job.id}>
              <small>{assignmentLabel(job, tasks)} {job.after.length > 0 && liveText("after", { names: job.after.join(" · ") })}</small>{job.task}</div>)}
            {members.some(m => m.name === selected.name && m.route === selected.member?.route) &&
              <button className="sl-button" onClick={() => close(selected.name)}>
              <RoundedIcon name="chat" />{liveText("ask")}</button>}
            {timeline(selected.mine)}
          </div>}
          {panel.kind === "timeline" && <>
            <div className="sl-line">{people.map(p => <button className="sl-button" key={p.name} aria-pressed={filter === p.name}
              onClick={() => setFilter(filter === p.name ? "" : p.name)}>{p.name}</button>)}</div>
            {timeline(events.filter(e => !filter || e.name === filter))}
          </>}
          {panel.kind === "summary" && <div className="sl-detail">
            {turn && <small>{liveText("tokens")} · {turn.spent.estimated ? liveText("usagePending") :
              turn.spent.tokens.toLocaleString() + " tokens"}</small>}
            {!!tasks.length && <b>{taskCount}</b>}
            {!events.some(e => e.action?.state === "ok" && ["edit", "write"].includes(e.action.tool)) && <small>{liveText("noWrites")}</small>}
            {events.some(e => e.failure || e.interrupted) && <><b>{liveText("alerts")}</b>{timeline(events.filter(e => e.failure || e.interrupted))}</>}
            <b>{liveText("decisions")}</b>
            {!decisions.length && <small>{liveText("noEvents")}</small>}
            {decisions.map(e => <div key={e.key}><small>{e.name} · {uiText("squad.phase." + e.phase)}</small>
              <SquadText text={e.text} /></div>)}
          </div>}
        </aside>
      </div>
    </div>
  </section>;
}
