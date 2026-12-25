import {useEffect,useState} from 'react';
import {useMergeCopy} from './merge-copy';

type Result=Awaited<ReturnType<typeof window.electronAPI.project.mergeDiff>>;
export function GitDraftDiff({projectId,draftId}:{projectId:string;draftId:string}){
  const tr=useMergeCopy();
  const [skip,setSkip]=useState(0),[path,select]=useState<string>(),[result,setResult]=useState<Result>(),[error,fail]=useState(''),[retry,setRetry]=useState(0);
  useEffect(()=>{
    let active=true;fail('');setResult(undefined);
    window.electronAPI.project.mergeDiff(projectId,draftId,path,skip).then(v=>{if(active){if(!path&&v.files.length){select(v.files[0]);return}setResult(v)}}).catch(e=>{if(active)fail(String(e))});return()=>{active=false};
  },[projectId,draftId,path,skip,retry]);
  return <div className="gm-diff">{error?<p role="alert">{error} <button className="gm-button" onClick={()=>setRetry(i=>i+1)}>{tr('retry')}</button></p>:!result?<p role="status">{tr('loading')}</p>:<><div className="gm-row"><label>{tr('files')} <select aria-label={tr('diff')} value={path??''} onChange={e=>select(e.target.value||undefined)}><option value="">{tr('placeholder')}</option>{result.files.map(f=><option key={f}>{f}</option>)}</select></label><div className="gm-flex">{skip>0&&<button className="gm-button" onClick={()=>{select(undefined);setSkip(s=>Math.max(0,s-100))}}>{tr('prev')}</button>}{skip+result.files.length<result.total&&<button className="gm-button" onClick={()=>{select(undefined);setSkip(s=>s+100)}}>{tr('page')}</button>}</div></div>
    {path&&<pre tabIndex={0}>{result.patch||tr('emptyDiff')}</pre>}{result.truncated&&<small>{tr('truncated')}</small>}</>}</div>;
}
