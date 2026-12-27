import { useEffect, useMemo, useRef, useState } from "react";
import type { HistoryWorkspace, WorkspaceChanges } from "../../../../shared/history-workspaces";
import type { HistoryBranch } from "../../../../shared/project-history";
import copies from "@shared/i18n/git-workspaces-settings.json";
import { useUiLocale } from "../../lib/i18n";
import { SettingsGroup } from "./SettingsGroup";
import { notifyWorkspaceManagementChange, type WorkspaceManagementRequest } from "./git-workspaces-events";
import "./git-workspaces-settings.css";

type Copy = typeof copies.en;
type Snapshot = { worktrees: HistoryWorkspace[]; branches: HistoryBranch[] };
type Action = { kind: "workspace"; workspaceKey: string } | { kind: "branch"; branch: string };
type RowInfo = { managed?: boolean; changes?: WorkspaceChanges };
const WORKSPACE_PAGE = 6;
const BRANCH_PAGE = 10;

function issueText(error: unknown, t: Copy) {
  const message = String(error);
  if (message.includes("WORKSPACE_HOOK_POLICY")) return t.hooks;
  if (message.includes("WORKSPACE_BRANCH_UNMERGED")) return t.unmerged;
  if (message.includes("WORKSPACE_BRANCH_CHECKED_OUT")) return t.branchInUse;
  if (message.includes("Workspace contains changed")) return t.dirtyBlocked;
  if (message.includes("Workspace conversations changed") || message.includes("Workspace changed")) return t.changed;
  if (message.includes("Not a managed workspace") || message.includes("Workspace cannot be removed")) return t.workspaceProtected;
  if (message.includes("Invalid project") || message.includes("Project changed")) return t.projectChanged;
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?|^Error: /g, "").slice(0, 320);
}

function FolderIcon() {
  return <svg width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 7.5V5a1.5 1.5 0 0 1 1.5-1.5h4l2 2H16A1.5 1.5 0 0 1 17.5 7v7A1.5 1.5 0 0 1 16 15.5H4A1.5 1.5 0 0 1 2.5 14z"/><path d="M3 8h14"/></svg>;
}
function BranchIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true"><circle cx="4" cy="3" r="1.6"/><circle cx="4" cy="13" r="1.6"/><circle cx="12" cy="5" r="1.6"/><path d="M4 4.6v6.8m8-4.8c0 3-3 3.5-8 3.5"/></svg>;
}

function Pager({ page, amount, total, onPage, t }: { page: number; amount: number; total: number; onPage: (n: number) => void; t: Copy }) {
  if (total <= amount) return null;
  const end = Math.min(total, (page + 1) * amount);
  return <div className="gwm-pager">
    <span>{page * amount + 1}–{end} / {total}</span>
    <button type="button" className="settings-action" disabled={page===0} onClick={()=>onPage(page-1)}>{t.previous}</button>
    <button type="button" className="settings-action" disabled={end===total} onClick={()=>onPage(page+1)}>{t.next}</button>
  </div>;
}

function WorkspaceRow({ projectId, workspace: w, selected, pending, epoch, onRemove, t }: {
  projectId: string; workspace: HistoryWorkspace; selected: boolean; pending: boolean; epoch: number; onRemove: () => void; t: Copy;
}) {
  const [info, setInfo] = useState<RowInfo>({});
  const unavailable = w.bare || w.prunable;
  const protectedWorkspace = w.current || unavailable || w.locked || w.detached || !w.branch;
  useEffect(()=>{
    let live=true;
    const api=window.electronAPI.project;
    setInfo({});
    if(unavailable) return;
    // 仅查询当前页六个工作区；不遍历整个仓库的所有工作树状态。
    const changes=api.historyWorkspaceChanges(projectId,w.key)
      .catch((error)=>{console.warn("Git workspace changes unavailable",error);return {state:"unavailable"} as const});
    const managed=protectedWorkspace?Promise.resolve(false):api.workspaceIsManaged(projectId,w.key)
      .catch((error)=>{console.warn("Git workspace ownership unavailable",error);return undefined});
    void Promise.all([changes,managed]).then(([value,own])=>{if(live)setInfo({changes:value,managed:own})});
    return()=>{live=false};
  },[projectId,w.key,protectedWorkspace,unavailable,epoch]);
  const changes=info.changes;
  const state=unavailable?t.unavailable:!changes?t.reading:changes.state==="unavailable"?t.statusUnavailable:changes.changes?t.changedFiles.replace("{count}",String(changes.changes)):t.clean;
  const identity=w.current?t.currentDirectory:w.bare?t.bare:w.prunable?t.missing:w.locked?t.locked:w.detached?t.detached:info.managed===false?t.unmanaged:t.isolated;
  const canRemove=!protectedWorkspace&&info.managed===true&&changes?.state==="ready"&&changes.changes===0;
  return <div className="gwm-row" data-selected={selected||undefined} data-workspace-key={w.key}>
    <span className="gwm-icon"><FolderIcon/></span>
    <div className="gwm-row-copy">
      <div className="gwm-row-name" title={w.name}>{w.current?t.currentDirectory:(w.branch??w.name)}{!w.current&&<span className="gwm-chip">{identity}</span>}</div>
      <p className="gwm-path" title={w.directory}>{w.directory}</p>
      <div className="gwm-row-meta">{w.current&&<span title={w.branch??undefined}>{t.branchLabel} {w.branch??t.noBranch}</span>}<span className={changes?.state==="ready"&&changes.changes?"gwm-dirty":""}>{state}</span></div>
    </div>
    {!protectedWorkspace&&info.managed===true&&<button type="button" data-action="remove-workspace" className="gwm-action" disabled={!canRemove||pending}
      title={!canRemove?(!changes?t.reading:changes.state==="unavailable"?t.statusUnavailable:t.dirtyBlocked):undefined} aria-label={t.remove+" "+w.name} onClick={onRemove}>{t.remove}</button>}
  </div>;
}

export function GitWorkspacesPage({ projectId,projectPath,seed,onSavingChange }: {
  projectId?: string; projectPath?: string; seed?: WorkspaceManagementRequest; onSavingChange: (saving:boolean)=>void;
}) {
  const t=useUiLocale().toLowerCase().startsWith("zh")?copies.zh:copies.en;
  const [snapshot,setSnapshot]=useState<Snapshot>(),[loadIssue,setLoadIssue]=useState(""),[epoch,setEpoch]=useState(0);
  const [noGit,setNoGit]=useState(false),[query,setQuery]=useState(""),[workspacePage,setWorkspacePage]=useState(0),[branchPage,setBranchPage]=useState(0);
  const [pending,setPending]=useState(false),[notice,setNotice]=useState<{ kind:"error"|"success"; message:string }>();
  const inFlight=useRef(false);
  const currentSeed=seed?.projectId===projectId?seed:undefined;
  useEffect(()=>{
    let live=true;
    setLoadIssue("");setSnapshot(undefined);setNoGit(false);
    if(!projectId)return;
    const api=window.electronAPI.project;
    void (async()=>{
      try {
        if(!await api.hasGit(projectId)){if(live)setNoGit(true);return}
        const [worktrees,branches]=await Promise.all([api.historyWorkspaces(projectId),api.historyBranches(projectId)]);
        if(live)setSnapshot({worktrees,branches:branches.filter(b=>b.kind==="local")});
      } catch(error) {if(live)setLoadIssue(issueText(error,t))}
    })();
    return()=>{live=false};
  },[projectId,epoch,t]);

  const filtered=useMemo(()=>{
    const needle=query.toLocaleLowerCase().trim();
    const matches=(...values:(string|null)[])=>values.some(v=>v?.toLocaleLowerCase().includes(needle));
    const worktrees=(snapshot?.worktrees??[]).filter(w=>matches(w.name,w.branch,w.directory)).sort((a,b)=>
      Number(b.current)-Number(a.current)||Number(b.key===currentSeed?.workspaceKey)-Number(a.key===currentSeed?.workspaceKey));
    const branches=(snapshot?.branches??[]).filter(b=>matches(b.name)).sort((a,b)=>
      Number(b.name===currentSeed?.branch)-Number(a.name===currentSeed?.branch));
    return {worktrees,branches};
  },[snapshot,query,currentSeed?.workspaceKey,currentSeed?.branch]);
  const branchUse=useMemo(()=>{
    const map = new Map<string,HistoryWorkspace>();
    for (const w of snapshot?.worktrees??[]) if(w.branch&&(!map.has(w.branch)||w.current)) map.set(w.branch,w);
    return map;
  },[snapshot]);
  const wsPage=Math.min(workspacePage,Math.max(0,Math.ceil(filtered.worktrees.length/WORKSPACE_PAGE)-1));
  const brPage=Math.min(branchPage,Math.max(0,Math.ceil(filtered.branches.length/BRANCH_PAGE)-1));
  async function act(action:Action){
    if(!projectId||inFlight.current)return;
    inFlight.current=true;setPending(true);onSavingChange(true);setNotice(undefined);
    try {
      const api=window.electronAPI.project;
      const ok=action.kind==="workspace"?await api.workspaceRemove(projectId,action.workspaceKey):await api.workspaceDeleteBranch(projectId,action.branch);
      if(ok){
        setNotice({kind:"success",message:action.kind==="workspace"?t.removed:t.branchRemoved});
        notifyWorkspaceManagementChange(action.kind==="workspace"?{projectId,workspaceKey:action.workspaceKey}:{projectId,branch:action.branch});
        setSnapshot(undefined);setEpoch(n=>n+1);
      }
    }catch(error){setNotice({kind:"error",message:issueText(error,t)})}
    finally{inFlight.current=false;setPending(false);onSavingChange(false)}
  }
  if(!projectId)return <p className="gwm-empty">{t.noProject}</p>;
  if(noGit)return <p className="gwm-empty">{t.noGit}</p>;
  if(loadIssue)return <div className="gwm-empty"><p role="alert">{t.loadFailed} {loadIssue}</p><button className="settings-action" type="button" onClick={()=>setEpoch(n=>n+1)}>{t.refresh}</button></div>;
  if(!snapshot)return <p className="gwm-empty" role="status">{t.reading}</p>;
  const current=snapshot.worktrees.find(w=>w.current);
  return <div className="gwm-page">
    <header className="gwm-header">
      <div><p>{t.description}</p>{!current&&projectPath&&<span title={projectPath}>{projectPath}</span>}</div>
      <button type="button" className="settings-action" onClick={()=>{setNotice(undefined);setEpoch(n=>n+1)}} disabled={pending}>{t.refresh}</button>
    </header>
    {(snapshot.worktrees.length>WORKSPACE_PAGE||snapshot.branches.length>BRANCH_PAGE)&&<input type="search" className="em-input gwm-search" value={query} aria-label={t.search} placeholder={t.search} onChange={e=>{setQuery(e.target.value);setWorkspacePage(0);setBranchPage(0)}}/>}
    {notice&&<p className={notice.kind==="error"?"settings-operation-error gwm-notice":"gwm-success gwm-notice"} role={notice.kind==="error"?"alert":"status"}>{notice.message}</p>}
    <div className="gwm-section">
      <SettingsGroup title={t.workspaces+" · "+snapshot.worktrees.length} description={t.workspaceHint}>
        {filtered.worktrees.slice(wsPage*WORKSPACE_PAGE,(wsPage+1)*WORKSPACE_PAGE).map(w=><WorkspaceRow key={w.key} projectId={projectId} workspace={w} selected={w.key===currentSeed?.workspaceKey} pending={pending} epoch={epoch}
          onRemove={()=>void act({kind:"workspace",workspaceKey:w.key})} t={t}/>)}
        {!filtered.worktrees.length&&<p className="gwm-empty">{query?t.noResults:t.noWorkspaces}</p>}
        <Pager page={wsPage} amount={WORKSPACE_PAGE} total={filtered.worktrees.length} onPage={setWorkspacePage} t={t}/>
      </SettingsGroup>
    </div>
    <div className="gwm-section">
      <SettingsGroup title={t.branches+" · "+snapshot.branches.length} description={t.branchHint}>
        {filtered.branches.slice(brPage*BRANCH_PAGE,(brPage+1)*BRANCH_PAGE).map(b=>{
          const used=branchUse.get(b.name);
          return <div className="gwm-row gwm-branch-row" key={b.name} data-branch={b.name} data-selected={b.name===currentSeed?.branch||undefined}>
            <span className="gwm-icon"><BranchIcon/></span>
            <div className="gwm-row-copy"><div className="gwm-row-name" title={b.name}>{b.name}{used?.current&&<span className="gwm-chip">{t.currentBranch}</span>}</div>
              <p className="gwm-path" title={used?.directory}>{used?used.current?t.currentBranchNote:t.inWorkspace.replace("{name}",used.name):t.notCheckedOut}</p>
            </div>
            {!used&&<button type="button" className="gwm-action" data-action="remove-branch" disabled={pending||!current?.branch} aria-label={t.delete+" "+b.name} onClick={()=>void act({kind:"branch",branch:b.name})}>{t.delete}</button>}
          </div>
        })}
        {!filtered.branches.length&&<p className="gwm-empty">{query?t.noResults:t.noBranches}</p>}
        <Pager page={brPage} amount={BRANCH_PAGE} total={filtered.branches.length} onPage={setBranchPage} t={t}/>
      </SettingsGroup>
    </div>
  </div>;
}
