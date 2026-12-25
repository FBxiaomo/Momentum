import { useEffect, useState } from "react";
import type { HistoryWorkspace, WorkspaceChanges } from "../../../../shared/history-workspaces";
import { uiText as t } from "../../lib/i18n";
import "./history-workspaces.css";
import {useMergeCopy} from "./merge-copy";

export function WorkspaceGlyph(){return <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true"><path d="M3 5.5V4a1 1 0 0 1 1-1h6l2 2h4.5a1 1 0 0 1 1 1v1"/><rect x="2.5" y="7.5" width="15" height="9.5" rx="2"/></svg>}
export function HistoryWorkspaces({rows,failed,projectId,sessionId,onManage,active,select,inGraph,locate,epoch}:{rows:HistoryWorkspace[]|undefined;failed:boolean;projectId:string;sessionId?:string;onManage?:(key:string)=>void;active:HistoryWorkspace|undefined;select:(key:string)=>void;inGraph:boolean;locate:()=>void;epoch:number}){
  const mt=useMergeCopy();
  const [status,setStatus]=useState<{id:string;value:WorkspaceChanges}>(), [opening,setOpening]=useState(false),[openError,setOpenError]=useState("");
  const id=active?.key, unavailable=!!(active?.prunable||active?.bare);
  useEffect(()=>{let live=true;setStatus(undefined);setOpenError("");
    if(id&&!unavailable)window.electronAPI.project.historyWorkspaceChanges(projectId,id,sessionId)
      .then(value=>{if(live)setStatus({id,value})}).catch(()=>{if(live)setStatus({id,value:{state:"unavailable"}})});
    return()=>{live=false};
  },[projectId,id,unavailable,epoch,sessionId]);
  const value=status?.id===id?status?.value:undefined;
  async function open(){
    if(!id||opening||unavailable||active?.current)return;setOpening(true);setOpenError("");
    try{const pid=await window.electronAPI.project.historyWorkspaceProject(projectId,id,sessionId);await window.electronAPI.window.openProject(pid)}
    catch{setOpenError(id)}finally{setOpening(false)}
  }
  return <section className="gh-ws" aria-label={t("ghw.title")}>
    <div className="gh-ws-list"><h3>{t("ghw.title")} <span>{rows?.length??""}</span></h3>
      {failed?<p role="alert">{t("ghw.failed")}</p>:!rows?<p role="status">{t("gitHistory.reading")}</p>:rows.length===0?<p>{t("ghw.empty")}</p>:
      <div className="gh-ws-rows">{rows.map(w=><button type="button" key={w.key} className="gh-ws-row" aria-pressed={w.key===id} onClick={()=>select(w.key)}>
        <WorkspaceGlyph/><span className="gh-ws-rowtext"><strong>{w.name}</strong><small>{w.branch??(w.detached?t("ghw.detached"):w.bare?t("ghw.bare"):t("ghw.unborn"))}</small></span>
        {w.current&&<span className="gh-ws-tag">{t("ghw.current")}</span>}</button>)}</div>}</div>
    {active&&<div className="gh-ws-card"><p className="gh-kicker">GIT WORKTREE</p><h3>{active.name}</h3>
      <p className="gh-ws-path" title={active.directory}>{active.directory}</p>
      <dl><div><dt>{t("ghw.version")}</dt><dd>{active.branch??(active.detached?t("ghw.detached"):t("ghw.noBranch"))} {active.head&&<code>{active.head.slice(0,8)}</code>}</dd></div>
      <div><dt>{t("ghw.local")}</dt><dd className="gh-ws-changes" role="status">{active.bare?t("ghw.bare"):active.prunable?t("ghw.prunable"):!value?t("gitHistory.reading"):value.state==="unavailable"?t("ghw.unavailable"):value.changes?t("ghw.dirty",{n:value.changes}):t("ghw.clean")}</dd></div></dl>
      {active.locked&&<small>{t("ghw.locked")}</small>}{!inGraph&&<small>{active.head?t("ghw.offGraph"):t("ghw.unborn")}</small>}
      <div className="gh-ws-actions">{onManage&&id&&!active.current&&!unavailable&&<button className="gh-ws-manage" type="button" onClick={()=>onManage(id)}>{mt("manageWorkspace")}</button>}{inGraph&&<button className="gh-ws-locate" type="button" onClick={locate}>{t("ghw.locate")}</button>}
      {!active.current&&!unavailable&&value?.state==="ready"&&<button className="gh-ws-open" type="button" disabled={opening} onClick={()=>void open()}>{mt("newWindow")}</button>}</div>
      {openError===id&&<p role="alert">{t("ghw.unavailable")}</p>}
    </div>}
  </section>;
}
