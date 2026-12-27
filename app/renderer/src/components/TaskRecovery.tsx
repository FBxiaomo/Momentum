import type { WorkspaceChoice,WorkspaceLocation } from "../../../shared/workspace-choice";
import type { HistoryWorkspace } from "../../../shared/history-workspaces";
import copies from "@shared/i18n/workspace-toolbar.json";
import { WorkspaceCommitIndicator } from "./history/WorkspaceCommitIndicator";
import { OPEN_COMMIT, sameContext, type CommitEvent } from "./history/git-commit-events";
import { WORKSPACES_CHANGED, WORKSPACE_MANAGEMENT_REQUEST, type WorkspaceManagementChange, type WorkspaceManagementOpener, type WorkspaceManagementRequest } from "./settings/git-workspaces-events";
import "./workspace-toolbar.css";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useUiLocale } from "../lib/i18n";

const GitHistory = lazy(async () => ({ default: (await import("./history/GitHistory")).GitHistory }));

export function useInterruptedTask(root: string, sessionId: string, enabled: boolean) {
  const [task, setTask] = useState<{ root: string; sessionId: string; id: string; updated: number }>();
  useEffect(() => {
    if (!enabled || !sessionId || sessionId.startsWith("__new_")) {
      setTask(undefined);
      return;
    }
    const project = window.electronAPI.project;
    if (!project?.interrupted) return;
    let live = true;
    let request = 0;
    const load = async () => {
      const revision = ++request;
      try {
        const [latest] = await project.interrupted(root, sessionId);
        if (live && revision === request) setTask(latest && { root, sessionId, id: latest.id, updated: latest.updated });
      } catch (error) {
        if (live && revision === request) setTask(undefined);
        console.warn("Task recovery", error);
      }
    };
    void load();
    window.addEventListener("focus", load);
    return () => { live = false; window.removeEventListener("focus", load); };
  }, [root, sessionId, enabled]);
  return enabled && task?.root === root && task.sessionId === sessionId ? task : undefined;
}

interface ToolbarProps { projectId:string;root:string;sessionId?:string;choice?:WorkspaceChoice;busy?:boolean;onChoose?:(choice:WorkspaceChoice)=>void;onManage?:WorkspaceManagementOpener }
export function ProjectWorktreeAction(props:ToolbarProps){
  return <WorkspaceToolbar key={JSON.stringify([props.projectId,props.root,props.sessionId])} {...props}/>;
}
const Icon=({history=false}:{history?:boolean})=><svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">{history?<><path d="M2 7a6 6 0 1 1 1 4M2 3v4h4"/><path d="M8 4v4l2.5 1.5"/></>:<><circle cx="4" cy="3.5" r="1.5"/><circle cx="12" cy="6" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><path d="M4 5v6m0-1c4.5 0 8 0 8-2"/></>}</svg>;
type Page = "choose" | "existing" | "new";
const Chevron=({back=false}:{back?:boolean})=><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={back?"M7.5 2.5 4 6l3.5 3.5":"M4.5 2.5 8 6l-3.5 3.5"}/></svg>;
const Check=()=><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3.5 8 3 3 6-6"/></svg>;
const RowIcon=({kind}:{kind:"local"|"existing"|"new"|"manage"})=><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{kind==="local"?<><rect x="2.5" y="3" width="11" height="8" rx="1.3"/><path d="M5.5 13h5M8 11v2"/></>:kind==="existing"?<><rect x="5" y="5" width="8" height="8" rx="1.4"/><path d="M8.5 3H4.4A1.4 1.4 0 0 0 3 4.4v4.1"/></>:kind==="new"?<><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M8 5v6m-3-3h6"/></>:<><path d="M3 4h10M3 8h10M3 12h10"/><circle cx="6" cy="4" r="1.5" fill="var(--ws-bg)"/><circle cx="10" cy="8" r="1.5" fill="var(--ws-bg)"/><circle cx="6" cy="12" r="1.5" fill="var(--ws-bg)"/></>}</svg>;
function WorkspaceRow({kind,label,detail,selected,next,disabled,title,onClick}:{kind?:"local"|"existing"|"new"|"manage";label:string;detail?:string;selected?:boolean;next?:boolean;disabled?:boolean;title?:string;onClick:()=>void}){
  return <button type="button" className="ws-row" aria-pressed={selected===undefined?undefined:selected} disabled={disabled} title={title} onClick={onClick}>
    {kind&&<span className="ws-row-icon"><RowIcon kind={kind}/></span>}
    <span className="ws-row-text"><span>{label}</span>{detail&&<small>{detail}</small>}</span>
    {selected&&<span className="ws-check"><Check/></span>}{next&&<span className="ws-chevron"><Chevron/></span>}
  </button>
}
function WorkspaceToolbar({projectId,root,sessionId,choice={kind:"local"},busy,onChoose,onManage}:ToolbarProps){
  const t=useUiLocale().toLowerCase().startsWith("zh")?copies.zh:copies.en;
  const [git,setGit]=useState(false),[open,setOpen]=useState(false),[history,setHistory]=useState<{commit?:string}>();
  const [location,setLocation]=useState<WorkspaceLocation>(),[worktrees,setWorktrees]=useState<HistoryWorkspace[]>(),[branches,setBranches]=useState<string[]>([]);
  const [page,setPage]=useState<Page>("choose"),[query,setQuery]=useState("");
  const [error,setError]=useState(""),[epoch,reload]=useState(0);
  const [removed,setRemoved]=useState<{workspaces:Set<string>;branches:Set<string>}>(()=>({workspaces:new Set(),branches:new Set()}));
  const panel=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const close=()=>{setOpen(false);setPage("choose");setQuery("");trigger.current?.focus()};
  const navigate=(next:Page)=>{setQuery("");setPage(next);};
  useEffect(()=>{let live=true;const api=window.electronAPI?.project;if(!api?.hasGit)return;
    void api.hasGit(projectId).then(async exists=>{if(!live)return;setGit(exists);
      if(exists && api.workspaceLocation){const next=await api.workspaceLocation(projectId,sessionId);if(live)setLocation(next)}
    }).catch(e=>{if(live)setError(String(e))});return()=>{live=false};
  },[projectId,root,sessionId,epoch]);
  useEffect(()=>{if(!open)return;const pointer=(e:PointerEvent)=>{if(e.target instanceof Node&&!panel.current?.contains(e.target)&&!trigger.current?.contains(e.target)){setOpen(false);setPage("choose");setQuery("");}};
    const key=(e:KeyboardEvent)=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();if(page!=="choose"){setPage("choose");setQuery("");}else{setOpen(false);trigger.current?.focus()}}};
    document.addEventListener("pointerdown",pointer);document.addEventListener("keydown",key,true);
    const menu=panel.current;(menu?.querySelector<HTMLElement>(".ws-row[aria-pressed=true]:not([disabled])")??menu?.querySelector<HTMLElement>(".ws-back,.ws-row:not([disabled])"))?.focus();
    return()=>{document.removeEventListener("pointerdown",pointer);document.removeEventListener("keydown",key,true)};
  },[open,page]);
  useEffect(()=>{if(!open)return;let live=true;const api=window.electronAPI.project;setError("");
    void Promise.all([api.historyWorkspaces(projectId),api.historyBranches(projectId)]).then(([ws,refs])=>{if(live){setWorktrees(ws);setBranches(refs.filter(b=>b.kind==="local").map(b=>b.name))}}).catch(()=>{if(live)setError(t.unavailableList)});return()=>{live=false};
  },[open,projectId,t,epoch]);
  useEffect(()=>{const show=(ev:Event)=>{const d=(ev as CustomEvent<CommitEvent>).detail;if(d&&sameContext({projectId,sessionId},d)){setOpen(false);setHistory({commit:d.commit})}};
    const manageFromGraph=(ev:Event)=>{
      const detail=(ev as CustomEvent<WorkspaceManagementRequest>).detail;
      if(!detail||!sameContext({projectId,sessionId},detail)||!onManage?.(detail))return;
      ev.preventDefault();setHistory(undefined);setQuery("");setPage("choose");setOpen(false)
    };
    window.addEventListener(OPEN_COMMIT,show);window.addEventListener(WORKSPACE_MANAGEMENT_REQUEST,manageFromGraph);
    return()=>{window.removeEventListener(OPEN_COMMIT,show);window.removeEventListener(WORKSPACE_MANAGEMENT_REQUEST,manageFromGraph)};
  },[projectId,sessionId,onManage]);
  useEffect(()=>{
    const changed=(event:Event)=>{
      const detail=(event as CustomEvent<WorkspaceManagementChange>).detail;
      if(detail?.projectId!==projectId)return;
      setRemoved(previous=>({workspaces:new Set([...previous.workspaces,...(detail.workspaceKey?[detail.workspaceKey]:[])]),branches:new Set([...previous.branches,...(detail.branch?[detail.branch]:[])])}));setWorktrees(undefined);setBranches([]);reload(n=>n+1);
    };
    window.addEventListener(WORKSPACES_CHANGED,changed);
    return()=>window.removeEventListener(WORKSPACES_CHANGED,changed);
  },[projectId]);
  const select=(value:WorkspaceChoice)=>{setRemoved({workspaces:new Set(),branches:new Set()});onChoose?.(value);close()};
  if(!git)return null;
  const currentBranch=location?.branch;
  const existing=worktrees?.filter(w=>!w.current&&!w.bare&&!w.locked&&!w.prunable)??[];
  const selectedWorkspace=choice.kind==="existing"?existing.find(w=>w.key===choice.key):undefined;
  const initialized=worktrees?.some(w=>w.head);
  const unavailableDraft=!sessionId&&((choice.kind==="existing"&&(removed.workspaces.has(choice.key)||(worktrees!==undefined&&!selectedWorkspace)))||(choice.kind==="new"&&choice.base!=="HEAD"&&(removed.branches.has(choice.base)||(worktrees!==undefined&&!branches.includes(choice.base)))));
  const label=unavailableDraft?t.unavailable:sessionId?(location?.missing?t.unavailable:location?.key?(location.branch??t.detached):t.local):choice.kind==="new"?t.create:choice.kind==="existing"?(choice.label??t.existing):t.local;
  const branchLabel=sessionId?(location?.key?undefined:currentBranch):choice.kind==="new"?(choice.base==="HEAD"?(currentBranch??t.current):choice.base):choice.kind==="local"?currentBranch:undefined;
  const needle=query.trim().toLocaleLowerCase();
  const matches=(value:string)=>value.toLocaleLowerCase().includes(needle);
  const title=page==="existing"?t.chooseExisting:page==="new"?t.base:t.choose;
  return <div className="ws-strip text-text-muted">
    <button className="ws-trigger" type="button" ref={trigger} aria-expanded={open} aria-haspopup="dialog" onClick={()=>{if(open)close();else{setPage("choose");setOpen(true)}}} disabled={!sessionId&&busy} title={sessionId?location?.directory??root:selectedWorkspace?.directory??(choice.kind==="new"?t.hint:choice.kind==="existing"?(choice.label??t.existing):root)}><Icon/><span className="ws-label">{label}{branchLabel?" · "+branchLabel:""}</span><span className="ws-down" aria-hidden="true">⌄</span></button>
    <span className="ws-pill-separator" aria-hidden="true"/>
    <button className="ws-history" type="button" onClick={()=>{setOpen(false);setHistory({})}}><Icon history/>{t.history}</button>
    {(sessionId?!location?.missing:choice.kind==="local")&&<WorkspaceCommitIndicator projectId={projectId} sessionId={sessionId} refreshKey={busy}/>}
    {open&&<div className="ws-panel" ref={panel} role="dialog" aria-label={title} data-view={page} onKeyDown={e=>{
      if(!["ArrowUp","ArrowDown","Home","End"].includes(e.key)||e.target instanceof HTMLInputElement||e.target instanceof HTMLSelectElement)return;
      const buttons=Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])")??[]);if(!buttons.length)return;
      const index=buttons.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();buttons[e.key==="Home"?0:e.key==="End"?buttons.length-1:(index+(e.key==="ArrowDown"?1:-1)+buttons.length)%buttons.length]?.focus();
    }}>
      <div className="ws-heading">{page!=="choose"&&<button type="button" className="ws-back" aria-label={t.back} onClick={()=>{navigate("choose")}}><Chevron back/></button>}<span>{title}</span>{sessionId&&page==="choose"&&<span className="ws-status">{t.readOnly}</span>}</div>
      {page==="choose"?(sessionId?<><div className="ws-bound" title={location?.directory??root}><RowIcon kind={location?.key?"existing":"local"}/><span><strong>{location?.missing?t.unavailable:location?.key?t.fixedWorkspace:t.local}</strong><small>{location?.missing?t.readOnly:currentBranch??t.detached}</small></span></div><p className="ws-note">{location?.missing?t.missing:t.bound}</p></>:<>
        <WorkspaceRow kind="local" label={t.local} detail={currentBranch??undefined} selected={choice.kind==="local"} title={root} onClick={()=>select({kind:"local"})}/>
        <WorkspaceRow kind="existing" label={t.existing} detail={choice.kind==="existing"?choice.label:undefined} selected={choice.kind==="existing"} next onClick={()=>navigate("existing")}/>
        <WorkspaceRow kind="new" label={t.create} detail={choice.kind==="new"?branchLabel??undefined:undefined} selected={choice.kind==="new"} next disabled={initialized===false} title={initialized===false?t.empty:undefined} onClick={()=>navigate("new")}/>
        {initialized===false&&<p className="ws-note">{t.empty}</p>}
        {unavailableDraft&&<p className="ws-note" role="status">{t.reselect}</p>}
      </>):page==="existing"?<>
        {existing.length>6&&<input className="ws-search" aria-label={t.search} placeholder={t.search} value={query} onChange={e=>setQuery(e.target.value)}/>}
        <div className="ws-list" aria-label={t.existing}>{existing.filter(w=>matches(w.branch??"")||matches(w.name)||matches(w.directory)).map(w=><WorkspaceRow key={w.key} label={w.branch??t.detached} detail={w.name===(w.branch??"")?undefined:w.name} title={w.directory} selected={choice.kind==="existing"&&choice.key===w.key} onClick={()=>select({kind:"existing",key:w.key,label:w.branch??w.name})}/>)}
        {!worktrees?<p className="ws-note">{t.loading}</p>:!existing.length?<p className="ws-note">{t.noExternal}</p>:!existing.some(w=>matches(w.branch??"")||matches(w.name)||matches(w.directory))?<p className="ws-note">{t.noResults}</p>:null}</div>
      </>:page==="new"?<>
        <p className="ws-note">{t.createHint}</p>
        <WorkspaceRow label={currentBranch??t.current} detail={currentBranch?t.recommended:undefined} selected={choice.kind==="new"&&(choice.base==="HEAD"||choice.base===currentBranch)} disabled={!initialized||!!error} onClick={()=>select({kind:"new",base:"HEAD"})}/>
        {branches.some(b=>b!==currentBranch)&&<><div className="ws-section">{t.otherBranches}</div>{branches.length>7&&<input className="ws-search" aria-label={t.search} placeholder={t.search} value={query} onChange={e=>setQuery(e.target.value)}/>}<div className="ws-list">{branches.filter(b=>b!==currentBranch&&matches(b)).map(b=><WorkspaceRow key={b} label={b} selected={choice.kind==="new"&&choice.base===b} disabled={!initialized||!!error} onClick={()=>select({kind:"new",base:b})}/>)}
        {needle&&!branches.some(b=>b!==currentBranch&&matches(b))&&<p className="ws-note">{t.noResults}</p>}</div></>}
        {!worktrees&&<p className="ws-note">{t.loading}</p>}
      </>:null}
      {page==="choose"&&onManage&&<><hr/><WorkspaceRow kind="manage" label={t.manage} next onClick={()=>{if(onManage({projectId,sessionId,workspaceKey:location?.key??undefined}))close()}}/></>}
      {error&&<span className="ws-error" role="alert">{error}</span>}
    </div>}
    {history&&<Suspense fallback={null}><GitHistory projectId={projectId} sessionId={sessionId} initialCommit={history.commit} onClose={()=>setHistory(undefined)}/></Suspense>}
  </div>;
}
