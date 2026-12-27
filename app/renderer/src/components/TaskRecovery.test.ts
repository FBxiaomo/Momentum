// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {ProjectWorktreeAction} from "./TaskRecovery";

it("uses compact choices and separate pickers; no workspace is created before send",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);const prev=window.electronAPI;
 const workspaces=Array.from({length:12},(_,i)=>({key:"w"+i,current:false,head:"abc",branch:"feature-"+i,name:"folder-"+i,directory:"/checkouts/"+i}));
 const project={hasGit:async()=>true,workspaceLocation:async()=>({directory:"/project",branch:"main",key:null}),historyWorkspaces:async()=>[{key:"root",current:true,head:"abc"},...workspaces],historyBranches:async()=>[{kind:"local",name:"main"},{kind:"local",name:"design"}],workspacePrepare:vi.fn(),workspaceIsManaged:async()=>true};
 const openProject=vi.fn();Object.assign(window,{electronAPI:{project,window:{openProject}}});
 const el=document.createElement("div"),root=createRoot(el),onChoose=vi.fn(),onManage=vi.fn(()=>true);document.body.appendChild(el);
 const trigger=()=>el.querySelector<HTMLButtonElement>(".ws-trigger")!;
 const rows=()=>Array.from(el.querySelectorAll<HTMLButtonElement>(".ws-row"));
 const click=async(b:HTMLElement)=>act(async()=>b.click());
 const escape=async()=>act(async()=>document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true})));
 try{
 const props={projectId:"id",root:"/project",onChoose,onManage};
 await act(async()=>root.render(createElement(ProjectWorktreeAction,props)));
 await click(trigger());
 expect(rows()).toHaveLength(4);expect(el.querySelector(".ws-panel select,.ws-panel input")).toBeNull();
 expect(el.querySelector(".ws-panel")!.textContent).not.toContain("/project");
 await click(rows()[3]!);expect(onManage).toHaveBeenCalledWith({projectId:"id",sessionId:undefined,workspaceKey:undefined});expect(el.querySelector(".ws-panel")).toBeNull();await click(trigger());
 await click(rows()[1]!);
 expect(el.querySelector(".ws-panel")?.getAttribute("data-view")).toBe("existing");
 const search=el.querySelector<HTMLInputElement>(".ws-search")!;expect(search).toBeTruthy();
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set?.call(search,"feature-11");search.dispatchEvent(new Event("input",{bubbles:true}))});
 expect(rows()).toHaveLength(1);await click(rows()[0]!);expect(onChoose).toHaveBeenCalledWith({kind:"existing",key:"w11",label:"feature-11"});
 await click(trigger());await click(rows()[2]!);
 expect(el.querySelector(".ws-panel")?.getAttribute("data-view")).toBe("new");
 await escape();expect(el.querySelector(".ws-panel")?.getAttribute("data-view")).toBe("choose");
 await click(rows()[2]!);await click(rows().find(b=>b.textContent==="design")!);
 expect(onChoose).toHaveBeenCalledWith({kind:"new",base:"design"});expect(project.workspacePrepare).not.toHaveBeenCalled();expect(openProject).not.toHaveBeenCalled();
 await click(trigger());await click(rows()[2]!);await click(rows()[0]!);expect(onChoose).toHaveBeenCalledWith({kind:"new",base:"HEAD"});
 await click(trigger());await act(async()=>document.body.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true})));expect(el.querySelector(".ws-panel")).toBeNull();
 await act(async()=>root.render(createElement(ProjectWorktreeAction,{...props,sessionId:"fixed"})));
 await click(trigger());expect(rows()).toHaveLength(1);expect(el.querySelectorAll("button[aria-pressed]").length).toBe(0);
 const manageEvent=new CustomEvent("momentum:git-manage-workspaces",{cancelable:true,detail:{projectId:"id",sessionId:"fixed",branch:"design"}});
 await act(async()=>window.dispatchEvent(manageEvent));
 expect(manageEvent.defaultPrevented).toBe(true);expect(el.querySelector(".ws-panel")).toBeNull();
 expect(onManage).toHaveBeenCalledWith({projectId:"id",sessionId:"fixed",branch:"design"});
 }finally{await act(async()=>root.unmount());el.remove();Object.assign(window,{electronAPI:prev});vi.unstubAllGlobals()}
});
