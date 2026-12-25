import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { readGitCommitCount, readGitCommitStatus, readGitCommitDiff, saveGitCommit } from "./git-commit";

type ResolveRoot = (event: IpcMainInvokeEvent, id: unknown, sessionId?: unknown) => string | Promise<string>;
export function registerGitCommitIpc(
  ipcMain: Pick<IpcMain, "handle">, resolveRoot: ResolveRoot,
  git: () => string | undefined, assertWritable: (root: string) => void | Promise<void>, reserve?: (root:string)=>()=>void,
) {
  ipcMain.handle("project:commit-count", async (event, id: unknown, sessionId?: unknown) => {
    const root = await resolveRoot(event, id, sessionId);
    const result = await readGitCommitCount(root, git());
    if (await resolveRoot(event, id, sessionId) !== root) throw Error("GIT_STALE");
    return result;
  });
  ipcMain.handle("project:commit-status", async (event, id: unknown, sessionId?: unknown) => {
    const root = await resolveRoot(event, id, sessionId);
    const result = await readGitCommitStatus(root, git());
    if (await resolveRoot(event, id, sessionId) !== root) throw Error("GIT_STALE");
    return result;
  });
  ipcMain.handle("project:commit-diff", async (event, id: unknown, file: unknown, revision: unknown, sessionId?: unknown) => {
    const root = await resolveRoot(event, id, sessionId);
    const result = await readGitCommitDiff(root, file, revision, git());
    if (await resolveRoot(event, id, sessionId) !== root) throw Error("GIT_STALE");
    return result;
  });
  ipcMain.handle("project:commit-selected", async (event, id: unknown, request: unknown, sessionId?: unknown) => {
    const root = await resolveRoot(event, id, sessionId);
    return saveGitCommit(root, request, git(), async () => {
      if (await resolveRoot(event, id, sessionId) !== root) throw Error("GIT_STALE");
      await assertWritable(root);
    },reserve);
  });
}
