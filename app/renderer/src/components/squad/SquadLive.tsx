import { useEffect, useMemo, useRef, useState } from "react";
import type { SquadMessage } from "@shared/squad";
import type { GroupMember, GroupWorkspace, SquadTurn } from "@shared/squad-team";
import { uiText, useUiLocale } from "../../lib/i18n";
import { modelDisplay } from "../../lib/provider-brands";
import { useSettingsStore } from "../../stores/settings-store";
import { ProviderMark } from "../ui/ProviderLogo";
import { RoundedIcon } from "../ui/RoundedIcon";
import { toast } from "../ui/Toast";
import type { GroupChoice } from "./group-members";
import { GroupFiles } from "./GroupFiles";
import { LiveComparison } from "./LiveComparison";
import { LiveQuestion } from "./LiveQuestion";
import { FileDetail, FileRows } from "./LiveFiles";
import { eventsFor, fileState, liveText, memberState, type LiveEvent } from "./live-model";
import { Failure, SquadText } from "./Parts";
import { useSquadAction, useSquadQuery } from "./state";
import "./live.css";

interface LiveProps {
  turn?: SquadTurn;
  items: SquadMessage[];
  members: GroupMember[];
  choices: GroupChoice[];
  workspace?: GroupWorkspace;
  close: (name?: string, sequence?: number) => void;
}
type Panel = { kind: "files" | "timeline" | "summary" } | { kind: "member"; name: string } | { kind: "detail"; key: string };

function Duration({ start, end }: { start: number; end?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (end) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [end]);
  const elapsed = Math.max(0, Math.floor(((end ?? now) - start) / 1000));
  return <span className="sl-duration">{liveText(end ? "duration" : "runningTime")} {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}</span>;
}

export function SquadLive({ turn, members, workspace, close, items, choices }: LiveProps) {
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
  const preview = useSquadQuery(active ? "preview:" + turn.id : undefined, api => api.preview(turn!.id),
    change => change.kind === "message" || change.kind === "preview" && change.id === turn?.id);
  const events = useMemo(() => eventsFor(run, preview.value ?? [], active), [run, preview.value, active]);
  const tasks = turn?.tasks ?? run?.tasks ?? [];
  const completed = tasks.filter(task => task.status === "done").length;
  const question = items.find(item => item.id === turn?.id);
  const delivered = items.filter(item => turn && item.groupRunId === turn.id && item.files?.length);
  const people = (turn?.names ?? members.map(m => m.name)).map(name => {
    const member = (run?.team.members ?? members).find(m => m.name === name);
    const display = member && (choices.find(item => item.route === member.route)?.display ?? modelDisplay(providers, member));
    const current = preview.value?.find(item => item.name === name);
    const mine = events.filter(e => e.name === name);
    const work = tasks.filter(task => task.name === name);
    const state = memberState(name, turn, current, work, mine);
    return { name, display, mine, state, work, file: mine.find(e => e.action?.path) };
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
  const decisions = events.filter(e => e.phase && ["plan", "review", "final"].includes(e.phase));
  const timeline = (rows: LiveEvent[]) => <div className="sl-timeline">
    {!rows.length && <small>{liveText("noEvents")}</small>}
    {rows.map(e => {
      const source = items.find(item => item.id === e.callId)?.sequence;
      return <button className="sl-event" key={e.key} data-failed={e.failure || e.interrupted || undefined}
        onClick={() => e.action?.path ? file(e) : source !== undefined ? close(undefined, source) : member(e.name)}>
        <small>{e.time ? new Date(e.time).toLocaleTimeString([], { hour12: false }) : "–"}</small>
        <b>{e.name}</b>
        <span>{e.action && (e.interrupted ? uiText("squad.tool.interrupted") : uiText("squad.tool." + e.action.state)) + " · "}
          {e.phase && uiText("squad.phase." + e.phase) + " · "}{e.text.slice(0, 180)}</span>
      </button>;
    })}
  </div>;
  const title = question?.text || workspace?.name || liveText("title");
  const status = !turn ? "idle" : turn.question ? "select" : turn.problem ? "needsCheck" : active ? "active" : "ended";
  const taskCount = !!tasks.length && liveText("count", { done: completed, total: tasks.length });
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
            {run && (active || run.endedAt) && <Duration start={run.startedAt} end={run.endedAt} />}
            {taskCount && <span>{taskCount}</span>}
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
      {action.error && <p role="alert">{action.error}</p>}
      {failed?.error && <Failure error={failed.error} retry={failed.retry} />}
      {turn?.question && <LiveQuestion turn={turn} />}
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
                {task.readonly && <small>{liveText("readOnly")}</small>}<small>{liveText(task.status)}</small>
              </div>
              {task.task}
            </div>)}
          </div> : <div className="sl-people">
            {people.map(p => <article className="sl-card" data-selected={selected && selected.name === p.name} key={p.name}>
              <button className="sl-person" onClick={() => member(p.name)}>
                <span className="sl-line">
                  {p.display && <ProviderMark icon={p.display.icon} />}
                  <span className="sl-fill"><strong>{p.name}</strong><small title={p.display?.label}>{p.display?.provider}</small></span>
                  <span className="sl-state" data-tone={p.state.tone}>{p.state.label}</span>
                </span>
                <span className="sl-clamp">{p.state.text?.slice(0, 250)}</span>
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
          {delivered.map(item => <GroupFiles key={item.id} messageId={item.id} files={item.files} />)}
        </div>
        <aside className="sl-rail" ref={rail} tabIndex={-1}>
          <div className="sl-line sl-rail-title">
            {panel.kind !== "files" && <button className="sl-link" aria-label={liveText("files")} title={liveText("files")} onClick={() => view({ kind: "files" })}>
              <RoundedIcon name="back" /></button>}
            <h3 className="sl-fill">{liveText(panel.kind)}</h3><RoundedIcon name={panel.kind === "files" ? "document" : "activity"} />
          </div>
          {panel.kind === "files" && <FileRows events={events} select={file} />}
          {panel.kind === "detail" && (focused ? <FileDetail key={focused.key} event={focused} select={file} member={member}
            related={events.filter(e => e.action?.path === focused.action?.path)} /> : <small>{liveText("noFiles")}</small>)}
          {selected && <div className="sl-detail">
            <strong>{selected.name}</strong><small>{selected.display?.label}</small>
            {selected.work.map(job => <div key={job.id}>
              <small>{liveText(job.status)} {job.after.length > 0 && liveText("after", { names: job.after.join(" · ") })}</small>{job.task}</div>)}
            {members.some(m => m.name === selected.name) && <button className="sl-button" onClick={() => close(selected.name)}>
              <RoundedIcon name="chat" />{liveText("ask")}</button>}
            {timeline(selected.mine)}
          </div>}
          {panel.kind === "timeline" && <>
            <div className="sl-line">{people.map(p => <button className="sl-button" key={p.name} aria-pressed={filter === p.name}
              onClick={() => setFilter(filter === p.name ? "" : p.name)}>{p.name}</button>)}</div>
            {timeline(events.filter(e => !filter || e.name === filter))}
          </>}
          {panel.kind === "summary" && <div className="sl-detail">
            {turn && <small>{liveText("tokens")} · {turn.spent.tokens.toLocaleString()} tokens</small>}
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
