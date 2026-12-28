// @vitest-environment happy-dom
import { act,createElement } from "react";
import { createRoot,type Root } from "react-dom/client";
import { expect,it,vi,afterEach,beforeEach } from "vitest";
import { TurnFileChangesCard } from "../TurnFileChanges";
import { GitCommitDialog } from "./GitCommitDialog";
import { COMMITTED,OPEN_COMMIT } from "./git-commit-events";
import type { GitCommitSnapshot } from "@shared/git-commit";
import { uiI18n } from "../../lib/i18n";
vi.mock("./GitHistory", () => ({ GitHistory: ({initialCommit}: {initialCommit: string}) => createElement("p", {id:"history-fixture"}, initialCommit) }));

let host:HTMLElement, root:Root;
const scope={projectId:"project",sessionId:"session"};
const snapshot:GitCommitSnapshot={head:"abc123",revision:"rev",branch:"main",blockedReason:null,files:[
 {path:"notes",revision:"notes-rev",status:"untracked",index:"?",worktree:"?",selectable:true,reason:null},
 {path:"src/a",revision:"a-rev",status:"modified",index:".",worktree:"M",selectable:true,reason:null},
 {path:"partial",revision:"partial-rev",status:"modified",index:"M",worktree:"M",selectable:false,reason:"GIT_PARTIAL_STAGE"},
]};
const status=vi.fn(async()=>snapshot);
const diff=vi.fn(async(_id:string,{path}: {path:string})=>({path,text:"real-diff-fixture:"+path,binary:false,truncated:false}));
const save=vi.fn(async()=>({commit:"a".repeat(40)}));
const generate=vi.fn(async()=>"Fix local commit naming");
const cancel=vi.fn(async()=>{});
const generateButton=()=>document.querySelector<HTMLButtonElement>(".gc-msg-head button")!;
const mount=(touched: string[] = ["src\\a"])=>act(async()=>root.render(createElement(GitCommitDialog,{...scope,onClose:()=>{},touched})));
const primary=()=>document.querySelector<HTMLButtonElement>(".gc-primary")!;
const selectedPaths=()=>[...document.querySelectorAll<HTMLInputElement>(".gc-check input:checked")].map(input=>input.getAttribute("aria-label")?.slice("Select file: ".length));
const toggleFirst=()=>act(async()=>document.querySelector<HTMLInputElement>(".gc-check input")!.click());
const type=()=>act(async()=>{const box=document.querySelector("textarea")!;
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(box,"  my version  ");
 box.dispatchEvent(new Event("input",{bubbles:true}));});
beforeEach(async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);vi.stubGlobal("electronAPI",{platform:"win32",project:{pushPreview:vi.fn(),commitStatus:status,commitDiff:diff,commitSelected:save,commitGenerateMessage:generate,commitCancelMessage:cancel}});
 vi.clearAllMocks();await uiI18n.changeLanguage("en");host=document.body.appendChild(document.createElement("main"));root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals()});
it("shows only tracked files in the toolbar review and its total, including staged additions",async()=>{
 status.mockResolvedValueOnce({...snapshot,files:[...snapshot.files,
   {path:"new.txt",revision:"new-rev",status:"added",index:"A",worktree:".",selectable:true,reason:null}]});
 await act(async()=>root.render(createElement(GitCommitDialog,{...scope,onClose:()=>{}})));
 expect([...document.querySelectorAll<HTMLButtonElement>(".gc-file")].map(row=>row.title)).toEqual(["src/a","partial","new.txt"]);
 expect(document.querySelector(".gc-file-pane .gc-pane-title span")?.textContent).toBe("3");
 expect(selectedPaths()).toEqual([]);
});
it("shows an empty toolbar review if only untracked files remain",async()=>{
 status.mockResolvedValueOnce({...snapshot,files:snapshot.files.filter(file=>file.status==="untracked")});
 await act(async()=>root.render(createElement(GitCommitDialog,{...scope,onClose:()=>{}})));
 expect(document.querySelector(".gc-empty")?.textContent).toContain("No tracked files");
 expect(document.querySelector(".gc-file")).toBeNull();
 expect(primary().disabled).toBe(true);
});
it("preselects only selectable turn paths in the bound workspace, including new and deleted files",async()=>{
 status.mockResolvedValueOnce({...snapshot,files:[...snapshot.files,
   {path:"src/new.txt",revision:"new-rev",status:"untracked",index:"?",worktree:"?",selectable:true,reason:null},
   {path:"old.txt",revision:"old-rev",status:"deleted",index:".",worktree:"D",selectable:true,reason:null} ]});
 await mount(["src\\a","partial",".\\src\\new.txt","old.txt","missing.txt"]);
 expect(status).toHaveBeenCalledWith("project","session");
 const rows=[...document.querySelectorAll<HTMLButtonElement>(".gc-file")];
 expect(rows.map(row=>row.title)).toEqual(["src/a","partial","src/new.txt","old.txt","notes"]);
 expect(rows[0]!.textContent).toContain("Touched this turn");expect(rows[4]!.textContent).toContain("Other changes");
 expect(selectedPaths()).toEqual(["src/a","src/new.txt","old.txt"]);
 expect(document.querySelectorAll("input:disabled")).toHaveLength(1);
 expect(diff).toHaveBeenCalledExactlyOnceWith("project",{path:"src/a",revision:"a-rev"},"rev","session");
 expect(document.querySelector("pre")?.textContent).toBe("real-diff-fixture:src/a");
});
it("does not fall back to other changes when no turn path is eligible",async()=>{
 await mount(["src/A","missing.txt","partial"]);
 expect(selectedPaths()).toEqual([]);
 expect(document.querySelector(".gc-hint")?.textContent).toContain("No files from this turn");
});
it("does not mistake a literal POSIX backslash for a path separator",async()=>{
 window.electronAPI.platform="linux";
 status.mockResolvedValueOnce({...snapshot,files:[...snapshot.files,{...snapshot.files[1]!,path:"src\\a"}]});
 await mount();
 expect(selectedPaths()).toEqual(["src\\a"]);
});
it("opens a fresh, preselected local commit review from a card without a workspace toolbar",async()=>{
 await act(async()=>root.render(createElement(TurnFileChangesCard,{...scope,root:"C:\\project",summaryOnly:true,record:{
   id:"turn",anchorEntryId:"answer",expiresAt:Date.now()+60000,
   files:[{path:"src\\a",kind:"modified",added:1,removed:0,hasDiff:true}],
 }})));
 const open=host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
 expect(open?.textContent).toBe("Local commit");
 expect(status).not.toHaveBeenCalled();
 await act(async()=>{open.click();await vi.dynamicImportSettled();});
 expect(document.querySelector(".gc-dialog")).not.toBeNull();
 expect(status).toHaveBeenCalledExactlyOnceWith("project","session");
 expect(selectedPaths()).toEqual(["src/a"]);
 await toggleFirst();expect(selectedPaths()).toEqual([]);
 await act(async()=>document.querySelector<HTMLButtonElement>(".gc-close")!.click());
 await act(async()=>open.click());
 expect(selectedPaths()).toEqual(["src/a"]);
 expect(save).not.toHaveBeenCalled();
});
it("generates only on demand for checked files, then keeps commit manual",async()=>{
 await mount();expect(generate).not.toHaveBeenCalled();
 await act(async()=>generateButton().click());
 expect(generate).toHaveBeenCalledExactlyOnceWith("project",{revision:"rev",files:[{path:"src/a",revision:"a-rev"}]},expect.any(String),"session");
 expect(document.querySelector("textarea")?.value).toBe("Fix local commit naming");
 expect(primary().disabled).toBe(false);expect(save).not.toHaveBeenCalled();
});
it("preserves an existing draft until the user adopts the suggestion",async()=>{
 await mount();await type();await act(async()=>generateButton().click());
 expect(document.querySelector("textarea")?.value.trim()).toBe("my version");
 const apply=document.querySelector<HTMLButtonElement>(".gc-ai-result button")!;
 expect(apply.textContent).toBe("Use suggestion");
 await act(async()=>apply.click());
 expect(document.querySelector("textarea")?.value).toBe("Fix local commit naming");
 expect(save).not.toHaveBeenCalled();
});
it("cancels a pending suggestion on selection change and ignores its late result",async()=>{
 let finish!: (text: string) => void;
 generate.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
 await mount();await act(async()=>generateButton().click());
 expect(generateButton().disabled).toBe(true);
 await toggleFirst();expect(cancel).toHaveBeenCalledWith(expect.any(String));
 await act(async()=>finish("late response"));
 expect(document.querySelector("textarea")?.value).toBe("");expect(save).not.toHaveBeenCalled();
});
it.each([
 ["GIT_COMMIT_AI_NO_MODEL", "No AI model"],
 ["GIT_COMMIT_AI_PROVIDER:authentication", "API key invalid or expired"],
 ["GIT_COMMIT_AI_TIMEOUT", "took too long"],
 ["GIT_COMMIT_AI_OUTPUT", "did not return a complete commit subject"],
])("keeps manual commit available and explains generation error %s",async(code, message)=>{
 generate.mockRejectedValueOnce(new Error(code));
 await mount();await type();await act(async()=>generateButton().click());
 expect(document.querySelector('.gc-msg [role="alert"]')?.textContent).toContain(message);
 expect(primary().disabled).toBe(false);
});
it("requires confirmation and a message, saves once and only navigates on demand",async()=>{
 const confirmed=vi.fn(),opened=vi.fn((event: Event)=>event.preventDefault());window.addEventListener(COMMITTED,confirmed);window.addEventListener(OPEN_COMMIT,opened);
 try{
 await mount();expect(primary().disabled).toBe(true);await type();expect(primary().disabled).toBe(false);
 expect(save).not.toHaveBeenCalled();
 await toggleFirst();expect(primary().disabled).toBe(true);await toggleFirst();
 await act(async()=>{primary().click();primary().click()});expect(save).toHaveBeenCalledExactlyOnceWith("project",{revision:"rev",files:[{path:"src/a",revision:"a-rev"}],message:"my version"},"session");
 expect(document.querySelector(".gc-actions")?.textContent).not.toContain("Review push");
 expect(confirmed).toHaveBeenCalledOnce();expect(opened).not.toHaveBeenCalled();expect(document.querySelector(".gc-result")).not.toBeNull();
 await act(async()=>primary().click());expect(opened).toHaveBeenCalledOnce();
 }finally{window.removeEventListener(COMMITTED,confirmed);window.removeEventListener(OPEN_COMMIT,opened)}
});
it("opens commit history directly if no workspace toolbar handles the request",async()=>{
 await mount();await type();await act(async()=>primary().click());
 await act(async()=>{primary().click();await vi.dynamicImportSettled();});
 expect(document.querySelector("#history-fixture")?.textContent).toBe("a".repeat(40));
});
it("a stale diff on an unselected file does not disable saving the selected files",async()=>{
 await mount();await type();
 diff.mockRejectedValueOnce(new Error("GIT_STALE"));
 await act(async()=>document.querySelector<HTMLButtonElement>('.gc-file[title="notes"]')!.click());
 expect(document.querySelector(".gc-diff-hint")?.textContent).toContain("changed since review");
 expect(primary().disabled).toBe(false);
});
it("fail-closed stale revision; keeps the draft and clears selections for re-review",async()=>{
 save.mockRejectedValueOnce(new Error("GIT_STALE"));await mount();await type();await act(async()=>primary().click());
 expect(document.querySelector(".gc-alert")?.textContent).toContain("changed since review");expect(primary().disabled).toBe(true);
 await act(async()=>document.querySelector<HTMLButtonElement>(".gc-alert button")!.click());
 expect(document.querySelector("textarea")!.value.trim()).toBe("my version");expect(document.querySelectorAll("input:checked")).toHaveLength(0);
 expect(save).toHaveBeenCalledOnce();
});
it("clean snapshot cannot be committed; repository-wide operation blocks even selectable rows",async()=>{
 status.mockResolvedValueOnce({...snapshot,files:[]});await mount();expect(document.querySelector(".gc-empty")?.textContent).toContain("clean");
 expect(primary().disabled).toBe(true);await act(async()=>root.render(null));
 status.mockResolvedValueOnce({...snapshot,blockedReason:"GIT_IN_PROGRESS"});await mount();
 expect(document.querySelectorAll("input:disabled")).toHaveLength(3);expect(selectedPaths()).toEqual([]);expect(primary().disabled).toBe(true);
});
