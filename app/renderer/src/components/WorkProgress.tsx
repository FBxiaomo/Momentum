import { useContext } from "react";
import { ToolIcon } from "./ChatBlocks";
import { ThinkingIcon } from "./ThinkingIcon";
import { WorkAnswers, WorkView } from "./chat-work-context";
import { uiText, useUiLocale } from "../lib/i18n";
import { useStatusStore } from "../stores/status-store";
import { useSettingsStore } from "../stores/settings-store";
import type { StreamEntry } from "./StreamPanel";
import { toolActivity } from "./tool-activity";
import { workCommandAction, type WorkStep, workLivePhase, workQuestions, workSteps, type WorkPhase } from "./work-chat-presentation";
import "./work-progress.css";
import "./status-text-sweep.css";

const stepStatus = {
  running: "ui.ChatBlocks.running", failed: "ui.ChatBlocks.failed", done: "common.done",
  cancelled: "workChat.stopped", unfinished: "ui.ChatBlocks.incomplete",
} as const;

function stepLabel(step: WorkStep): string {
  if (step.kind !== "tool") return uiText(step.kind === "thinking" ? "ui.ToolActivity.thinking" : step.kind === "error" ? "workChat.error" : "ui.ToolActivity.notice");
  return [toolActivity(step.name, {}, step.state).label, step.target].filter(Boolean).join(" ");
}

export function WorkProcess({ entries, active, interrupted }: {
  entries: StreamEntry[]; active?: boolean; interrupted?: boolean;
}) {
  const steps = workSteps(entries, active, interrupted);
  if (!steps.length) return null;
  const phase = steps.some(step => step.state === "failed") ? "error" : steps.some(step => step.state === "running") ? "acting"
    : interrupted ? "stopped" : "done";
  return <WorkProgress phase={phase} activities={steps} />;
}

export function WorkProgress({ phase, live = false, activities }: { phase: WorkPhase; live?: boolean; activities?: WorkStep[] }) {
  useUiLocale();
  const presentation = useContext(WorkView);
  const sweep = useSettingsStore(s => s.statusTextStyle === "shimmer") && phase === "thinking";
  const current = activities?.find(step => step.state === "running")
    ?? activities?.find(step => step.state === "failed") ?? activities?.at(-1);
  const showStep = current && (!live || phase === "acting");
  const description = showStep && current.kind === "tool" && current.state === "running"
    ? [toolActivity(current.name, {}, current.state).text, current.target].filter(Boolean).join(" ")
    : showStep ? stepLabel(current) : uiText("workChat." + phase);
  const label = <>
    {showStep && current.kind === "tool" && <ToolIcon name={toolActivity(current.name, {}, current.state).icon} />}
    {showStep && current.kind === "thinking" && <ThinkingIcon className="shrink-0" />}
    <span className={sweep ? "status-text-sweep" : "truncate"} role={live ? "status" : undefined}>{description}</span>
  </>;
  const state = showStep && !live && <span className="shrink-0 work-step-state">{uiText(stepStatus[phase === "error" ? "failed" : current.state])}</span>;
  // 单一动作的摘要已经给出全部信息，不再提供只会重复这一行的展开入口。
  if (!activities?.length || (activities.length === 1 && current?.state !== "failed")) {
    return <div className="work-chat-progress" data-work-phase={phase} data-step-state={current?.state}>{label}{state}</div>;
  }
  return <details className="work-chat-disclosure">
    <summary className="work-chat-progress" data-work-phase={phase} onClick={presentation?.onInspect}>
      {label}
      {activities.length > 1 && <span className="shrink-0 tabular-nums">{uiText("workChat.stepCount", { count: activities.length })}</span>}
      {state}
      <span className="work-chat-step-chevron" aria-hidden="true" />
    </summary>
    <ol className="work-chat-steps">
      {activities.map(step => <li key={step.key} data-step-state={step.state}>
        {activities.length === 1 && step.state === "failed" ? uiText("workChat.inspectFailure")
          : stepLabel(step) + " · " + uiText(stepStatus[step.state])}
      </li>)}
    </ol>
  </details>;
}
export function WorkLiveProgress({ sid, busy, waiting, settledPhase, hasLiveReply, activities }: { activities?: WorkStep[]; sid: string; busy: boolean; waiting: boolean; settledPhase?: WorkPhase; hasLiveReply?: boolean }) {
  const phase = useStatusStore(s => workLivePhase(s.bySession[sid]?.signals ?? [], busy, waiting, settledPhase, hasLiveReply));
  const hasTool = activities?.some(step => step.kind === "tool" && step.state === "running");
  const visible = hasTool && (phase === "thinking" || phase === "replying") ? "acting" : phase;
  return visible ? <WorkProgress phase={visible} live activities={activities} /> : null;
}
export function WorkQuestions({entries,results}:{entries:readonly StreamEntry[]|undefined; results?:ReadonlyMap<string,string>}) {
  const answers = useContext(WorkAnswers);
  return <>{workQuestions(entries,results ?? answers).map((q,i)=><div className="work-chat-decision" key={i}>
    <p>{q.q}</p>{q.options.length>0 && <ul>{q.options.map((o,j)=><li key={j}>{o}</li>)}</ul>}{q.answer && <p>{q.answer}</p>}
  </div>)}</>;
}
export function WorkHumanAction({ text, active = false }: { text?: string; active?: boolean }) {
  useUiLocale();
  const action = active ? workCommandAction(text) : undefined;
  return <div className="work-chat-decision work-chat-command-action">
    <p role={active ? "status" : undefined}>{uiText(active ? (action ? "workChat.humanActionReady" : "workChat.humanAction") : "workChat.humanActionHistory")}</p>
    {action?.kind === "prompt" && <p>{action.hint}</p>}
    {action?.kind === "link" && <p>
      <a href={action.url.href} target="_blank" rel="noopener noreferrer">
        {uiText(action.possible ? "workChat.possibleAuthorization" : "workChat.authorize")} · {action.url.host}
      </a>
    </p>}
  </div>;
}
