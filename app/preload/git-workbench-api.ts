import type { IpcRenderer } from "electron";
import type { GitWorkbenchApi } from "../shared/git-workbench-api";

export function gitWorkbenchApi(ipc: Pick<IpcRenderer, "invoke">): GitWorkbenchApi {
  const invoke = ipc.invoke.bind(ipc);
  return {
    pushCount: (id, session) => invoke("project:push-count", id, session),
    pushPreview: (id, session) => invoke("project:push-preview", id, session),
    pushConfirm: (id, preview, session) => invoke("project:push-confirm", id, preview, session),
    commitCount: (id, session) => invoke("project:commit-count", id, session),
    commitStatus: (id, session) => invoke("project:commit-status", id, session),
    commitDiff: (id, file, revision, session) => invoke("project:commit-diff", id, file, revision, session),
    commitSelected: (id, request, session) => invoke("project:commit-selected", id, request, session),
    commitGenerateMessage: (id, selection, requestId, session) => invoke("project:commit-generate-message", id, selection, requestId, session),
    commitCancelMessage: requestId => invoke("project:commit-cancel-message", requestId),
    mergePreview: (id, source, target) => invoke("project:merge-preview", id, source, target),
    mergeStart: (id, pins, mode) => invoke("project:merge-start", id, pins, mode),
    mergeDrafts: id => invoke("project:merge-drafts", id),
    mergeConflict: (id, draft, path) => invoke("project:merge-conflict", id, draft, path),
    mergeResolve: (id, draft, path, choice, text, expectedRevision) => invoke("project:merge-resolve", id, draft, path, choice, text, expectedRevision),
    mergeDiff: (id, draft, path, skip) => invoke("project:merge-diff", id, draft, path, skip),
    mergeValidate: (id, draft) => invoke("project:merge-validate", id, draft),
    mergeFinish: (id, draft, expectedRevision) => invoke("project:merge-finish", id, draft, expectedRevision),
    mergeCancel: (id, draft) => invoke("project:merge-cancel", id, draft),
    mergeAiModel: id => invoke("project:merge-ai-model", id),
    mergeAiPropose: (id, ticket, path, expectedModel) => invoke("project:merge-ai-propose", id, ticket, path, expectedModel),
    mergeAiCancel: (id, ticket, path) => invoke("project:merge-ai-cancel", id, ticket, path),
  };
}