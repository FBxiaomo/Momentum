// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { GitWorkspacesPage } from "./GitWorkspacesPage";
import { WORKSPACES_CHANGED } from "./git-workspaces-events";
import type { HistoryWorkspace } from "../../../../shared/history-workspaces";
import { uiI18n } from "../../lib/i18n";

it("shows separate workspaces and branches, protects checked out and dirty work, and acts only on explicit rows",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);await uiI18n.changeLanguage("zh-CN");
 const previous=window.electronAPI;
 const make=(key:string,branch:string,extra:Partial<HistoryWorkspace>={}):HistoryWorkspace=>({key,name:key,directory:"/fixture/"+key,head:"abc",branch,current:false,bare:false,detached:false,locked:false,prunable:false,...extra});
 let worktrees=[make("project","main",{current:true}),make("clean","task"),make("dirty","task-dirty"),make("foreign","external"),make("locked","locked",{locked:true})];
 let branches=["main","task","task-dirty","external","locked","merged","diverged"];
 const log=vi.fn(),saving=vi.fn(),remove=vi.fn(async(_id:string,key:string)=>{if(key==="clean"){worktrees=worktrees.filter(w=>w.key!==key);return true}throw Error("unexpected removal")});
 const deleteBranch=vi.fn(async(_id:string,branch:string)=>{if(branch==="diverged")throw Error("WORKSPACE_BRANCH_UNMERGED");branches=branches.filter(b=>b!==branch);return true});
 const project={hasGit:async()=>true,historyWorkspaces:async()=>worktrees,historyBranches:async()=>branches.map(name=>({name,kind:"local",id:"abc"})),historyWorkspaceChanges:async(_id:string,key:string)=>({state:"ready",changes:key==="dirty"?3:0}),workspaceIsManaged:async(_id:string,key:string)=>key!=="foreign",workspaceRemove:remove,workspaceDeleteBranch:deleteBranch};
 Object.assign(window,{electronAPI:{project}});
 const el=document.createElement("div"),root=createRoot(el);document.body.appendChild(el);window.addEventListener(WORKSPACES_CHANGED,log);
 const button=(key:string)=>el.querySelector<HTMLButtonElement>('[data-workspace-key="'+key+'"] button');
 const branch=(name:string)=>el.querySelector<HTMLButtonElement>('[data-branch="'+name+'"] button');
 try {
  await act(async()=>root.render(createElement(GitWorkspacesPage,{projectId:"qa",seed:{projectId:"qa",workspaceKey:"clean"},onSavingChange:saving})));
  expect(el.querySelectorAll(".settings-group")).toHaveLength(2);
  expect(el.querySelector('[data-workspace-key=clean]')?.getAttribute("data-selected")).toBe("true");
  expect(button("project")).toBeNull();expect(button("foreign")).toBeNull();expect(button("locked")).toBeNull();
  expect(button("dirty")?.disabled).toBe(true);expect(button("clean")?.disabled).toBe(false);
  expect(branch("main")).toBeNull();expect(branch("task")).toBeNull();expect(branch("merged")).not.toBeNull();
  expect(remove).not.toHaveBeenCalled();expect(deleteBranch).not.toHaveBeenCalled();
  await act(async()=>branch("diverged")!.click());expect(el.querySelector('[role=alert]')?.textContent).toContain("尚未合并");
  await act(async()=>button("clean")!.click());expect(remove).toHaveBeenCalledWith("qa","clean");expect(el.querySelector('[data-workspace-key=clean]')).toBeNull();
  expect(branch("task")).not.toBeNull();expect(log).toHaveBeenCalledTimes(1);expect(saving).toHaveBeenCalledWith(true);expect(saving).toHaveBeenCalledWith(false);
  await act(async()=>branch("merged")!.click());expect(deleteBranch).toHaveBeenCalledWith("qa","merged");expect(el.querySelector('[data-branch=merged]')).toBeNull();
 }finally{window.removeEventListener(WORKSPACES_CHANGED,log);await act(async()=>root.unmount());el.remove();Object.assign(window,{electronAPI:previous});vi.unstubAllGlobals()}
});
