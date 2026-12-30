// Actual renderer components, no agent, network or user settings.
import {useState,useRef} from "react";
import {createRoot} from "react-dom/client";
import {ChatInput} from "@/components/ChatInput";
import {WelcomeStage} from "@/components/light-field/WelcomeStage";
import {SettingsDialog} from "@/components/SettingsDialog";
import {Select} from "@/components/Select";
import {MlinLauncher} from "@/components/MlinLauncher";
import {ProjectTreePanel} from "@/components/ProjectTreePanel";
import {ConfirmHost} from "@/components/ui/ConfirmDialog";
import {LiveStatusText} from "@/components/LiveStatusText";
import {setCharacterDocked,setLauncherSize,saveLauncherPosition} from "@/stores/mlin-launcher-layout";
import {uiI18n} from "@/lib/i18n";
import {applyPerformanceTier,useSettingsStore} from "@/stores/settings-store";
import "@/components/project-dock.css";
import "@/index.css";
import "@/labs-new-ui.css";
import "@/context-meter.css";
import "@/fluid-frost.css";

const storage: Record<string, unknown> = {labsNewUi:false,theme:"dark"};
Object.assign(window, {
 electronAPI:{platform:"win32",settings:{get:async()=>({...storage}),set:async(k:string,v:unknown)=>{storage[k]=v},voiceInputConfigured:async()=>false,onChanged:()=>()=>{}},
 todos:{list:async()=>[],onChanged:()=>()=>{}},agent:{getModelInfo:async()=>null},provider:{onAuthEvent:()=>()=>{}},project:{list:async()=>[{id:"momentum",name:"Momentum",path:"fixture-momentum",exists:true},{id:"motide",name:"Motide",path:"fixture-motide",exists:true}],delete:async()=>{throw new Error("QA must never delete")}},conv:{list:async(path:string)=>path==="fixture-momentum"?[{sessionId:"design",title:"流光磨砂",createdAt:1,updatedAt:2},{sessionId:"git",title:"Git 工作台",createdAt:1,updatedAt:1}]:[{sessionId:"android",title:"移动端体验",createdAt:1,updatedAt:1}],messages:async()=>[]},skill:{list:async()=>[]},mcp:{list:async()=>[]},memory:{onChanged:()=>()=>{}},device:{onChanged:()=>()=>{},onPairRequest:()=>()=>{},onOnline:()=>()=>{},onOffline:()=>()=>{}},composerDraft:{read:async()=>"",save:async()=>true}},
 frostQA:{storage,applyPerformanceTier,store:useSettingsStore}
});
void uiI18n.changeLanguage("zh-CN");
setCharacterDocked(false);
setLauncherSize(88);
saveLauncherPosition({x:.91,y:.76});
applyPerformanceTier("full");
void useSettingsStore.getState().loadFromElectron();
function Fixture() {
 const [welcomeSession,setWelcomeSession]=useState("fixture");
 const [isHome,setHome]=useState(false);
 const [isSettings,setSettings]=useState(false),[textMode,setTextMode]=useState(false);
 const [showSidebar,setSidebar]=useState(false),[activeProject,setProject]=useState("momentum"),[activeSession,setSession]=useState("design"),[mlinActive,setMlinActive]=useState(false);
 Object.assign(window,{frostFixture:{setSettings,setTextMode,setSidebar,setMlinActive,setWelcomeSession,setHome}});
 const img=useRef<HTMLInputElement>(null),doc=useRef<HTMLInputElement>(null);
 return <main className="relative h-screen overflow-hidden" style={{background:"var(--color-surface-alt)",color:"var(--color-text-primary)"}}>
 {showSidebar&&<aside className="sidebar" style={{position:"absolute",inset:"0 auto 0 0",width:240,padding:12}}>
   <div className="sb-actions"><MlinLauncher name="Mlin" active={mlinActive} unread={2}
    onOpenInMainWindow={()=>setMlinActive(true)} onOpenSettings={()=>setSettings(true)}/></div>
   <ProjectTreePanel activeProjectId={activeProject} activeSessionId={activeSession}
    searchQuery="" onSelectProject={setProject} onSelectSession={(id,_path,sid)=>{setProject(id);setSession(sid);setMlinActive(false)}}
    onNewSessionInProject={()=>{}} onShowProjectFiles={()=>{}} onOpenProjectSettings={()=>setSettings(true)} onNewProject={()=>{}} onImportProject={()=>{}} />
 </aside>}
 <div className="chat-workspace absolute inset-0 flex flex-col" style={{left:showSidebar?240:0}} data-chat-view="code" data-chat-presentation="code">
  <div className="chat-messages relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
   <WelcomeStage visible={!textMode} sent={textMode} active session={welcomeSession} text="今天有什么想完成的？" inset={54} onNewProject={isHome?()=>{}:undefined}/>
   {textMode&&<div className="chat-message-content" style={{padding:36}}><article className="prose"><h2>界面验收：文本与代码保持清晰</h2><p>这里使用隔离测试文本，验证实验视觉不会把正文或代码模糊化，也不影响阅读与选择。</p><pre><code>{["const status = 'ready';","const next = { mode: 'local', branch: 'main' };","console.log(status, next);"].join("\n")}</code></pre></article></div>}
  </div>
  <div className="chat-composer-dock"><ChatInput projectPath="" draftKey="frost-qa" newConversationDraftKey="frost-empty" phase="idle" attaches={[]} setAttaches={()=>{}} onSend={()=>{}} onStop={()=>{}} onPaste={()=>{}} imgInputRef={img} docInputRef={doc} onImgChange={()=>{}} onDocChange={()=>{}} permissionMode="standard" onPermissionModeChange={()=>{}} chatModel="Momentum QA" onModelChange={()=>{}} thinkingLevel="medium" onThinkingLevelChange={()=>{}} /></div>
 </div>
 {/* The production Select is used to verify popup material and keyboard behavior. */}
 <aside style={{position:"absolute",right:16,top:12}}><Select value="a" onChange={()=>{}} options={[{value:"a",label:"测试模型 A"},{value:"b",label:"测试模型 B"}]} /></aside>
 {showSidebar&&<div style={{position:"absolute",left:276,bottom:170,zIndex:1}}><LiveStatusText text="正在查看文件 …" serif={false}/></div>}
 <ConfirmHost />
 <SettingsDialog open={isSettings} initialTab="labs" onClose={()=>setSettings(false)} />
 </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
