import type { GitCommitSnapshot, GitCommitDiff, GitCommitRequest, GitCommitResult } from "./git-commit";
import type { GitMergeApi } from "./git-merge";
import type { MergeAiModel, MergeAiProposal } from "./git-merge-ai";

/** Narrow, typed surface for Git mutations and explicit merge assistance. */
export interface GitWorkbenchApi extends GitMergeApi {
  commitCount(id: string, sessionId?: string): Promise<number>;
  commitStatus(id: string, sessionId?: string): Promise<GitCommitSnapshot>;
  commitDiff(id: string, path: string, revision: string, sessionId?: string): Promise<GitCommitDiff>;
  commitSelected(id: string, request: GitCommitRequest, sessionId?: string): Promise<GitCommitResult>;
  mergeAiModel(id: string): Promise<MergeAiModel | null>;
  mergeAiPropose(id: string, ticket: string, path: string, expectedModel: MergeAiModel): Promise<MergeAiProposal>;
  mergeAiCancel(id: string, ticket: string, path: string): Promise<void>;
}