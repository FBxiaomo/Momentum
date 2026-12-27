// @vitest-environment happy-dom
import { act,createElement } from "react";
import { createRoot,type Root } from "react-dom/client";
import { expect,it,vi,afterEach,beforeEach } from "vitest";
import { GitCommitDialog } from "./GitCommitDialog";
import { COMMITTED,OPEN_COMMIT } from "./git-commit-events";
import type { GitCommitSnapshot } from "@shared/git-commit";
import { uiI18n } from "../../lib/i18n";

let host:HTMLElement, root:Root;
const scope={projectId:"project",sessionId:"session"};
const snapshot:GitCommitSnapshot={head:"abc123",revision:"rev",branch:"main",blockedReason:null,files:[
 {path:"notes",status:"untracked",index:"?",worktree:"?",selectable:true,reason:null},
 {path:"src/a",status:"modified",index:".",worktree:"M",selectable:true,reason:null},
 {path:"partial",status:"modified",index:"M",worktree:"M",selectable:false,reason:"GIT_PARTIAL_STAGE"},
]};
const status=vi.fn(async()=>snapshot);
const diff=vi.fn(async(_id:string,path:string)=>({path,text:"real-diff-fixture:"+path,binary:false,truncated:false}));
const save=vi.fn(async()=>({commit:"a".repeat(40)}));
const mount=()=>act(async()=>root.render(createElement(GitCommitDialog,{...scope,onClose:()=>{},touched:["src\\a"]})));
const primary=()=>document.querySelector<HTMLButtonElement>(".gc-primary")!;
const pick=()=>act(async()=>document.querySelector<HTMLInputElement>(".gc-check input")!.click());
const type=()=>act(async()=>{const box=document.querySelector("textarea")!;
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(box,"  my version  ");
 box.dispatchEvent(new Event("input",{bubbles:true}));});
beforeEach(async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);vi.stubGlobal("electronAPI",{project:{commitStatus:status,commitDiff:diff,commitSelected:save}});
 vi.clearAllMocks();await uiI18n.changeLanguage("en");host=document.body.appendChild(document.createElement("main"));root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals()});
it("shows only tracked files in the toolbar review and its total, including staged additions",async()=>{
 status.mockResolvedValueOnce({...snapshot,files:[...snapshot.files,
   {path:"new.txt",status:"added",index:"A",worktree:".",selectable:true,reason:null}]});
 await act(async()=>root.render(createElement(GitCommitDialog,{...scope,onClose:()=>{}})));
 expect([...document.querySelectorAll<HTMLButtonElement>(".gc-file")].map(row=>row.title)).toEqual(["src/a","partial","new.txt"]);
 expect(document.querySelector(".gc-file-pane .gc-pane-title span")?.textContent).toBe("3");
});
it("shows an empty toolbar review if only untracked files remain",async()=>{
 status.mockResolvedValueOnce({...snapshot,files:snapshot.files.filter(file=>file.status==="untracked")});
 await act(async()=>root.render(createElement(GitCommitDialog,{...scope,onClose:()=>{}})));
 expect(document.querySelector(".gc-empty")?.textContent).toContain("No tracked files");
 expect(document.querySelector(".gc-file")).toBeNull();
 expect(primary().disabled).toBe(true);
});
it("reviews actual bound workspace, marks turn paths but never preselects, protects partially staged files",async()=>{
 await mount();expect(status).toHaveBeenCalledWith("project","session");
 const rows=[...document.querySelectorAll<HTMLButtonElement>(".gc-file")];
 expect(rows.map(row=>row.title)).toEqual(["src/a","notes","partial"]);
 expect(rows[0]!.textContent).toContain("Touched this turn");expect(rows[1]!.textContent).toContain("Other changes");
 expect(document.querySelectorAll("input:checked")).toHaveLength(0);expect(document.querySelectorAll("input:disabled")).toHaveLength(1);
 expect(diff).not.toHaveBeenCalled();await act(async()=>rows[0]!.click());
 expect(diff).toHaveBeenCalledWith("project","src/a","rev","session");expect(document.querySelector("pre")?.textContent).toBe("real-diff-fixture:src/a");
});
it("requires explicit paths and message, saves once and only navigates on demand",async()=>{
 const confirmed=vi.fn(),opened=vi.fn();window.addEventListener(COMMITTED,confirmed);window.addEventListener(OPEN_COMMIT,opened);
 try{
 await mount();await pick();expect(primary().disabled).toBe(true);await type();expect(primary().disabled).toBe(false);
 await act(async()=>{primary().click();primary().click()});expect(save).toHaveBeenCalledExactlyOnceWith("project",{revision:"rev",paths:["src/a"],message:"my version"},"session");
 expect(confirmed).toHaveBeenCalledOnce();expect(opened).not.toHaveBeenCalled();expect(document.querySelector(".gc-result")).not.toBeNull();
 await act(async()=>primary().click());expect(opened).toHaveBeenCalledOnce();
 }finally{window.removeEventListener(COMMITTED,confirmed);window.removeEventListener(OPEN_COMMIT,opened)}
});
it("fail-closed stale revision; keeps the draft and clears selections for re-review",async()=>{
 save.mockRejectedValueOnce(new Error("GIT_STALE"));await mount();await pick();await type();await act(async()=>primary().click());
 expect(document.querySelector(".gc-alert")?.textContent).toContain("stale");expect(primary().disabled).toBe(true);
 await act(async()=>document.querySelector<HTMLButtonElement>(".gc-alert button")!.click());
 expect(document.querySelector("textarea")!.value.trim()).toBe("my version");expect(document.querySelectorAll("input:checked")).toHaveLength(0);
 expect(save).toHaveBeenCalledOnce();
});
it("clean snapshot cannot be committed; repository-wide operation blocks even selectable rows",async()=>{
 status.mockResolvedValueOnce({...snapshot,files:[]});await mount();expect(document.querySelector(".gc-empty")?.textContent).toContain("clean");
 expect(primary().disabled).toBe(true);await act(async()=>root.render(null));
 status.mockResolvedValueOnce({...snapshot,blockedReason:"GIT_IN_PROGRESS"});await mount();
 expect(document.querySelectorAll("input:disabled")).toHaveLength(3);expect(primary().disabled).toBe(true);
});
