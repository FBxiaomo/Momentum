import {useEffect,useRef,useState} from 'react';
import type {HistoryBranch} from '../../../../shared/project-history';
import type {MergeDraft,MergePreview} from '../../../../shared/git-merge';
import {Modal} from '../ui/Modal';
import {GitConflictFile} from './GitConflictFile';
import {GitMergeError} from './GitMergeError';
import {GitDraftDiff} from './GitDraftDiff';
import {useMergeCopy,blockerLabel} from './merge-copy';
import './git-merge.css';

type Props={projectId:string;sessionId?:string;tip:string;sourceHint?:string;targetHint?:string;onClose:()=>void;onComplete:(oid:string,target:string)=>void};
type Mode='auto'|'merge-commit';

export function GitMergePanel({projectId,sessionId,tip,sourceHint,targetHint,onClose,onComplete}:Props){
  const tr=useMergeCopy(),api=window.electronAPI.project;
  const [branches,setBranches]=useState<HistoryBranch[]>(),[drafts,setDrafts]=useState<MergeDraft[]>([]),[src,source]=useState(''),[dst,target]=useState(''),[preview,setPreview]=useState<MergePreview>(),[mode,setMode]=useState<Mode>('auto');
  const [draft,setDraft]=useState<MergeDraft>(),[path,select]=useState(''),[busy,setBusy]=useState(false),[error,fail]=useState(''),[dirty,setDirty]=useState(false),[discard,setDiscard]=useState(false),[diff,setDiff]=useState(false),[attempt,retry]=useState(0),[done,setDone]=useState<{oid:string,target:string}>();
  const [check,setCheck]=useState<Awaited<ReturnType<typeof api.mergeValidate>>>();
  const lock=useRef(false),live=useRef(true);
  useEffect(()=>{live.current=true;return()=>{live.current=false}},[]);
  useEffect(()=>{
    let active=true;setBranches(undefined);fail('');
    Promise.all([api.historyBranches(projectId,sessionId),api.mergeDrafts(projectId)]).then(([all,pending])=>{if(!active)return;const local=all.filter(b=>b.kind!=='remote'),matches=local.filter(b=>b.id===tip);
      const from=matches.find(b=>b.name===sourceHint)?.name??(matches.length===1?matches[0]!.name:'');setBranches(local);setDrafts(pending);source(from);target(targetHint!==from&&local.some(b=>b.name===targetHint)?targetHint!:'');
    }).catch(e=>{if(active)fail(String(e))});return()=>{active=false};
  },[api,projectId,sessionId,tip,sourceHint,targetHint,attempt]);
  function close(){if(busy)return;if(dirty){fail(tr('draftUnsaved'));return}onClose()}
  async function run<R,>(work:()=>Promise<R>,accept:(r:R)=>void){
    if(lock.current||busy)return;lock.current=true;setBusy(true);fail('');
    try{const value=await work();if(live.current)accept(value)}catch(e){if(live.current)fail(String(e))}finally{lock.current=false;if(live.current)setBusy(false)}
  }
  function loadDraft(d:MergeDraft){setCheck(undefined);setDraft(d);setPreview(d.preview);setDirty(false);source(d.preview.source);target(d.preview.target);select(d.unresolved[0]??d.preview.conflicts[0]?.path??'');setDiff(!d.unresolved.length);setDiscard(false);fail('')}
  function mutation(d:MergeDraft){setCheck(undefined);setDraft(d);setDirty(false);setDiff(false)}
  function changePath(value:string){if(dirty){fail(tr('draftUnsaved'));return}if(!busy){fail('');select(value)}}
  const stage=done?3:draft?2:preview?1:0;
  return <Modal onClose={close} tier="modal" overlayClose={false} overlayClassName="gh-overlay"><section role="dialog" aria-modal="true" aria-labelledby="gm-merge-heading" className="gh-dialog gm-panel">
  <header className="gh-header"><div><p className="gh-kicker">GIT / MERGE</p><h2 id="gm-merge-heading">{tr(done?'done':'title')}</h2><p className="gh-subtitle">{tr('local')}</p></div>
    <button className="gh-close" type="button" onClick={close} disabled={busy} aria-label={tr('back')}>×</button></header>
  <div className="gm-content">
  <ol className="gm-steps">{(['setup','preview','inspect'] as const).map((s,i)=><li aria-current={stage===i?'step':undefined} key={s}><span>0{i+1}</span> {tr(s)}</li>)}</ol>
  {error&&<div className="gm-warning" role="alert"><GitMergeError message={error}/>{!branches&&<button className="gm-button" onClick={()=>retry(v=>v+1)}>{tr('retry')}</button>}</div>}
  {done?<section className="gm-final"><h3>{tr('done')}</h3><p><code>{done.target}</code> · <code>{done.oid.slice(0,10)}</code></p><button className="gm-primary" onClick={()=>onComplete(done.oid,done.target)}>{tr('goto')}</button></section>:
  <>{!draft&&!preview&&<>{drafts.length>0&&<section className="gm-card"><h3>{tr('restore')}</h3>{drafts.map(d=><div key={d.id} className="gm-row"><span>{d.preview.source} → {d.preview.target}</span><button className="gm-button" disabled={busy} onClick={()=>loadDraft(d)}>{tr('resume')}</button></div>)}</section>}
  <p className="gm-lead">{tr('pick')} {tr('onlyCommits')}</p><div className="gm-pair">{(['src','dst'] as const).map(k=><label key={k}>{tr(k)}<select value={k==='src'?src:dst} disabled={busy||!branches} onChange={e=>{fail('');if(k==='src'){source(e.target.value);if(e.target.value===dst)target('')}else target(e.target.value)}}><option value="">{tr('placeholder')}</option>{branches?.filter(b=>k==='src'||b.name!==src).map(b=><option key={b.name} value={b.name}>{b.name}</option>)}</select></label>)}</div>
  <p className="gm-note">{!branches?tr('loading'):branches.length<2?tr('noRefs'):!src?tr(branches.some(b=>b.id===tip)?'multiple':'chooseSource'):tr('local')}</p><button className="gm-primary" disabled={!src||!dst||src===dst||busy} onClick={()=>void run(()=>api.mergePreview(projectId,src,dst),v=>{setPreview(v);setMode('auto')})}>{tr(busy?'progress':'preview')}</button></>}
  {preview&&<section className="gm-card"><div className="gm-row"><p className="gh-kicker">{tr(draft?'draft':'checked')}</p>{!draft&&<button className="gm-quiet" disabled={busy} onClick={()=>{setPreview(undefined);fail('')}}>{tr('change')}</button>}</div>
  <h3 className="gm-direction"><code>{preview.source}</code> <span aria-hidden="true">→</span> <code>{preview.target}</code></h3>
  <p className="gm-summary">{tr(preview.kind==='already'?'already':preview.kind==='ff'?'ff':'trueMerge')}<br/><small>{tr(preview.kind==='already'?'alreadyInfo':preview.kind==='ff'?'ffInfo':'normalInfo')}</small></p>
  {draft?.mode==='merge-commit'&&preview.kind==='ff'&&<p className="gm-note">{tr('willCommit')}</p>}
  <dl className="gm-counts">{([['incoming',preview.ahead],['files',preview.changed],[draft?'remaining':'conflicts',draft?draft.unresolved.length:preview.conflicts.length]] as const).map(([k,v])=><div key={k}><dt>{tr(k)}</dt><dd>{v}</dd></div>)}</dl>
  {preview.blockers.length>0&&<div className="gm-warning"><b>{tr('blocked')}</b><ul>{preview.blockers.map(b=><li key={b}>{tr(blockerLabel(b))}{blockerLabel(b)==='unknown'&&<code> {b}</code>}</li>)}</ul></div>}
  {!draft&&preview.kind!=='already'&&!preview.blockers.length&&<div className="gm-row">{preview.kind==='ff'&&<label>{tr('method')} <select value={mode} disabled={busy} onChange={e=>setMode(e.target.value as Mode)}><option value="auto">{tr('ffChoice')}</option><option value="merge-commit">{tr('newCommit')}</option></select></label>}<button className="gm-primary" disabled={busy} onClick={()=>void run(()=>api.mergeStart(projectId,{source:preview.source,target:preview.target,sourceOid:preview.sourceOid,targetOid:preview.targetOid},mode),loadDraft)}>{tr(busy?'progress':'prepare')}</button></div>}</section>}
  {draft&&<><p className="gm-note">{tr('reviewOnly')}</p>
  {!!draft.preview.conflicts.length&&<section className="gm-conflicts"><label className="gm-conflict-select">{tr('conflictList')} <select value={path} disabled={busy||dirty} onChange={e=>changePath(e.target.value)}>{draft.preview.conflicts.map(f=><option key={f.path} value={f.path}>{tr(draft.unresolved.includes(f.path)?'pending':'resolved')} · {f.path}</option>)}</select></label>
  {path&&<GitConflictFile key={draft.id+':'+path} projectId={projectId} draft={draft} path={path} onDraft={mutation} onDirty={setDirty} onBusy={setBusy} busy={busy}/>}</section>}
  {!draft.preview.conflicts.length&&<p className="gm-note">{tr('noConflict')}</p>}
  <details className="gm-base" open={diff} onToggle={e=>setDiff(e.currentTarget.open)}><summary>{tr('diff')}</summary>{diff&&<GitDraftDiff projectId={projectId} draftId={draft.id}/>}</details>
  <section className="gm-check"><div className="gm-row"><h4>{tr('verify')}</h4><button className="gm-button" disabled={busy||dirty||!!draft.unresolved.length} onClick={()=>void run(()=>api.mergeValidate(projectId,draft.id),setCheck)}>{tr('validate')}</button></div><p className="gm-note" role="status">{tr(check?(check.passed?'checkPassed':'checkFailed'):'noCheck')} · {tr('noTests')}</p>{!!check?.findings.length&&<pre>{check.findings.join('\n')}</pre>}</section>
  <div className="gm-final"><p>{tr('check')}</p><div className="gm-row"><button className="gm-quiet" disabled={busy} onClick={()=>setDiscard(true)}>{tr('cancel')}</button><button className="gm-primary" disabled={!!draft.unresolved.length||dirty||busy||discard} onClick={()=>void run(()=>api.mergeFinish(projectId,draft.id,draft.revision),v=>{setDone({oid:v.oid,target:draft.preview.target});window.dispatchEvent(new CustomEvent('momentum:git-committed',{detail:{projectId,sessionId,commit:v.oid}}))})}>{tr(busy?'progress':'final')}</button></div>
  {discard&&<div className="gm-warning" role="alert"><p>{tr('cancelConfirm')}</p><button className="gm-button" disabled={busy} onClick={()=>setDiscard(false)}>{tr('keep')}</button> <button className="gm-button" disabled={busy} onClick={()=>void run(()=>api.mergeCancel(projectId,draft.id),()=>{setDraft(undefined);setPreview(undefined);setDiscard(false);setDirty(false);retry(v=>v+1)})}>{tr('yesCancel')}</button></div>}</div></>}
  </>}</div></section></Modal>;
}
