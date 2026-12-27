import { lazy, Suspense, useCallback, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import { HISTORY_PAGE, type ProjectHistory, type HistoryDetail } from "../../../../shared/project-history";
import { uiText as t, useUiLocale } from "../../lib/i18n";
import { Modal } from "../ui/Modal";
import { historyTopology, projectHistory, viewportTile, graphPaintBounds, PAD, visibleHistory, preferredHistorySelection, type GraphViewport } from "./history-layout";
import "./git-history.css";
import { HistoryScope } from "./HistoryScope";
import type { HistoryWorkspace } from "../../../../shared/history-workspaces";
import { HistoryWorkspaces, WorkspaceGlyph } from "./HistoryWorkspaces";

import { useMergeCopy } from "./merge-copy";
import { GitGraphGuide } from "./GitGraphGuide";
import "./git-merge.css";
const MergePanel=lazy(()=>import("./GitMergePanel").then(m=>({default:m.GitMergePanel})));
const validOid=(value?:string)=>typeof value==="string"&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);
function BranchGlyph() {
  return <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.6">
    <path d="M5 4v11m0-6c5 0 10 1 10-5"/><circle cx="5" cy="4" r="2" fill="var(--gh-bg)"/><circle cx="5" cy="16" r="2" fill="var(--gh-bg)"/><circle cx="15" cy="4" r="2" fill="var(--gh-bg)"/>
  </svg>;
}
const laneColor=(i:number)=>["var(--gh-teal)","var(--gh-blue)","var(--gh-amber)","var(--gh-violet)"][i%4];

export function GitHistory({projectId,sessionId,initialCommit,onClose}:{projectId:string;sessionId?:string;initialCommit?:string;onClose:()=>void}){
  const mt=useMergeCopy(),[guide,showGuide]=useState(false),[merge,showMerge]=useState<string>();
  const [manageIssue,setManageIssue]=useState(""),[checkingBranch,setCheckingBranch]=useState(false);
  const lang=useUiLocale(), scroller=useRef<HTMLDivElement>(null);
  const [skip,setSkip]=useState(0),[pageStart,setPageStart]=useState(0);
  const revision=useRef<string | undefined>(undefined),[drift,setDrift]=useState(false);
  const [scope,setScope]=useState<{id:string;name:string;kind?:"local"|"remote"|"commit"}>();
  const [fileLimit,setFileLimit]=useState(24);
  const [epoch,reload]=useState(0);
  const [data,setData]=useState<ProjectHistory>(),[selected,choose]=useState("");
  const [error,setError]=useState(""),[busy,setBusy]=useState(true);
  const [inspect,setInspect]=useState(true);
  const [detailResult,setDetail]=useState<{oid:string;value:HistoryDetail}>(),[detailError,setDetailError]=useState(false);
  const locateVersion=useCallback((oid:string)=>{
    if(!validOid(oid))return;
    setScope({id:oid,name:oid.slice(0,10),kind:"commit"});choose(oid);setSkip(0);revision.current=undefined;setDrift(false);setInspect(true);showWorkspaces(false);reload(n=>n+1);
  },[]);
  useEffect(()=>{if(initialCommit)locateVersion(initialCommit)},[initialCommit,locateVersion]);
  useEffect(()=>{
    const saved=(e:Event)=>{const d=(e as CustomEvent<{projectId?:string}>).detail;if(d?.projectId===projectId)reload(n=>n+1)};
    window.addEventListener("momentum:git-committed",saved);return()=>window.removeEventListener("momentum:git-committed",saved);
  },[projectId]);
  useEffect(()=>{
    let live=true;setBusy(true);setError("");
    window.electronAPI.project.history(projectId,HISTORY_PAGE,skip,scope?.id,sessionId).then(v=>{
      if(!live)return;
      if(skip>0&&revision.current&&v.revision&&revision.current!==v.revision){setDrift(true);setSkip(0);return}
      revision.current=v.revision;setData(v);setPageStart(skip);choose(old=>preferredHistorySelection(v.commits,old,scope?.id??v.head));
    }).catch(()=>{if(live)setError(t("gitHistory.loadError"))}).finally(()=>{if(live)setBusy(false)});
    return ()=>{live=false};
  },[projectId,skip,scope?.id,epoch,sessionId]);
  useEffect(()=>{
    let live=true;setDetail(undefined);setDetailError(false);setFileLimit(24);
    if(inspect&&selected)window.electronAPI.project.historyDetail(projectId,selected,sessionId).then(v=>{if(live)setDetail({oid:selected,value:v})})
      .catch(()=>{if(live)setDetailError(true)});
    return ()=>{live=false};
  },[projectId,selected,epoch,inspect,sessionId]);
  const detail=detailResult?.oid===selected&&inspect?detailResult.value:undefined;
  const [rows,setRows]=useState<HistoryWorkspace[]>(),[wsError,setWsError]=useState(false),[wsOpen,showWorkspaces]=useState(false),[wsKey,setWsKey]=useState("");
  useEffect(()=>{let live=true;setWsError(false);setRows(undefined);
    window.electronAPI.project.historyWorkspaces(projectId,sessionId).then(v=>{if(live)setRows(v)}).catch(()=>{if(live)setWsError(true)});
    return()=>{live=false};
  },[projectId,epoch,sessionId]);
  const byHead=useMemo(()=>{const groups=new Map<string,HistoryWorkspace[]>();for(const w of rows??[]){if(!w.head)continue;const list=groups.get(w.head)??[];list.push(w);groups.set(w.head,list)}return groups},[rows]);
  const active=rows?.find(w=>w.key===wsKey)??rows?.find(w=>w.current)??rows?.[0];
  const [scale,zoom]=useState(1);
  const topology=useMemo(()=>historyTopology(data?.commits??[],data?.head),[data]);
  const graph=useMemo(()=>projectHistory(topology,scale),[topology,scale]);
  const zoomAnchor=useRef<number | null>(null);
  function changeZoom(delta:number){const s=scroller.current; if(s)zoomAnchor.current=(s.scrollLeft+s.clientWidth/2-PAD)/scale;zoom(v=>Math.max(.76,Math.min(1.48,v+delta)))}
  useLayoutEffect(()=>{const el=scroller.current,anchor=zoomAnchor.current;if(el&&anchor!==null)el.scrollLeft=PAD+anchor*scale-el.clientWidth/2;zoomAnchor.current=null},[scale]);
  const point=graph.points.find(p=>p.commit.id===selected),c=point?.commit;
  const focusOid=useRef("");
  useLayoutEffect(()=>{if(!focusOid.current)return;const el=scroller.current?.querySelector<HTMLButtonElement>('[data-oid="'+focusOid.current+'"]');if(el){el.focus({preventScroll:true});focusOid.current=""}},[selected,graph]);
  function pick(id:string){setInspect(true);choose(id);if(!wsOpen)return;const group=byHead.get(id);if(!group?.length){showWorkspaces(false);return}if(!group.some(w=>w.key===active?.key))setWsKey((group.find(w=>w.current)??group[0])?.key??"")}
  function manage(selection:{branch?:string;workspaceKey?:string}){
    const received=!window.dispatchEvent(new CustomEvent("momentum:git-manage-workspaces",{cancelable:true,detail:{projectId,sessionId,...selection}}));
    if(received)onClose();else setManageIssue(mt("noManager"));
  }
  async function manageTip(id:string){
    if(checkingBranch)return;setCheckingBranch(true);setManageIssue("");
    try{const matches=(await window.electronAPI.project.historyBranches(projectId,sessionId)).filter(b=>b.id===id&&b.kind!=="remote");
      if(!matches.length){setManageIssue(mt("noLocalTip"));return}
      const wanted=scope?.kind==="local"&&matches.some(b=>b.name===scope.name)?scope.name:matches.length===1?matches[0]!.name:undefined;
      manage({branch:wanted});
    }catch{setManageIssue(t("gitHistory.loadError"))}finally{setCheckingBranch(false)}
  }
  function turnPage(offset:number){setInspect(false);setDetail(undefined);setSkip(offset);}
  function step(id:string,delta:number) {
    const i=graph.points.findIndex(p=>p.commit.id===id);
    const target=graph.points[Math.max(0,Math.min(graph.points.length-1,i+delta))];
    if(target){focusOid.current=target.commit.id;pick(target.commit.id);scroller.current?.querySelector<HTMLButtonElement>('[data-oid="'+target.commit.id+'"]')?.focus({preventScroll:true});}
  }
  const formatter=useMemo(()=>new Intl.DateTimeFormat(lang,{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}),[lang]);
  return <Modal onClose={onClose} overlayClassName="gh-overlay"><section role="dialog" aria-modal="true" aria-labelledby="gh-title" className="gh-dialog">
    <header className="gh-header"><div><p className="gh-kicker"><BranchGlyph/> VERSION CONTROL</p><h2 id="gh-title">{t("gitHistory.title")}</h2>
      <p className="gh-subtitle">{mt("intro")}</p></div><div className="gm-tools"><button className="gm-help" type="button" onClick={()=>showGuide(true)} aria-label={mt("guide")}>?</button><button type="button" className="gh-close" onClick={onClose} aria-label={t("gitHistory.close")}>×</button></div></header>
    <section className="gh-graphbox" aria-label={t("gitHistory.timeline")}>
      <div className="gh-top"><span className="gh-heading">{t("gitHistory.timeline")}</span>
        <HistoryScope projectId={projectId} sessionId={sessionId} epoch={epoch} value={scope} select={v=>{setInspect(true);if(v?.id===scope?.id&&skip===0){setScope(v);return}setScope(v);setSkip(0);setDrift(false);revision.current=undefined;setData(undefined);choose("");showWorkspaces(false)}}/>
        <button type="button" className="gh-ws-toggle" aria-pressed={wsOpen} onClick={()=>showWorkspaces(v=>!v)}><WorkspaceGlyph/>{t("ghw.title")}{rows&&<b>{rows.length}</b>}</button>
        <div className="gh-zoom"><button type="button" aria-label={t("gitHistory.zoomOut")} disabled={scale<=.76} onClick={()=>changeZoom(-.24)}>−</button><button type="button" aria-label={t("gitHistory.zoomIn")} disabled={scale>=1.48} onClick={()=>changeZoom(.24)}>+</button></div>
        <button type="button" className="gh-refresh" disabled={busy} onClick={()=>{setInspect(true);setDrift(false);setSkip(0);reload(v=>v+1)}}>{t("gitHistory.refresh")}</button></div>
      {drift && <p role="status" className="gh-message">{t("gitHistory.refDrift")}</p>}
      {manageIssue&&<p role="status" className="gh-message">{manageIssue}</p>}
      {error && <p role="alert" className="gh-message">{error}</p>}
      {!data && !error && <p role="status" className="gh-message">{t("gitHistory.reading")}</p>}
      {data&&!data.commits.length&&!error&&<p className="gh-message">{t("gitHistory.empty")}</p>}
      {!!data?.commits.length&&<><HistorySurface scroller={scroller} graph={graph} scale={scale} pageStart={pageStart} selected={selected} headOid={data.head} byHead={byHead} pick={pick} step={step}/>
        <footer className="gh-caption"><span>{t("gitHistory.direction")}{graph.edges.some(e=>e.clipped)&&<span className="gh-clip-note"> · {t("gitHistory.offpageEdge")}</span>}</span><span>{t("gitHistory.pageRange",{first:pageStart+1,last:pageStart+data.commits.length})}
        {pageStart>0&&<button className="gh-newer" disabled={busy} type="button" onClick={()=>turnPage(Math.max(0,pageStart-HISTORY_PAGE))}>{t("gitHistory.newer")}</button>}
        {data.hasMore&&<button className="gh-older" disabled={busy} type="button" onClick={()=>turnPage(pageStart+data.commits.length)}>{t("gitHistory.older")}</button>}</span></footer></>}
    </section>
    {wsOpen&&<HistoryWorkspaces onManage={key=>manage({workspaceKey:key})} sessionId={sessionId} rows={rows} failed={wsError} active={active} projectId={projectId} epoch={epoch} inGraph={!!active?.head&&graph.points.some(p=>p.commit.id===active.head)} select={key=>{setWsKey(key);const w=rows?.find(r=>r.key===key);if(w?.head&&graph.points.some(p=>p.commit.id===w.head)){setInspect(true);choose(w.head)}}} locate={()=>{if(!active?.head)return;setInspect(true);choose(active.head);showWorkspaces(false);scroller.current?.querySelector<HTMLButtonElement>('[data-oid="'+active.head+'"]')?.focus({preventScroll:true})}}/>}
    {!wsOpen&&c&&!inspect&&<p role="status" className="gh-inspect-prompt">{t("gitHistory.inspectPrompt")}</p>}
    {!wsOpen&&c&&inspect&&<section className="gh-detail" aria-label={t("gitHistory.inspector")}><div className="gh-summary">
      <p className="gh-kicker">COMMIT / {c.id.slice(0,8)}</p><h3>{c.subject||t("gitHistory.noSubject")}</h3>
      <p className="gh-meta">{c.author} · {formatter.format(new Date(c.date))}</p><div className="gh-tags">
        {c.refs&&<span>{c.refs}</span>}{c.parents.length>1&&<span>{t("gitHistory.merge",{n:c.parents.length})}</span>}
      </div>{c.refs&&<button className="gm-button gh-merge-start" type="button" onClick={()=>showMerge(c.id)}><BranchGlyph/>{mt("merge")}</button>}{c.refs&&<button type="button" className="gm-quiet" disabled={checkingBranch} onClick={()=>void manageTip(c.id)}>{mt("manageBranch")}</button>}{byHead.has(c.id)&&<button type="button" className="gh-ws-jump" onClick={()=>{const group=byHead.get(c.id)!;setWsKey((group.find(w=>w.current)??group[0])?.key??"");showWorkspaces(true)}}><WorkspaceGlyph/>{t("ghw.attached",{n:byHead.get(c.id)!.length})}</button>}<p className="gh-readonly">{mt("viewHint")}</p></div>
      <div className="gh-files"><div className="gh-files-head">{t("gitHistory.files")}{detail&&<b>{detail.total}</b>}</div>
        {c.parents.length>1 && <small>{t("gitHistory.firstParent")}</small>}
        {detailError?<p role="alert">{t("gitHistory.detailError")}</p>:!detail?<p role="status">{t("gitHistory.reading")}</p>:
          !detail.total?<p>{t("gitHistory.noFiles")}</p>:<ul>{detail.files.slice(0,fileLimit).map(f=><li key={f.path}><span title={f.path}>{f.path}</span>
            {f.added===null?<em>{t("gitHistory.binary")}</em>:<em><i>+{f.added}</i> −{f.removed}</em>}</li>)}</ul>}
        {detail&&detail.files.length>fileLimit&&<button type="button" className="gh-files-more" onClick={()=>setFileLimit(n=>n+24)}>{t("gitHistory.moreFiles",{shown:fileLimit,n:detail.files.length})}</button>}
        {detail&&detail.total>detail.files.length&&<small>{t("gitHistory.fileLimit",{n:detail.files.length})}</small>}
      </div></section>}
    {guide&&<Modal onClose={()=>showGuide(false)} tier="modal" overlayClassName="gh-overlay"><section className="gh-dialog gm-panel gm-guide-panel" role="dialog" aria-modal="true" aria-labelledby="gh-guide-title"><header className="gh-header"><div><p className="gh-kicker">GIT / FIELD GUIDE</p><h2 id="gh-guide-title">{mt("guide")}</h2></div><button type="button" className="gh-close" onClick={()=>showGuide(false)} aria-label={mt("back")}>×</button></header><GitGraphGuide/></section></Modal>}
    {merge&&<Suspense fallback={<p role="status" className="gh-message">{mt("loading")}</p>}><MergePanel projectId={projectId} sessionId={sessionId} tip={merge} sourceHint={scope?.kind==="local"?scope.name:undefined} targetHint={data?.branch??undefined} onClose={()=>showMerge(undefined)} onComplete={oid=>{showMerge(undefined);locateVersion(oid)}}/></Suspense>}
  </section></Modal>;
}

/** Own scroll state here: panning cannot re-render the inspector, branch picker or modal. */
function HistorySurface({scroller,graph,scale,pageStart,selected,headOid,byHead,pick,step}:{scroller:React.RefObject<HTMLDivElement|null>;graph:ReturnType<typeof projectHistory>;scale:number;pageStart:number;selected:string;headOid:string|null;byHead:Map<string,HistoryWorkspace[]>;pick:(id:string)=>void;step:(id:string,n:number)=>void}){
  const drag=useRef<{id:number;x:number;y:number;left:number;top:number}|null>(null);
  const canvas=useRef<HTMLDivElement>(null);
  function finishPan(el:HTMLDivElement,id:number){
    if(drag.current?.id!==id)return;
    drag.current=null;
    delete el.dataset.panning;
    if(el.hasPointerCapture(id))el.releasePointerCapture(id);
  }
  useEffect(()=>{
    const stop=()=>{const el=canvas.current,d=drag.current;if(el&&d)finishPan(el,d.id)};
    window.addEventListener("blur",stop);
    return()=>{window.removeEventListener("blur",stop);stop()};
  },[]);
  const [view,setView]=useState<GraphViewport>({left:0,top:0,width:1200,height:340});
  useLayoutEffect(()=>{
    const el=scroller.current;if(!el)return;
    let frame=0,last:GraphViewport|undefined;
    const measure=()=>{frame=0;const value=viewportTile({left:el.scrollLeft,top:el.scrollTop,width:el.clientWidth,height:el.clientHeight});if(last&&last.left===value.left&&last.top===value.top&&last.width===value.width&&last.height===value.height)return;last=value;setView(value)};
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(measure)};
    measure();el.addEventListener("scroll",schedule,{passive:true});const obs=new ResizeObserver(schedule);obs.observe(el);
    return()=>{el.removeEventListener("scroll",schedule);obs.disconnect();cancelAnimationFrame(frame)};
  },[scroller]);
  const paint=graphPaintBounds(graph,view);
  const visible=useMemo(()=>visibleHistory(graph,view,selected),[graph,view,selected]);
  const currentPoint=graph.points.find(p=>p.commit.id===selected);
  const px=currentPoint?.x,py=currentPoint?.y, lastRevealed=useRef<string | undefined>(undefined);
  useLayoutEffect(()=>{const el=scroller.current,key=pageStart+":"+selected;if(!el||px===undefined||py===undefined)return;
    const reveal=()=>{
      if(px-76<el.scrollLeft||px+76>el.scrollLeft+el.clientWidth)el.scrollLeft=px-el.clientWidth*.74;
      if(py-26<el.scrollTop||py+76>el.scrollTop+el.clientHeight)el.scrollTop=py-el.clientHeight*.4;
    };
    if(lastRevealed.current!==key){lastRevealed.current=key;reveal()}
    let width=el.clientWidth,height=el.clientHeight;
    const observer=new ResizeObserver(()=>{
      const wasInView=px>=el.scrollLeft&&px<=el.scrollLeft+width&&py>=el.scrollTop&&py<=el.scrollTop+height;
      if(wasInView&&(el.clientWidth<width||el.clientHeight<height))reveal();
      width=el.clientWidth;height=el.clientHeight;
    });
    observer.observe(el);return()=>observer.disconnect();
  },[scroller,pageStart,selected,px,py]);
  return <div ref={scroller} className="gh-scroll">
        <div ref={canvas} className="gh-canvas"
          onPointerDown={e=>{
            // The browser owns the scrollbar. Only canvas descendants may start a pan.
            const el=scroller.current;if(!el||e.pointerType!=="mouse"||e.button!==0||!e.isPrimary||(e.target as Element).closest("button"))return;
            if(drag.current)finishPan(e.currentTarget,drag.current.id);
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,left:el.scrollLeft,top:el.scrollTop};
            e.currentTarget.dataset.panning="true";
          }}
          onPointerMove={e=>{
            const d=drag.current,el=scroller.current;if(!d||!el||d.id!==e.pointerId)return;
            // Some native/window interactions do not deliver mouseup or lost capture.
            if((e.buttons&1)===0){finishPan(e.currentTarget,e.pointerId);return}
            el.scrollLeft=d.left+d.x-e.clientX;el.scrollTop=d.top+d.y-e.clientY;
          }}
          onPointerUp={e=>finishPan(e.currentTarget,e.pointerId)}
          onPointerCancel={e=>finishPan(e.currentTarget,e.pointerId)}
          onLostPointerCapture={e=>finishPan(e.currentTarget,e.pointerId)}
          data-count={graph.points.length} data-offset={pageStart} style={{width:graph.width,height:graph.height}}><div className="gh-paint-tile" style={{left:paint.left,top:paint.top,width:paint.width,height:paint.height}}><svg aria-hidden="true" width={paint.width} height={paint.height} className="gh-lines" viewBox={[paint.left,paint.top,paint.width,paint.height].join(" ")}>
          {visible.edges.map(e=><path key={e.child+e.parent} d={e.d} stroke={laneColor(e.lane)} strokeDasharray={e.clipped?"4 5":undefined}/>)}</svg>
          {visible.points.map(p=>{const current=p.commit.id===selected,head=p.commit.id===headOid,merge=p.commit.parents.length>1;
            return <button type="button" data-oid={p.commit.id} className={"gh-point"+(current?" selected":"")+(merge?" merge":"")+(head?" head":"")}
              key={p.commit.id} aria-pressed={current} tabIndex={current?0:-1} title={p.commit.subject+" · "+p.commit.id}
              style={{left:p.x-paint.left,top:p.y-paint.top,width:Math.min(136,136*scale),color:merge?"var(--gh-violet)":laneColor(p.lane)}} onClick={()=>pick(p.commit.id)} onKeyDown={e=>{
                const n=({ArrowLeft:1,ArrowRight:-1,Home:graph.points.length,End:-graph.points.length} as Record<string,number>)[e.key];
                if(n!==undefined){e.preventDefault();step(p.commit.id,n);}
              }}>{p.commit.refs&&<span className="gh-ref" title={p.commit.refs}>{p.commit.refs.replace(/^HEAD -> /,"")}</span>}<span className="gh-dot"/>{byHead.has(p.commit.id)&&<span className="gh-ws-count" title={t("ghw.attached",{n:byHead.get(p.commit.id)!.length})} aria-label={t("ghw.attached",{n:byHead.get(p.commit.id)!.length})}><WorkspaceGlyph/>{byHead.get(p.commit.id)!.length}</span>}<span className="gh-node-name">{p.commit.subject||p.commit.id.slice(0,8)}</span>
              <span className="gh-node-meta">{head?"HEAD · ":""}{p.commit.id.slice(0,7)}</span></button>;
          })}</div></div></div>;
}
