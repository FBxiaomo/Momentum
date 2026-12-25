import {useEffect, useRef, useState} from 'react';
import {GitMergeError} from './GitMergeError';
import {useMergeCopy} from './merge-copy';

type Project = typeof window.electronAPI.project;
type Model = NonNullable<Awaited<ReturnType<Project['mergeAiModel']>>>;
type Proposal = Awaited<ReturnType<Project['mergeAiPropose']>>;

export function MergeSuggestion({projectId,draftId,path,apply,onBusy}:{projectId:string;draftId:string;path:string;apply:(value:string)=>void;onBusy:(busy:boolean)=>void}) {
  const tr=useMergeCopy();
  const [model,setModel]=useState<Model|null>(null),[proposal,setProposal]=useState<Proposal|null>(null),[busy,setBusy]=useState(false),[error,fail]=useState(''),[open,show]=useState(false);
  const live=useRef(true),locked=useRef(false);
  useEffect(()=>{live.current=true;return()=>{live.current=false}},[]);
  async function run<R,>(work:()=>Promise<R>,accept:(result:R)=>void){
    if(locked.current)return;locked.current=true;setBusy(true);onBusy(true);fail('');
    try{const result=await work();if(live.current)accept(result)}catch(e){if(live.current)fail(String(e))}finally{locked.current=false;if(live.current){setBusy(false);onBusy(false)}}
  }
  return <section className="gm-ai">
    {!open?<button className="gm-button" onClick={()=>{setModel(null);setProposal(null);show(true);void run(()=>window.electronAPI.project.mergeAiModel(projectId),setModel)}}>{tr('aiAnalyze')}</button>:
    <><div className="gm-row"><h4>{tr('aiTitle')}</h4><button className="gm-quiet" disabled={busy} onClick={()=>show(false)}>{tr('aiClose')}</button></div>
      {model&&!proposal&&<><p>{tr('aiConsent')}</p><p className="gm-route"><code>{path}</code><br/>{model.provider} / {model.modelId}{'endpoint' in model && typeof model.endpoint==='string' && <small> · {model.endpoint}</small>}</p>
      <button className="gm-primary" disabled={busy} onClick={()=>void run(()=>window.electronAPI.project.mergeAiPropose(projectId,draftId,path,model),setProposal)}>{tr('aiSend')}</button></>}
      {!busy&&!error&&!model&&<p>{tr('aiMissing')}</p>}
      {busy&&<p role="status">{tr('aiWorking')} {model&&<button className="gm-quiet" onClick={()=>void window.electronAPI.project.mergeAiCancel(projectId,draftId,path).catch(e=>fail(String(e)))}>{tr('aiCancel')}</button>}</p>}
      {error&&<div role="alert" className="gm-warning"><GitMergeError message={error}/></div>}
      {proposal&&<><p>{proposal.summary}</p>{proposal.risks.length>0&&<ul>{proposal.risks.map((r,i)=><li key={i}>{r}</li>)}</ul>}<details><summary>{tr('aiInspect')}</summary><pre>{proposal.text}</pre></details><button className="gm-button" onClick={()=>{apply(proposal.text);show(false);setProposal(null)}}>{tr('aiToEditor')}</button></>}
    </>}
  </section>;
}