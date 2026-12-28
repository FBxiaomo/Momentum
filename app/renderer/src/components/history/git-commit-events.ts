import copies from "@shared/i18n/git-commit-ui.json";
import { classifyApiError } from "@shared/api-errors";
import { appText, useUiLocale } from "../../lib/i18n";

export const COMMITTED = "momentum:git-committed";
export const OPEN_COMMIT = "momentum:git-open-commit";
export type CommitContext = { projectId: string; sessionId?: string };
export type CommitEvent = CommitContext & { commit: string };
export type CommitReview = CommitContext & { touched?: readonly string[] };

export const sameContext = (a: CommitContext, b: CommitContext) =>
  a.projectId === b.projectId && (a.sessionId || "") === (b.sessionId || "");

export function useCommitCopy() {
  return useUiLocale().toLowerCase().startsWith("zh") ? copies.zh : copies.en;
}
export function describeCommitIssue(message: string, copy: typeof copies.en) {
  const providerCode = message.match(/\bGIT_COMMIT_AI_PROVIDER:([a-z_]+)\b/)?.[1];
  if (providerCode) {
    const issue = classifyApiError({ code: providerCode });
    if (issue.code === "unknown") return copy.GIT_COMMIT_AI_FAILED;
    return [appText(issue.message), issue.hint && appText(issue.hint)].filter(Boolean).join(" · ");
  }
  const code = message.match(/\bGIT_[A-Z_]+\b/)?.[0];
  if (code && Object.hasOwn(copy, code)) return copy[code as keyof typeof copy];
  return message.replace(/^Error: |^Error invoking remote method '[^']+': (?:Error: )?/g, "").slice(0, 360);
}
export function dispatchCommitEvent(name: string, detail: CommitEvent) {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}
