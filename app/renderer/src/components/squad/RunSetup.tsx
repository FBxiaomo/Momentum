import { useState } from "react";
import type { SquadTask } from "@shared/squad";
import type { SquadHistory, SquadRole, SquadTeam } from "@shared/squad-team";
import type { SquadMaterial, SquadOptions, SquadRecommendation } from "@shared/squad-routing";
import { uiText } from "../../lib/i18n";
import { RoundedIcon } from "../ui/RoundedIcon";
import { cost } from "./Parts";
import { MemberAvatar } from "./TeamDialog";
import { squadError, useSquadAction, useSquadQuery } from "./state";

function label(team: SquadTeam, roles: SquadRole[]) {
  return team.members.filter(item => roles.includes(item.role)).map(item => item.name).join(" + ");
}
function Metrics({ recommendation, team, apply, disabled }: {
  recommendation: SquadRecommendation; team: SquadTeam;
  apply: (roles: SquadRole[], method: SquadOptions["method"]) => void; disabled: boolean;
}) {
  const { profile, metrics, minimum, suggested, auto, alternatives } = recommendation;
  const pool = team.members.map(item => item.role).filter(role => alternatives?.some(group => group.includes(role)));
  const title = uiText("squad.type." + profile.type) + " · L" + profile.level;
  return <details className="sq-fold sq-stats">
    <summary>{uiText("squad.suggestion")}<span>{title}</span></summary>
    <div className="sq-line">
      <span className="sq-grow">{label(team, suggested)}</span>
      <button type="button" className="settings-action settings-action--compact" disabled={disabled}
        onClick={() => apply(suggested, "suggested")}>{uiText("squad.useSuggestion")}</button>
    </div>
    <p className="sq-note">{uiText("squad.suggestExplain")}</p>
    {metrics.length > 0 && <>
      {metrics.map(metric => <div className="sq-stat" key={metric.key}>
        <strong>{metric.members.join(" + ")}</strong>
        <div className="sq-stat-grid">
          <div><span>{uiText("squad.attempts")}</span><strong>{metric.attempts}</strong></div>
          <div><span>{uiText("squad.passed")}</span><strong>{metric.passed}</strong></div>
          <div><span>{uiText("squad.acceptedCount")}</span><strong>{metric.accepted}</strong></div>
          <div><span>{uiText("squad.avgTime")}</span><strong>{(metric.elapsed / metric.attempts / 1000).toFixed(1)} s</strong></div>
        </div>
        <div className="sq-note">{cost(metric.spend)}</div>
        {metric.accepted > 0 && !metric.spend.unknown && <div className="sq-note">
          {uiText("squad.perAccepted", { amount: (metric.spend.usd / metric.accepted).toFixed(4) })}</div>}
        <div className="sq-note">{uiText("squad.moreStats", { first: metric.firstPass, failed: metric.failures,
          revised: metric.revised, decisions: metric.interventions })}</div>
      </div>)}
      <p className="sq-note">{uiText("squad.metricScope")}</p>
    </>}
    <div className="sq-line sq-auto">
      <span className="sq-note sq-grow">{uiText(auto ? "squad.autoReady" : "squad.autoWait", { minimum })}</span>
      <button type="button" className="settings-action settings-action--compact" disabled={!auto || disabled}
        onClick={() => { if (auto) apply(auto, "auto"); }}>{uiText("squad.auto")}</button>
    </div>
    {alternatives && <div className="sq-line sq-auto">
      <span className="sq-note sq-grow">{uiText("squad.adaptiveHelp", {
        choices: alternatives.map(group => label(team, group)).join(" / "),
      })}</span>
      <button type="button" className="settings-action settings-action--compact" disabled={disabled}
        onClick={() => apply(pool, "adaptive")}>{uiText("squad.method.adaptive")}</button>
    </div>}
  </details>;
}

function SharedData({ task, roles, team, materials, history }: {
  task: SquadTask; roles: SquadRole[]; team: SquadTeam; materials: SquadMaterial[]; history: SquadHistory;
}) {
  const [active, setActive] = useState(false);
  const last = task.changes.at(-1);
  const reference = useSquadQuery(active && last?.reference ? "share:" + task.id + ":" + task.revision : undefined,
    api => api.revisions(task.id, 0), () => false);
  return <details className="sq-fold sq-sharing" onToggle={event => setActive(event.currentTarget.open)}>
    <summary>{uiText("squad.sharePreview")}<span>{uiText("squad.recipientsCount", { count: roles.length })}</span></summary>
    {active && <>
      {team.members.filter(member => roles.includes(member.role)).map(member => {
        const spent = history.byRole[member.role];
        const budget = member.budget;
        return <div key={member.role} className="sq-sharing-row">
          <strong>{member.name} · {member.provider} / {member.model}</strong>
          <div className="sq-meta">{(spent?.tokens ?? 0).toLocaleString()} / {budget.tokens.toLocaleString()} tokens
            {budget.usd !== null && " · " + (spent?.unknown ? uiText("squad.noPrice") :
              "$" + (spent?.usd ?? 0).toFixed(4)) + " / $" + budget.usd}</div>
        </div>;
      })}
      <p className="sq-note">{uiText("squad.shareBoundary")}</p>
      <div className="sq-source">
        <strong>{uiText("squad.brief")}</strong><p>{task.brief}</p>
        {task.criteria && <><strong>{uiText("squad.criteriaShort")}</strong><p>{task.criteria}</p></>}
        {task.changes.map(change => <div key={change.revision}>
          <strong>v{change.revision} · {uiText("squad.scope." + change.scope)}</strong>
          {change.question && <p>{change.question.text}</p>}<p>{change.note}</p>
        </div>)}
        {materials.map(file => <p key={file.id}>{file.name} · {file.sha256}</p>)}
        {last?.reference && <><strong>{uiText("squad.includePrevious")}</strong>
          <p>{reference.value?.items[0]?.previous ?? reference.error ?? uiText("squad.loading")}</p></>}
      </div>
    </>}
  </details>;
}

function Materials({ task, items, select }: { task: SquadTask; items: SquadMaterial[]; select: (items: SquadMaterial[]) => void }) {
  const [waiting, setWaiting] = useState(false);
  const [failure, setFailure] = useState("");
  async function choose() {
    setWaiting(true); setFailure("");
    try {
      const picked = await window.electronAPI.squad.pickMaterials(task.id);
      if (picked.length) select(picked);
    } catch (reason) { setFailure(squadError(reason)); }
    finally { setWaiting(false); }
  }
  return <section className="sq-materials">
    <div className="sq-line"><button type="button" className="sq-link" onClick={() => void choose()} disabled={waiting}>
      <RoundedIcon name="add" size={14} />{uiText(items.length ? "squad.replaceFiles" : "squad.addFiles")}</button>
      <span className="sq-note sq-grow">{uiText("squad.materialLimit")}</span>
    </div>
    {items.map(item => <div key={item.id} className="sq-line sq-align-top">
      <details className="sq-fold sq-grow">
        <summary>{item.name}<span>{item.bytes.toLocaleString()} B</span></summary>
        <pre className="sq-source">{item.text}</pre>
      </details>
      <button type="button" className="sq-link" aria-label={uiText("squad.removeFile", { name: item.name })}
        onClick={() => select(items.filter(file => file.id !== item.id))}><RoundedIcon name="close" size={14} /></button>
    </div>)}
    {failure && <p role="alert">{failure}</p>}
  </section>;
}

export function RunSetup({ task, team, version, history, configure }: {
  task: SquadTask; team: SquadTeam; version: string; history: SquadHistory; configure: () => void;
}) {
  const action = useSquadAction();
  const last = task.changes.at(-1);
  const retained = Object.keys(last?.kept ?? {}) as SquadRole[];
  const locked = last?.scope === "review";
  const previous = task.reusable.roles ?? [];
  const initial = team.members.filter((member, index) =>
    index === 0 || retained.includes(member.role) || !locked && (previous.length ? previous.includes(member.role) : index === 1))
    .map(member => member.role);
  const [roles, setRoles] = useState<SquadRole[]>(initial);
  const [method, setMethod] = useState<SquadOptions["method"]>("manual");
  const [materials, setMaterials] = useState<SquadMaterial[]>([]);
  const [mlin, setMlin] = useState(false);
  const [wechat, setWechat] = useState<string>();
  const [advanced, setAdvanced] = useState(false);
  const insights = useSquadQuery("recommend:" + task.id + ":" + version + ":" + task.revision, api => api.recommend(task.id),
    event => event.kind === "task" && event.id === task.id);
  const channels = useSquadQuery(advanced ? "channels" : undefined, api => api.channels(), () => false);
  const destination = channels.value?.wechat;
  const solo = roles.length === 1;
  const incompatible = retained.some(role => !roles.includes(role)) || !!last?.planId &&
    (solo || !locked && roles.length === retained.length + 1);
  const current = history.runs[0];
  const running = current?.status === "running" || task.activity === "running";
  const enabled = task.linked && !running && !task.question && !action.busy && !incompatible && (!wechat || wechat === destination?.key);
  const choose = (next: SquadRole[], method: SquadOptions["method"]) => { setRoles(next); setMethod(method); };
  const start = () => {
    if (!enabled) return;
    void action.commit({ kind: "start", id: task.id, revision: task.revision, runId: crypto.randomUUID(), version,
      options: { method, roles, mlin, wechat, materialIds: materials.map(file => file.id) } });
  };
  return <section className="sq-run-setup">
    <div className="sq-line">
      <strong className="sq-grow">{uiText("squad.executeTitle")}</strong>
      {!running && method !== "manual" && <span className="sq-step">{uiText("squad.method." + method)}</span>}
      {!running && <button className="sq-link" type="button" onClick={configure}>
        <RoundedIcon name="settings" size={14} />{uiText("squad.configure")}</button>}
    </div>
    <div className="sq-roster">
      {(running && current ? current.team.members.filter(member => current.roles.includes(member.role)) : team.members).map(member => {
        const on = running || roles.includes(member.role);
        const fixed = running || locked || member.role === "lead" || retained.includes(member.role);
        return <button type="button" className="sq-picker" key={member.role} aria-pressed={on} disabled={fixed}
          title={member.provider + " / " + member.model} onClick={() =>
            choose(team.members.filter(item => item.role === member.role ? !on : roles.includes(item.role)).map(item => item.role), "manual")}>
          <MemberAvatar role={member.role} />
          <span className="sq-grow"><strong>{member.name}</strong>
            {retained.includes(member.role) && <span className="sq-step"> · {uiText("squad.kept")}</span>}
            <span className="sq-meta">{member.provider} / {member.model}</span>
          </span>
          {on && <RoundedIcon name="check" size={14} />}
        </button>;
      })}
    </div>
    {!running && <>
      <p className="sq-note">{uiText(solo ? "squad.executeSolo" : method === "adaptive" ? "squad.executeAdaptive" : "squad.executeHelp")}</p>
      {team.members.length < 2 && <p className="sq-note">{uiText("squad.needTeam")}</p>}
      {incompatible && <p role="alert">{uiText("squad.missingKept")}</p>}
      {task.source.kind === "project" && <Materials task={task} items={materials} select={setMaterials} />}
      <SharedData task={task} team={team} materials={materials} roles={roles} history={history} />
      {insights.value && <Metrics recommendation={insights.value} team={team} apply={choose} disabled={!!last?.planId} />}
      {insights.error && <p role="alert">{insights.error}</p>}
      <details className="sq-fold" onToggle={event => { if (event.currentTarget.open) setAdvanced(true); }}>
        <summary>{uiText("squad.noticeTitle")}<span>{[mlin && "Mlin", wechat && uiText("squad.wechat")].filter(Boolean).join(" · ") || uiText("squad.off")}</span></summary>
        <label className="sq-check"><input type="checkbox" checked={mlin} onChange={event => setMlin(event.target.checked)} />
          {uiText("squad.notifyMlin")}</label>
        <label className="sq-check"><input type="checkbox" disabled={!destination && !wechat} checked={!!wechat}
          onChange={event => setWechat(event.target.checked ? destination?.key : undefined)} />
          {destination ? uiText("squad.notifyWechat", { target: destination.label }) : uiText("squad.noWechat")}</label>
        <span className="sq-note">{uiText("squad.notifyHelp")}</span>
        {channels.error && <p role="alert">{channels.error}</p>}
      </details>
    </>}
    <div className="sq-line sq-execute">
      <div className="sq-grow">
        <span className="sq-meta">{uiText("squad.limit", { tokens: team.budget.tokens.toLocaleString() })}
          {team.budget.usd !== null && " · $" + team.budget.usd}</span>
        {history.spent.tokens > 0 && <div className="sq-meta">{uiText("squad.used")}　{cost(history.spent)}</div>}
      </div>
      {running ? <button type="button" className="settings-action" disabled={action.busy || !task.runId}
        onClick={() => task.runId && void action.commit({ kind: "stop", id: task.runId })}>
        <RoundedIcon name="stop" size={14} />{uiText("squad.pause")}</button> :
        <button type="button" className="settings-action" data-tone="accent" disabled={!enabled} onClick={start}>
          <RoundedIcon name="play" size={15} />{uiText(current?.revision === task.revision ? "squad.restart" : solo ? "squad.startSolo" : "squad.start")}</button>}
    </div>
    {action.error && <p role="alert">{action.error}</p>}
  </section>;
}
