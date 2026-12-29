import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import type { MergeChoice, MergeMode, MergePins } from '../../shared/git-merge';
import { GitMergeService } from './git-merge-service';
import type { Busy } from './git-merge-plumbing';
export function registerMergeIpc(ipc: Pick<IpcMain, 'handle'>, rootFor: (e: IpcMainInvokeEvent, id: unknown) => string, git: () => string | undefined, store: string, busy: Busy, reserve?: (directory: string) => () => void, prepareGit?: () => Promise<unknown>) {
    const s = new GitMergeService(store, git, busy, reserve);
    function bind<T extends unknown[], R>(name: string, fn: (root: string, check: () => void, ...args: T) => Promise<R>) {
        ipc.handle('project:merge-' + name, async (e, id: unknown, ...args: T) => {
            const root = rootFor(e, id);
            const check = () => { if (rootFor(e, id) !== root)
                throw Error('MERGE_PROJECT_CHANGED'); };
            if (prepareGit && name !== "drafts") { await prepareGit(); check(); }
            const result = await fn(root, check, ...args);
            check();
            return result;
        });
    }
    bind('preview', (root, _, source: string, target: string) => s.preview(root, source, target));
    bind('start', (root, check, p: MergePins, mode?: MergeMode) => s.start(root, p, mode, check));
    bind('drafts', (root) => s.drafts(root));
    bind('conflict', (root, _, id: string, p: string) => s.conflict(root, id, p));
    bind('resolve', (root, check, id: string, p: string, c: MergeChoice, t?: string, revision?: number) => s.resolve(root, id, p, c, t, check, revision));
    bind('diff', (root, _, id: string, p?: string, skip?: number) => s.diff(root, id, p, skip));
    bind('validate', (root, _, id: string) => s.validate(root, id));
    bind('finish', (root, check, id: string, revision?: number) => s.finish(root, id, check, revision));
    bind('cancel', (root, check, id: string) => s.cancel(root, id, check));
    return s;
}
