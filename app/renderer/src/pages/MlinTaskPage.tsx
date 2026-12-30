import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ChatPanel } from "../components/ChatPanel";
import { WindowControls } from "../components/WindowControls";
import { uiText, useUiLocale } from "../lib/i18n";
import { prepareMlinTask } from "../lib/mlin-project-task";

export function MlinTaskPage() {
  useUiLocale();const nav=useNavigate(); const {projectId,todoId,createdAt}=useParams();
  const [task,setTask]=useState<{path:string;name:string;scope:string;sid?:string;title:string}>();
  const [error,setError]=useState("");
  useEffect(()=>{
    let live=true;setTask(undefined);setError("");
    void prepareMlinTask(window.electronAPI,localStorage,projectId??"",Number(todoId),Number(createdAt)).then(value=>{if(live)setTask(value);},e=>{if(live)setError(e instanceof Error?e.message:String(e));});
    return ()=>{live=false;};
  },[projectId,todoId,createdAt]);
  return <main className="h-screen flex flex-col bg-surface min-h-0"><div className="tabbar-v3"><WindowControls/></div>
    <header className="flex gap-3 items-center shrink-0 border-b border-divider px-3 py-2"><button type="button" className="settings-action shrink-0" onClick={()=>nav(-1)}>{uiText("mlin.work.back")}</button><div className="min-w-0"><strong className="block truncate">{task?.name} {task?.title}</strong><small>{uiText("mlin.work.sendHint")}</small></div></header>
    {error && <p role="alert" className="p-4 text-danger">{error}</p>}
    {task && <div className="relative flex-1 min-h-0"><ChatPanel key={task.scope} active projectId={projectId} projectPath={task.path} draftScope={task.scope} sessionId={task.sid} tabId={task.scope} onFirstSendReceipt={sid=>{
      try{localStorage.setItem(task.scope+":session",sid);}catch{setError(uiText("mlin.work.linkFailed"));}
    }} onSessionCreated={sid=>{
      setTask(prev=>prev?{...prev,sid}:prev);
    }}/></div>}</main>;
}
