import { useEffect, useState } from "react";
import type { SquadTurn } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";
import { RoundedIcon } from "../ui/RoundedIcon";
import { strategyName } from "./GroupStrategyBar";
import { assignmentCount, liveText } from "./live-model";
import { useSquadAction } from "./state";

export function Duration({ start, end }: { start: number; end?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (end !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [end]);
  const seconds = Math.max(0, Math.floor(((end ?? now) - start) / 1000));
  return <span className="sl-duration">{liveText(end !== undefined ? "duration" : "runningTime")} {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>;
}

function progressLabel(turn: SquadTurn) {
  if (turn.question) return turn.question.from + " · " + liveText("select");
  if (turn.waiting) return uiText("squad.pausedRun");
  const active = turn.active ?? [];
  const people = active.map(person => person.name);
  if (people.length > 1) return uiText("squad.strategy.parallel", { names: people.join(" · ") });
  const current = active[0];
  if (current) {
    const task = (current.phase === "execute" || current.phase === "inspect") &&
      turn.tasks?.find(task => task.name === current.name && task.status === "running");
    return current.name + " · " + (task ? task.task : current.phase ? uiText("squad.phase." + current.phase) : liveText("thinking"));
  }
  return uiText("squad.replying", { names: turn.names.join(" · ") });
}

// 只订阅阶段变化，逐字增量仍只重绘聊天末尾。
export function GroupProgress({ turn, open }: { turn: SquadTurn; open: () => void }) {
  const action = useSquadAction();
  const label = progressLabel(turn);
  const summary = assignmentCount(turn.tasks ?? []);
  function pause() {
    void action.commit({ kind: "interject", delivery: "steer", runId: turn.id, audience: turn.names,
      id: crypto.randomUUID(), text: turn.waiting ? uiText("squad.resumeRun") : liveText("pause") });
  }
  return <div className="group-progress" data-waiting={turn.waiting || undefined}>
    <button type="button" className="group-progress-open" title={label} onClick={open}>
      <RoundedIcon name={turn.waiting ? "clock" : "activity"} size={16} />
      <span className="truncate" role="status">{label}</span>
      {summary && <small>{summary}</small>}
      {!!turn.queued && <small>{uiText("squad.strategy.queued", { count: turn.queued })}</small>}
      {turn.startedAt && <Duration start={turn.startedAt} />}
      <b>{liveText("title")}</b>
    </button>
    {!turn.question && <button type="button" className="group-pause" disabled={action.busy} onClick={pause}>
      {turn.waiting ? uiText("squad.resumeRun") : liveText("pause")}
    </button>}
    {!!action.error && <span role="alert">{action.error}</span>}
  </div>;
}

export function RoundSummary({ turn, collapsed, canFold, toggle, open }: {
  turn: SquadTurn; collapsed: boolean; canFold: boolean; toggle: () => void; open: () => void;
}) {
  const summary = assignmentCount(turn.tasks ?? []);
  const strategy = turn.strategy && strategyName(turn.strategy, turn.names.length === 1);
  return <div className="group-round-summary" data-needs-check={!!turn.problem || undefined}>
    <button type="button" className="group-round-open" title={uiText("squad.strategy.summary")} onClick={open}>
      <RoundedIcon name={turn.problem ? "issue" : "activity"} size={15} />
      <b>{strategy ?? liveText("title")}</b>
      {turn.names.length > 1 && <span>{uiText("squad.shortCount", { count: turn.names.length })}</span>}
      {turn.startedAt && turn.endedAt && <Duration start={turn.startedAt} end={turn.endedAt} />}
      {summary && <span>{summary}</span>}
      {turn.problem && <span>{liveText("needsCheck")}</span>}
    </button>
    {canFold && <button type="button" aria-expanded={!collapsed} onClick={toggle} className="group-round-fold">
      {uiText(collapsed ? "squad.strategy.expand" : "squad.strategy.fold")}
      <RoundedIcon name="fold" size={14} />
    </button>}
  </div>;
}
