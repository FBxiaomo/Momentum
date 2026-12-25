import {useEffect,useMemo,useRef,useState} from 'react';
import type {MergeDraft,MergeFile} from '../../../../shared/git-merge';
import {useMergeCopy} from './merge-copy';
import {markerBlocks,chooseMarker} from './merge-marker-blocks';
import {GitMergeError} from './GitMergeError';
import {MergeSuggestion} from './MergeSuggestion';

type Props={projectId:string;draft:MergeDraft;path:string;onDraft:(v:MergeDraft)=>void;onDirty:(v:boolean)=>void;onBusy:(v:boolean)=>void;busy:boolean};
export function GitConflictFile({projectId,draft,path,onDraft,onDirty,onBusy,busy}:Props){
  const tr=useMergeCopy(),api=window.electronAPI.project;
  const [file,setFile]=useState<MergeFile>(),[text,setText]=useState(''),[original,setOriginal]=useState(''),[error,fail]=useState(''),[attempt,retry]=useState(0);
  const lock=useRef(false),live=useRef(true);
  useEffect(()=>{live.current=true;return()=>{live.current=false}},[]);
  useEffect(()=>{
    let active=true;setFile(undefined);fail('');
    api.mergeConflict(projectId,draft.id,path).then(f=>{if(!active)return;setFile(f);setOriginal(f.result??'');setText(f.result??'')}).catch(e=>{if(active)fail(String(e))});
    return()=>{active=false};
  },[api,projectId,draft.id,path,attempt]);
  async function resolve(choice:'ours'|'theirs'|'manual'){
    if(lock.current||busy||!file)return;lock.current=true;onBusy(true);fail('');
    try{const d=await api.mergeResolve(projectId,draft.id,path,choice,choice==='manual'?text:undefined,draft.revision);if(live.current){onDirty(false);onDraft(d);retry(v=>v+1)}}catch(e){if(live.current)fail(String(e))}finally{lock.current=false;if(live.current)onBusy(false)}
  }
  const meta=draft.preview.conflicts.find(v=>v.path===path),editable=!!file&&!file.binary&&meta?.kind==='text';
  const blocks=useMemo(()=>editable?markerBlocks(text):[],[editable,text]),first=blocks[0];
  function edit(value:string){setText(value);onDirty(value!==original)}
  return <div className="gm-editor" aria-label={tr('resolve')}><div className="gm-row"><code>{path}</code><span className="gm-chip">{tr(draft.unresolved.includes(path)?'pending':'resolved')}</span></div>
  {error&&<div role="alert" className="gm-warning"><GitMergeError message={error}/> {!file&&<button className="gm-button" onClick={()=>retry(i=>i+1)}>{tr('retry')}</button>}</div>}
  {!file&&!error&&<p role="status">{tr('loading')}</p>}
  {file&&<>{!editable&&<p className="gm-note">{tr('binary')}</p>}
    <div className="gm-columns">
      <section><h4>{tr('ours')} <code>{draft.preview.target}</code></h4>{editable&&<pre tabIndex={0}>{file.ours??tr('absent')}</pre>}<button className="gm-button" disabled={busy||text!==original} onClick={()=>void resolve('ours')}>{tr(meta?.ours?'useOurs':'delOurs')}</button></section>
      <section className="gm-result"><h4>{tr('result')}</h4>{editable?<><textarea aria-label={tr('result')} spellCheck={false} disabled={busy} value={text} onChange={e=>edit(e.target.value)}/>{first&&<div className="gm-hunks"><p>{tr("blockCount")} · {blocks.length}</p><div className="gm-flex"><button className="gm-button" disabled={busy} onClick={()=>edit(chooseMarker(text,first,"target"))}>{tr("blockTarget")}</button><button className="gm-button" disabled={busy} onClick={()=>edit(chooseMarker(text,first,"source"))}>{tr("blockSource")}</button></div></div>}<div className="gm-flex"><button className="gm-primary" disabled={busy||/^(?:<{7,}|={7,}|>{7,})(?: |$)/m.test(text)||(!draft.unresolved.includes(path)&&text===original)} onClick={()=>void resolve('manual')}>{tr('apply')}</button>{text!==original&&<button className="gm-quiet" disabled={busy} onClick={()=>edit(original)}>{tr('undoEdit')}</button>}</div></>:<p>{tr('binary')}</p>}</section>
      <section><h4>{tr('theirs')} <code>{draft.preview.source}</code></h4>{editable&&<pre tabIndex={0}>{file.theirs??tr('absent')}</pre>}<button className="gm-button" disabled={busy||text!==original} onClick={()=>void resolve('theirs')}>{tr(meta?.theirs?'useTheirs':'delTheirs')}</button></section>
    </div>
    {editable&&<><details className="gm-base"><summary>{tr('base')}</summary><pre tabIndex={0}>{file.base??tr('absent')}</pre></details><MergeSuggestion projectId={projectId} draftId={draft.id} path={path} apply={edit} onBusy={onBusy}/></>}
  </>}</div>;
}