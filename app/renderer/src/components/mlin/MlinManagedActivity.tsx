import { MlinProjectCapabilities } from "./MlinProjectCapabilities";
import {useCallback, useEffect, useRef, useState} from "react";
import type {MlinManagedDecision, MlinManagedRun, MlinManagedStatus} from "@shared/mlin-managed-runtime";
import type {MlinSchedule, MlinScheduleKind} from "@shared/mlin";
import {useChatViewMode} from "../../stores/chat-view-mode";
import {uiText} from "../../lib/i18n";

const managedText = (key:string) => uiText("mlin.managed."+key);
function eligibleLegacy(s:MlinSchedule):boolean { return !s.managed && !s.target && !s.notifyWechat; }
function migrationPreview(s:MlinSchedule):string {
  return JSON.stringify([s.id,s.title,s.prompt,s.kind,s.runAt,s.dailyTime,s.intervalMinutes,s.enabled,s.target,s.notifyWechat,s.managed]);
}
function buttons(status:MlinManagedStatus): MlinManagedDecision[] {
  switch(status) {
    case "waiting_approval": return ["approve","reject","pause"];
    case "scheduled": case "approved": return ["pause","reject"];
    case "paused": return ["resume","reject"];
    default: return [];
  }
}
export function PrivateActivityLink() {
  const [error,setError]=useState(false);
  return <div className="my-2"><button type="button" data-mlin-managed-open className="sb-tab" onClick={()=>void window.electronAPI.window.openMlin(true).then(()=>setError(false),()=>setError(true))}>{managedText("open")}</button>{error && <span role="alert">{managedText("openError")}</span>}</div>;
}
export function MlinManagedActivity() {
  const mode=useChatViewMode("code"), [rows,setRows]=useState<MlinManagedRun[]>(), [schedules,setSchedules]=useState<MlinSchedule[]>([]);
  const [error,setError]=useState(false), [note,setNote]=useState(""), [pending,setPending]=useState(false);
  const lock=useRef(false), alive=useRef(true), serial=useRef(0);
  const refresh=useCallback(async()=>{
    const ticket=++serial.current;
    try{
      const api=window.electronAPI.mlin, list=await api.listManagedRuns();
      if(!alive.current || ticket!==serial.current)return;
      setRows(list);setError(false);
    } catch {if(alive.current && ticket===serial.current){setError(true);setRows(undefined);}}
  },[]);
  const readSchedules=useCallback(async()=>{
    try {const s=await window.electronAPI.mlin.getStatus();if(alive.current)setSchedules(s.config.schedules.filter(x=>x.managed || eligibleLegacy(x)));}
    catch {if(alive.current)setNote("scheduleError");}
  },[]);
  useEffect(()=>{
    alive.current=true;void refresh();void readSchedules();
    const un=window.electronAPI.mlin.onStatusChanged(s=>{if(alive.current)setSchedules(s.config.schedules.filter(x=>x.managed || eligibleLegacy(x)));});
    const visible=()=>{if(!document.hidden)void refresh();};
    document.addEventListener("visibilitychange",visible);const timer=window.setInterval(visible,850);
    return ()=>{alive.current=false;serial.current++;un();clearInterval(timer);document.removeEventListener("visibilitychange",visible);};
  },[refresh,readSchedules]);
  const decide=async(row:MlinManagedRun,decision:MlinManagedDecision)=>{
    if(lock.current || error)return;lock.current=true;setPending(true);setNote("");
    try{await window.electronAPI.mlin.decideManagedRun(row.id,row.revision,decision);}
    catch {if(alive.current)setNote("stale");}
    finally {await refresh();lock.current=false;if(alive.current)setPending(false);}
  };
  return <section aria-label={managedText("title")} className="my-3 grid gap-2 border-y border-divider py-3 text-sm">
    <h3 className="font-semibold">{managedText("title")}</h3>
    {error && <p role="alert">{managedText("readError")} <button type="button" className="sb-tab" onClick={()=>void refresh()}>{managedText("refresh")}</button></p>}
    {note && <p role="status">{managedText(note)}</p>}
    {!error && !rows && <p>{managedText("loading")}</p>}
    {rows?.length===0 && <p>{managedText("empty")}</p>}
    <ul className="grid gap-2">{rows?.map(row=><li key={row.id} data-mlin-managed-run={row.id} data-status={row.status} data-revision={row.revision} className="grid gap-1 rounded border border-divider p-2">
      <strong className="break-words">{row.title}</strong><span>{managedText(row.status)}</span>
      <p className="break-words">{managedText("target")} {row.targetLabel}</p>
      <p>{managedText("why")} {new Date(row.dueAt).toLocaleString()}</p>
      <p>{managedText("prompt")}</p><pre className="whitespace-pre-wrap break-words rounded bg-surface p-2">{row.prompt}</pre>
      <p className="text-text-secondary">{managedText("effect")}</p>
      {mode==="code" && <small className="break-all">ID: {row.id} · {managedText("revision")} {row.revision}</small>}
      {row.summary && <div className="whitespace-pre-wrap break-words">{row.summary}</div>}
      <div className="flex flex-wrap gap-2">{buttons(row.status).map(action=><button key={action} data-mlin-decision={action} type="button" disabled={pending || error} onClick={()=>void decide(row,action)} className={action==="approve"?"sb-tab active":"sb-tab"}>{managedText(action)}</button>)}</div>
    </li>)}</ul>
    {!error && rows && <MlinProjectCapabilities />}
    {!error && rows && <ManagedSchedules schedules={schedules} onRefresh={readSchedules}/>}
  </section>;
}
function ManagedSchedules({schedules,onRefresh}:{schedules:MlinSchedule[];onRefresh:()=>Promise<void>}) {
  const [form,setForm]=useState(false),[title,setTitle]=useState(""),[prompt,setPrompt]=useState(""),[opt,setOpt]=useState(false);
  const [kind,setKind]=useState<MlinScheduleKind>("once"),[once,setOnce]=useState(""),[daily,setDaily]=useState("09:00"),[minutes,setMinutes]=useState("60");
  const [pending,setPending]=useState(false), [result,setResult]=useState(""), hold=useRef(false);
  const runAt=new Date(once).getTime(), interval=Number(minutes);
  const valid=opt && title.trim() && prompt.trim() && (kind==="once" ? Number.isFinite(runAt) && runAt>Date.now() : kind==="daily" ? /^([01]\d|2[0-3]):[0-5]\d$/.test(daily) : Number.isInteger(interval)&&interval>=5&&interval<=525600);
  const perform=async(fn:()=>Promise<unknown>, success:string)=>{
    if(hold.current)return;hold.current=true;setPending(true);setResult("");
    try{await fn();setResult(success);}catch{setResult("scheduleError");}
    finally {await onRefresh();hold.current=false;setPending(false);}
  };
  const api=window.electronAPI.mlin;
  const [candidate,setCandidate]=useState<string>();
  return <div className="grid gap-2 border-t border-divider pt-2">
    <h4>{managedText("schedules")}</h4>
    {schedules.filter(s=>s.managed).map(s=><div key={s.id} className="flex flex-wrap items-center justify-between gap-2">
      <span className="break-words">{s.title} · {managedText(s.enabled?"enabled":"disabled")}</span>
      <button type="button" className="sb-tab" disabled={pending} onClick={()=>void perform(()=>api.updateSchedule(s.id,{enabled:!s.enabled}),"saved")}>{managedText(s.enabled?"disable":"enable")}</button>
    </div>)}
    <div className="grid gap-2 border-t border-divider pt-2">
      <h4>{managedText("migrationTitle")}</h4><p className="text-text-secondary">{managedText("migrationScope")}</p>
      {schedules.filter(eligibleLegacy).map(s=>{
        const stamp=migrationPreview(s), reviewing=candidate===stamp;
        return <div key={s.id} data-mlin-legacy-eligible={s.id} className="grid gap-1 rounded border border-divider p-2">
          <strong>{s.title}</strong>
          {reviewing ? <>
            <p>{managedText("migrationEffect")}</p>
            <pre className="whitespace-pre-wrap break-words">{s.prompt}</pre>
            <div className="flex flex-wrap gap-2">
              <button type="button" data-mlin-migrate-confirm className="sb-tab active" disabled={pending} onClick={()=>void perform(async()=>{
                const current=(await api.getStatus()).config.schedules.find(x=>x.id===s.id);
                setCandidate(undefined);
                if(!current || !eligibleLegacy(current) || migrationPreview(current)!==stamp)throw Error("Schedule changed");
                await api.updateSchedule(s.id,{managed:true});
              },"migrated")}>{managedText("migrationConfirm")}</button>
              <button type="button" className="sb-tab" disabled={pending} onClick={()=>setCandidate(undefined)}>{managedText("migrationCancel")}</button>
            </div>
          </> : <button type="button" data-mlin-migrate-preview className="sb-tab" disabled={pending} onClick={()=>{setCandidate(stamp);setResult("");}}>{managedText("migrationReview")}</button>}
        </div>;
      })}
    </div>
    <button type="button" className="sb-tab" data-mlin-managed-new onClick={()=>{setForm(!form);setOpt(false);}}>{managedText(form?"closeForm":"new")}</button>
    {form && <form className="grid gap-2" onSubmit={e=>{e.preventDefault();if(!valid)return;void perform(async()=>{
      await api.addSchedule({title:title.trim(),prompt:prompt.trim(),kind,runAt:kind==="once"?runAt:undefined,dailyTime:kind==="daily"?daily:undefined,intervalMinutes:kind==="interval"?interval:undefined,enabled:true,notifyWechat:false,managed:true});
      setOpt(false);setTitle("");setPrompt("");setForm(false);
    },"created");}}>
      <label>{managedText("name")}<input required className="em-input w-full" value={title} maxLength={120} onChange={e=>setTitle(e.target.value)} /></label>
      <label>{managedText("prompt")}<textarea required className="em-input w-full" value={prompt} maxLength={4000} onChange={e=>setPrompt(e.target.value)} /></label>
      <label>{managedText("when")}<select className="em-input" value={kind} onChange={e=>setKind(e.target.value as MlinScheduleKind)}>{(["once","daily","interval"] as const).map(k=><option key={k} value={k}>{managedText(k)}</option>)}</select></label>
      {kind!=="interval" && <p className="text-text-secondary">{managedText("deviceTime")}</p>}
      {kind==="once" ? <input aria-label={managedText("time")} required type="datetime-local" value={once} onChange={e=>setOnce(e.target.value)}/> : kind==="daily" ? <input aria-label={managedText("time")} required type="time" value={daily} onChange={e=>setDaily(e.target.value)}/> : <label>{managedText("minutes")}<input className="em-input" type="number" min="5" max="525600" value={minutes} onChange={e=>setMinutes(e.target.value)} /></label>}
      <label><input data-mlin-managed-opt-in type="checkbox" checked={opt} onChange={e=>setOpt(e.target.checked)}/> {managedText("optIn")}</label>
      <button className="sb-tab active" type="submit" disabled={pending||!valid}>{managedText("create")}</button>
    </form>}
    {result && <p role="status">{managedText(result)}</p>}
  </div>;
}
