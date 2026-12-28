import type { GitCommitSnapshot, GitCommitDiff, GitCommitRequest, GitCommitResult, GitCommitSelection } from "./git-commit";
import type { GitMergeApi } from "./git-merge";
import type { MergeAiModel, MergeAiProposal } from "./git-merge-ai";

/** Narrow, typed surface for Git mutations and explicit merge assistance. */
export interface GitWorkbenchApi extends GitMergeApi {
  pushCount(id: string, sessionId?: string): Promise<number | null>;
  pushPreview(id: string, sessionId?: string): Promise<import("./git-push").GitPushPreview>;
  pushConfirm(id: string, preview: import("./git-push").GitPushPreview, sessionId?: string): Promise<void>;
  commitCount(id: string, sessionId?: string): Promise<number>;
  commitStatus(id: string, sessionId?: string): Promise<GitCommitSnapshot>;
  commitDiff(id: string, file: GitCommitRequest["files"][number], revision: string, sessionId?: string): Promise<GitCommitDiff>;
  commitSelected(id: string, request: GitCommitRequest, sessionId?: string): Promise<GitCommitResult>;
  commitGenerateMessage(id: string, selection: GitCommitSelection, requestId: string, sessionId?: string): Promise<string>;
  commitCancelMessage(requestId: string): Promise<void>;
  mergeAiModel(id: string): Promise<MergeAiModel | null>;
  mergeAiPropose(id: string, ticket: string, path: string, expectedModel: MergeAiModel): Promise<MergeAiProposal>;
  mergeAiCancel(id: string, ticket: string, path: string): Promise<void>;
}