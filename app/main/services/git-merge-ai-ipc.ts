import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import { cancellable } from "./form-assist-service";
import { getNativeConfig } from "./native-config";
import type { Store } from "./store";
import { getUiLanguageState } from "./ui-language";
import { mergeAiModelInfo, proposeMergeText, type MergeAiBackend, type ReadMergeAiConflict } from "./git-merge-ai";

const ticketId = z.string().min(1).max(160);
const relativePath = z.string().min(1).max(4096).refine(s => !s.includes("\0"));
type AuthorizedRoot = (event: IpcMainInvokeEvent, id: unknown) => string;

export function registerGitMergeAiIpc(ipc: Pick<IpcMain, "handle">, rootOf: AuthorizedRoot, store: Store, readConflict: ReadMergeAiConflict) {
  const pending = new Map<number, { ticket: string; path: string; controller: AbortController }>();
  const authorized = (event: IpcMainInvokeEvent, project: unknown) => {
    if (event.sender.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw new Error("Git project is unavailable.");
    return rootOf(event, project);
  };
  // This project-level workbench has no active chat binding. Disclose the configured
  // default route, never borrow an arbitrary last session or fallback on AI failure.
  const getBackend = async (): Promise<MergeAiBackend> => {
    const repo = await getNativeConfig(store);
    const runtime = await repo.getRuntime();
    const revision = repo.modelConfigRevision(false);
    const model = repo.getDefaultModel();
    return { runtime, model, revision, isCurrent: () => repo.modelConfigRevision(false) === revision };
  };
  ipc.handle("project:merge-ai-model", async (event, project: unknown) => {
    const root = authorized(event, project);
    const info = mergeAiModelInfo(await getBackend());
    if (authorized(event, project) !== root) throw new Error("Project changed.");
    return info;
  });
  ipc.handle("project:merge-ai-propose", async (event, project: unknown, ticketArg: unknown, pathArg: unknown, expected: unknown) => {
    const root = authorized(event, project);
    const owner = event.sender.id;
    const ticket = ticketId.parse(ticketArg), path = relativePath.parse(pathArg);
    if (pending.has(owner)) throw new Error("A merge analysis is already running.");
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]);
    const abort = () => controller.abort();
    const check = () => { if (authorized(event, project) !== root) throw new Error("Project changed."); };
    pending.set(owner, { ticket, path, controller });
    event.sender.once("destroyed", abort);
    try {
      return await proposeMergeText({ backend: await cancellable(getBackend(), signal), expected, path,
        read: () => { check(); return readConflict(root, owner, ticket, path); }, check,
        signal,
        language: getUiLanguageState(store).locale,
      });
    } finally {
      event.sender.removeListener("destroyed", abort);
      pending.delete(owner);
    }
  });
  ipc.handle("project:merge-ai-cancel", (event, project: unknown, ticket: unknown, path: unknown) => {
    authorized(event, project);
    const job = pending.get(event.sender.id);
    if (job && job.ticket === ticket && job.path === path) job.controller.abort();
  });
}
