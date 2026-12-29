import {resolveSessionWorkspacePath} from "./project-workspace-bindings";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { readProjectHistory,readHistoryDetail,readHistoryBranches,readHistoryFileDiff } from "./project-history";
import { listHistoryWorkspaces, worktreeChanges, existingWorkspacePath } from "./history-workspaces";
export function registerHistoryIpc(ipcMain:Pick<IpcMain,"handle">,historyRoot:(event:IpcMainInvokeEvent,id:unknown)=>string,getGit:()=>string|undefined|Promise<string|undefined>, registerExisting?:(directory:string)=>string) {
  ipcMain.handle("project:history-workspaces", async (event,id:unknown,sid?:string)=>{
    const owner=historyRoot(event,id); const git=await getGit();
    if(historyRoot(event,id)!==owner) throw Error("Project changed");
    const root=await resolveSessionWorkspacePath(owner,sid,git); const result=await listHistoryWorkspaces(root,git);
    if(historyRoot(event,id)!==owner) throw Error("Project changed"); return result;
  });
  ipcMain.handle("project:history-workspace-changes", async (event,id:unknown,key:unknown,sid?:string)=>{
    const owner=historyRoot(event,id); const git=await getGit();
    if(historyRoot(event,id)!==owner) throw Error("Project changed");
    const root=await resolveSessionWorkspacePath(owner,sid,git); const result=await worktreeChanges(root,key,git);
    if(historyRoot(event,id)!==owner) throw Error("Project changed"); return result;
  });
  ipcMain.handle("project:history-workspace-project", async (event,id:unknown,key:unknown,sid?:string)=>{
    const owner=historyRoot(event,id); const git=await getGit();
    if(historyRoot(event,id)!==owner) throw Error("Project changed");
    const root=await resolveSessionWorkspacePath(owner,sid,git); const directory=await existingWorkspacePath(root,key,git);
    if(historyRoot(event,id)!==owner || !registerExisting) throw Error("Workspace unavailable");
    return registerExisting(directory);
  });
  ipcMain.handle("project:history-branches", async (event,id:unknown,sid?:string)=>{
    const owner=historyRoot(event,id); const git=await getGit();
    if(historyRoot(event,id)!==owner) throw Error("Project changed");
    const root=await resolveSessionWorkspacePath(owner,sid,git);
    const result=await readHistoryBranches(root,git);
    if(historyRoot(event,id)!==owner) throw Error("Project changed");
    return result;
  });
  ipcMain.handle("project:history", async (event, id: unknown, limit: number, skip?: number, tip?: string, sid?: string, query?: string) => {
    const owner=historyRoot(event,id); const git=await getGit();
    if(historyRoot(event,id)!==owner) throw Error("Project changed");
    const root=await resolveSessionWorkspacePath(owner,sid,git);
    const result = await readProjectHistory(root,limit,git,skip,tip,query);
    if (historyRoot(event,id) !== owner) throw Error("Project changed");
    return result;
  });
  ipcMain.handle("project:history-detail", async (event, id: unknown, commit: string,sid?:string) => {
    const owner=historyRoot(event,id); const git=await getGit();
    if(historyRoot(event,id)!==owner) throw Error("Project changed");
    const root=await resolveSessionWorkspacePath(owner,sid,git);
    const result = await readHistoryDetail(root,commit,git);
    if (historyRoot(event,id) !== owner) throw Error("Project changed");
    return result;
  });
  ipcMain.handle("project:history-file-diff", async (event, id: unknown, commit: string, filePath: string, sid?: string) => {
    const owner=historyRoot(event,id); const git=await getGit();
    if(historyRoot(event,id)!==owner) throw Error("Project changed");
    const root=await resolveSessionWorkspacePath(owner,sid,git);
    const result = await readHistoryFileDiff(root,commit,filePath,git);
    if (historyRoot(event,id) !== owner) throw Error("Project changed");
    return result;
  });
}
