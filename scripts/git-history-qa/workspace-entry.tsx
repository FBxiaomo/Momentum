// Offline shell around the actual composer and workspace controls. No model or network.
import {useState,useRef} from "react";
import {createRoot} from "react-dom/client";
import {ProjectWorktreeAction} from "../../app/renderer/src/components/TaskRecovery";
import {ChatInput} from "../../app/renderer/src/components/ChatInput";
import type {WorkspaceChoice} from "../../app/shared/workspace-choice";
import "../../app/renderer/src/index.css";
import "../../app/renderer/src/labs-new-ui.css";
function Fixture(){
 const [choice,setChoice]=useState<WorkspaceChoice>({kind:"local"}),[sid,setSid]=useState<string>(),[busy,spin]=useState(false);
 const img=useRef<HTMLInputElement>(null),doc=useRef<HTMLInputElement>(null);
 return <main style={{padding:"24px 36px",height:"100vh",display:"flex",flexDirection:"column",justifyContent:"flex-end",background:"var(--color-surface-alt)",color:"var(--color-text-primary)"}}>
 <div style={{position:"absolute",top:25,left:36,fontSize:13,color:"var(--color-text-muted)"}}>Momentum　/　Git 工作区验收</div>
 <ProjectWorktreeAction root="fixture-repo" projectId="workspace-qa" sessionId={sid} choice={choice} onChoose={setChoice} busy={busy}/>
 <ChatInput projectPath="fixture-repo" draftKey="qa-draft" newConversationDraftKey="qa-new" phase="idle" attaches={[]} setAttaches={()=>{}} onSend={async(_text,accept)=>{
 spin(true);try{const wp=await window.electronAPI.project.workspacePrepare("workspace-qa",choice,crypto.randomUUID());const r=await window.electronAPI.agent.sendMessage("fixture-repo","fixture only",{workspaceKey:wp.key??undefined,workspaceProjectId:"workspace-qa"});setSid(r.sessionId);accept()}finally{spin(false)}
 }} onStop={()=>{}} onPaste={()=>{}} imgInputRef={img} docInputRef={doc} onImgChange={()=>{}} onDocChange={()=>{}} permissionMode="standard" onPermissionModeChange={()=>{}} chatModel="QA" onModelChange={()=>{}} thinkingLevel="medium" onThinkingLevelChange={()=>{}} />
 </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
