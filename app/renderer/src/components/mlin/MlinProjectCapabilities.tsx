import { MlinAutomation } from "./MlinAutomation";
import {useCallback,useEffect,useRef,useState} from "react";
import type {MlinCapabilityJob,MlinCapabilityProject,MlinProjectGrant,MlinWebhookStatus} from "@shared/mlin-project-capabilities";
import {useChatViewMode} from "../../stores/chat-view-mode";
import {uiText} from "../../lib/i18n";

const caption=(key:string)=>uiText("mlin.cap."+key);
const asPaths=(value:string)=>value.split(/\r?\n/).map(p=>p.trim().replaceAll("\\","/")).filter(Boolean);
const okPaths=(paths:string[])=>paths.length>0 && paths.length<=8 && paths.every(p=>p.length<=250 && !/[:*?"<>|]/.test(p) && !p.split("/").some(x=>!x || x.startsWith(".")) && /\.(md|txt)$/i.test(p)) && new Set(paths.map(p=>p.toLowerCase())).size===paths.length;
interface Snapshot {projects:MlinCapabilityProject[];grants:MlinProjectGrant[];jobs:MlinCapabilityJob[];hook:MlinWebhookStatus}
export function MlinProjectCapabilities() {
  const [open,setOpen]=useState(false);
  return <section data-mlin-capabilities className="my-2 rounded border border-divider p-2"><h4>
    <button data-mlin-cap-toggle type="button" className="sb-tab" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{caption("title")}</button></h4>
    {open && <CapabilitiesBody/>}
  </section>;
}
function CapabilitiesBody() {
  const mode=useChatViewMode("code"),api=window.electronAPI.mlin;
  const [data,setData]=useState<Snapshot>(),[failed,setFailed]=useState(false),[message,setMessage]=useState("");
  const [project,setProject]=useState(""),[entry,setEntry]=useState(""),[minutes,setMinutes]=useState("15"),[preview,setPreview]=useState("");
  const [chosen,setChosen]=useState<{key:string;files:string[]}>({key:"",files:[]}),[shown,setShown]=useState("");
  const [token,setToken]=useState(""),[revealed,setRevealed]=useState(false),[busy,setBusy]=useState(false);
  const tokenUrl=useRef<string|undefined>(undefined),lock=useRef(false),alive=useRef(true),serial=useRef(0),request=useRef<{key:string;id:string}|undefined>(undefined);
  const refresh=useCallback(async()=>{
    const seq=++serial.current;
    try{
      const [projects,grants,jobs,hook]=await Promise.all([api.capabilityProjects(),api.capabilityGrants(),api.capabilityJobs(),api.capabilityWebhookStatus()]);
      if(!alive.current || seq!==serial.current || document.hidden)return;
      setData({projects,grants:grants.filter(g=>g.expiresAt>Date.now()),jobs,hook});setFailed(false);
      if(!hook.active || hook.url!==tokenUrl.current){setToken("");setRevealed(false);}
    }catch {if(alive.current && seq===serial.current){setData(undefined);setShown("");setFailed(true);setToken("");setRevealed(false);}}
  },[api]);
  useEffect(()=>{
    alive.current=true;void refresh();
    const visibility=()=>{if(document.hidden){++serial.current;setShown("");setData(undefined);setToken("");setRevealed(false);}else void refresh();};
    const timer=window.setInterval(()=>{if(!document.hidden&&!lock.current)void refresh();},1200);
    document.addEventListener("visibilitychange",visibility);
    return ()=>{alive.current=false;++serial.current;clearInterval(timer);document.removeEventListener("visibilitychange",visibility);};
  },[refresh]);
  const act=async(fn:()=>Promise<void>,msg:string)=>{
    if(lock.current)return;lock.current=true;++serial.current;setBusy(true);setMessage("");
    try { await fn();if(alive.current)setMessage(msg); }
    catch {if(alive.current)setMessage("actionError");}
    finally {await refresh();lock.current=false;if(alive.current)setBusy(false);}
  };
  const paths=asPaths(entry),ttl=Number(minutes),grant=data?.grants.find(g=>g.projectId===project);
  const projectName=data?.projects.find(p=>p.id===project)?.name,grantKey=grant?JSON.stringify([grant.projectId,grant.revision]):"";
  const selected=chosen.key===grantKey?chosen.files:[];
  const candidate=JSON.stringify([project,paths,ttl,grant?.revision??0]);
  const canGrant=!!projectName && okPaths(paths) && Number.isSafeInteger(ttl)&&ttl>=1&&ttl<=1440;
  const read=async()=>{
    if(!grant||!selected.length)return;
    const key=JSON.stringify([grantKey,selected]);if(request.current?.key!==key)request.current={key,id:crypto.randomUUID()};
    await api.readProjectFiles(project,[...selected],grant.revision,request.current.id);request.current=undefined;
  };
  return <div className="grid gap-2 pt-2 text-sm">
    <p>{caption("scope")}</p>
    {failed && <p role="alert">{caption("unavailable")} <button type="button" className="sb-tab" onClick={()=>void refresh()}>{caption("refresh")}</button></p>}
    {!failed && !data && <p>{caption("loading")}</p>}
    {message && <p role="status">{caption(message)}</p>}
    {data && <>
      <label>{caption("project")} <select className="em-input max-w-full" data-mlin-cap-project value={project} disabled={busy} onChange={e=>{setProject(e.target.value);setPreview("");setEntry("");setChosen({key:"",files:[]});setShown("");}}>
        <option value="">{caption("choose")}</option>{data.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      {projectName && <>
        <label>{caption("files")}<textarea data-mlin-cap-paths className="em-input w-full" rows={3} value={entry} disabled={busy} onChange={e=>{setEntry(e.target.value);setPreview("");}} placeholder="README.md"/></label>
        <label>{caption("minutes")} <input className="em-input w-20" type="number" min={1} max={1440} value={minutes} disabled={busy} onChange={e=>{setMinutes(e.target.value);setPreview("");}}/></label>
        {entry && !okPaths(paths) && <p>{caption("pathError")}</p>}
        {preview===candidate && canGrant ? <div className="grid gap-2 rounded border border-divider p-2">
          <p>{uiText("mlin.cap.confirmScope",{name:projectName,minutes:ttl})}</p><pre className="whitespace-pre-wrap break-words">{paths.join("\n")}</pre>
          <button data-mlin-cap-grant type="button" className="sb-tab active" disabled={busy} onClick={()=>void act(async()=>{
            setShown("");await api.grantProjectFiles(project,paths,ttl);setPreview("");setChosen({key:"",files:[]});
          },"granted")}>{caption("confirm")}</button>
          <button type="button" className="sb-tab" disabled={busy} onClick={()=>setPreview("")}>{caption("back")}</button></div> :
        <button data-mlin-cap-review type="button" className="sb-tab" disabled={!canGrant || busy} onClick={()=>setPreview(candidate)}>{caption("review")}</button>}
        {grant ? <div data-mlin-cap-grant-record={grant.projectId} className="grid gap-1 border-t border-divider pt-2">
          <p>{caption("expires")} {new Date(grant.expiresAt).toLocaleString()}</p><p>{caption("chooseRead")}</p>
          {grant.paths.map(p=><label key={p} className="break-all"><input data-mlin-cap-file={p} type="checkbox" checked={selected.includes(p)} disabled={busy} onChange={e=>setChosen({key:grantKey,files:e.target.checked?[...selected,p]:selected.filter(x=>x!==p)})}/> {p}</label>)}
          <div className="flex flex-wrap gap-2"><button data-mlin-cap-read type="button" className="sb-tab" disabled={busy||!selected.length} onClick={()=>void act(read,"queuedInfo")}>{caption("read")}</button>
          <button data-mlin-cap-revoke type="button" className="sb-tab" disabled={busy} onClick={()=>void act(async()=>{
            setShown("");setChosen({key:"",files:[]});await api.revokeProjectFiles(project);
          },"revoked")}>{caption("revoke")}</button></div></div> : <p>{caption("noGrant")}</p>}
      </>}
      <MlinAutomation project={project} grant={grant} selected={selected} minutes={ttl} />
      <h5>{caption("reports")}</h5>
      {data.jobs.length===0 && <p>{caption("noReports")}</p>}
      <ul className="grid gap-2">{data.jobs.map(j=>{
        const g=data.grants.find(item=>item.projectId===j.projectId && item.expiresAt>Date.now());
        const sources=j.kind==="project_read" && j.status==="completed" && g ? (j.sources??[]).filter(s=>g.paths.includes(s.path)) : [];
        return <li key={j.kind+":"+j.id} data-mlin-cap-job={j.id} data-kind={j.kind} data-status={j.status} className="rounded border border-divider p-2">
          <strong>{caption(j.kind)}</strong> · {caption(j.status)}<p>{new Date(j.createdAt).toLocaleString()}</p>
          {j.kind==="event" && <p>{j.status === "awaiting_review" ? caption("eventOnly") : j.label}</p>}
          {j.kind==="project_read" && <p className="break-all">{g?.projectName ?? caption("private")}</p>}
          {mode==="code" && <small className="break-all">ID: {j.id}{j.childId?" · "+j.childId:""}</small>}
          {sources.length>0 && <button data-mlin-cap-show={j.id} type="button" className="sb-tab" onClick={()=>setShown(shown===j.id?"":j.id)}>{caption(shown===j.id?"hide":"show")}</button>}
          {shown===j.id && sources.map(s=><div data-mlin-cap-source={s.path} key={s.path}><strong className="break-all">{s.path}</strong>
            {s.truncated && <small>{caption("truncated")}</small>}<pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words">{s.text}</pre></div>)}
        </li>;
      })}</ul>
      <section className="grid gap-1 border-t border-divider pt-2"><h5>{caption("webhook")}</h5>
        <p>{caption("webhookHint")}</p>
        {data.hook.active ? <>
          <p>{caption("listening")} <code data-mlin-webhook-url className="break-all">{data.hook.url}</code></p>
          {token ? <><button data-mlin-webhook-reveal type="button" className="sb-tab" onClick={()=>setRevealed(v=>!v)}>{caption(revealed?"hideToken":"showToken")}</button>
            {revealed && <code data-mlin-webhook-token className="break-all select-all">{token}</code>}</> : <p>{caption("noToken")}</p>}
          <p>{caption("format")} <code>{'{"kind":"check","eventId":"local-check-1"}'}</code></p>
          <button data-mlin-webhook-stop className="sb-tab" type="button" disabled={busy} onClick={()=>void act(async()=>{setToken("");setRevealed(false);await api.stopCapabilityWebhook();},"stopped")}>{caption("stop")}</button></> :
          <button data-mlin-webhook-start className="sb-tab" type="button" disabled={busy} onClick={()=>void act(async()=>{
            const receipt=await api.startCapabilityWebhook();if(!receipt.active)throw Error("Listener unavailable");if(alive.current&&!document.hidden){tokenUrl.current=receipt.url;setToken(receipt.token??"");setRevealed(false);}
          },"started")}>{caption("start")}</button>}
      </section>
    </>}
  </div>;
}
