import { useEffect, useRef } from "react";
import type { SquadCall, SquadPreview, SquadRun } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";
import { RoundedIcon } from "../ui/RoundedIcon";
import { liveText } from "./live-model";
import { SquadText } from "./Parts";

export interface LiveStage {
  id: string;
  phase: SquadCall["phase"];
  topic?: string;
  repair: boolean;
  entries: { call: SquadCall; name: string }[];
}

// 按账本实际发生的顺序组织。相邻并发调用合并成一段，复核之后的修正单独保留。
export function stagesFor(run?: SquadRun) {
  const stages: LiveStage[] = [];
  let reviewed = false;
  for (const call of run?.calls ?? []) {
    const name = run?.team.members.find(person => person.role === call.role)?.name;
    if (!name || call.step !== "chat") continue;
    let current = stages.at(-1);
    if (current?.topic !== call.topicId) reviewed = false;
    if (!current || current.phase !== call.phase || current.topic !== call.topicId) {
      current = { id: call.id, phase: call.phase, topic: call.topicId, entries: [], repair: reviewed && call.phase === "execute" };
      stages.push(current);
    }
    current.entries.push({ name, call });
    if (call.phase === "review") reviewed = true;
  }
  return stages;
}

function phaseName(stage: LiveStage) {
  if (stage.repair) return liveText("repair");
  return stage.phase ? uiText("squad.phase." + stage.phase) : uiText("squad.strategy.solo");
}

export function LiveStages({ stages, active, selected, onSelect }: {
  stages: LiveStage[];
  active: boolean;
  selected?: string;
  onSelect: (id: string) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const el = strip.current;
    if (el && follow.current) el.scrollLeft = el.scrollWidth;
  }, [stages.length]);
  if (!stages.length) return null;
  return <div className="sl-stages" role="group" aria-label={liveText("stages")} ref={strip} onScroll={event => {
    const el = event.currentTarget;
    follow.current = el.scrollWidth - el.scrollLeft - el.clientWidth <= 16;
  }}>
    {stages.map(stage => {
      const members = [...new Set(stage.entries.map(entry => entry.name))].join(" · ");
      const running = active && stage.entries.some(({ call }) => !call.endedAt);
      const issue = stage.entries.some(({ call }) => call.problem || call.truncated || call.reason === "interrupted" || !active && !call.endedAt);
      const label = phaseName(stage);
      return <button key={stage.id} type="button" aria-pressed={stage.id === selected}
        data-tone={running ? "active" : issue ? "wait" : undefined} onClick={() => onSelect(stage.id)}
        title={label + " · " + members} aria-label={label + " · " + members}>
        <RoundedIcon name={running ? "activity" : issue ? "issue" : "check"} size={14} />
        <span>{label}</span>
      </button>;
    })}
  </div>;
}

export function StageDetail({ stage, previews, active, member }: {
  stage: LiveStage;
  previews: SquadPreview[];
  active: boolean;
  member: (name: string) => void;
}) {
  return <div className="sl-detail">
    <strong>{phaseName(stage)}</strong>
    {stage.entries.map(({ call, name }) => {
      const preview = previews.find(item => item.id === call.id);
      const text = call.text || preview?.text;
      const status = call.problem ? uiText("squad.issue." + call.problem) : call.truncated ? uiText("squad.partialReply") :
        call.reason === "interrupted" || !active && !call.endedAt ? uiText("squad.tool.interrupted") :
          !call.endedAt ? liveText("running") : undefined;
      return <div key={call.id} className="sl-stage-entry">
        <div className="sl-line">
          <button type="button" className="sl-link" onClick={() => member(name)}>{name}</button>
          {call.endedAt && <small>{((call.endedAt - call.startedAt) / 1000).toLocaleString(undefined,
            { maximumFractionDigits: 1 })} s</small>}
          {call.endedAt && call.usage && !call.usage.estimated &&
            <small>{(call.usage.input + call.usage.output + call.usage.cached).toLocaleString()} tokens</small>}
          {call.endedAt && call.usage?.requests !== undefined &&
            <small title={liveText("requestHint")}>{liveText("requests", { count: call.usage.requests })}</small>}
        </div>
        {status && <small>{status}</small>}
        {text && <SquadText text={text} />}
      </div>;
    })}
  </div>;
}
