import type { ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";
import { workFinal, workSettled, type WorkPhase } from "./work-chat-presentation";

type Timing = {first:number;active:boolean};
type RunningShell = {sessionId?:string;command:string;startedAt:number;status:"running"|"stopping"};

function findLastMessage(messages:readonly ChatMessage[], match:(message:ChatMessage)=>boolean):number {
  for(let i=messages.length-1;i>=0;i--){const message=messages[i];if(message && match(message)) return i;}
  return -1;
}

export function workTurnStatus(
  messages: readonly ChatMessage[],
  timings: ReadonlyMap<number,Timing>,
  finals: ReadonlyMap<number,readonly StreamEntry[]>,
  legacy?: ReadonlyMap<number,readonly StreamEntry[]>,
) {
  const phases=new Map<number,WorkPhase>(), answered=new Set<number>();
  const latestStart=findLastMessage(messages,m=>m.role==="user"&&(!m.customType||m.details?.startsExecution===true));
  let latestSettled:WorkPhase|undefined;
  let latestIndex=latestStart;
  for (const [index,timing] of timings) {
    const message=messages[index];
    if (!message || timing.active) continue;
    if (workFinal(message.entries,finals.get(index)??legacy?.get(index)).length) answered.add(timing.first);
    const phase=workSettled(message);
    if (!phase) continue;
    phases.set(timing.first,phase);
    if (index>latestIndex) { latestIndex=index; latestSettled=phase; }
  }
  for (const first of answered) if (phases.get(first)==="done") phases.delete(first);
  return {rows:phases,latestSettled};
}

/** A recorded command prompt is actionable only while that exact command is still active in this session. */
export function activeWorkHumanActions(messages:readonly ChatMessage[], shells:readonly RunningShell[], sid:string) {
  const checked=new Set<number>();
  for(const shell of shells) {
    if(shell.sessionId!==sid || shell.status!=="running" || /[\r\n]/.test(shell.command)) continue;
    const index=findLastMessage(messages,message =>
      message.customType==="system_message" && message.details?.kind==="human-action" &&
      (message.piTs??message.timestamp)>=shell.startedAt &&
      /^命令: (.*)$/m.exec(message.text??"")?.[1]===shell.command);
    if(index>=0) checked.add(index);
  }
  return checked;
}
