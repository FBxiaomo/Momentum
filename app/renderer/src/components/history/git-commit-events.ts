import { useSyncExternalStore } from "react";
import copies from "@shared/i18n/git-commit-ui.json";
import { useUiLocale } from "../../lib/i18n";

export const COMMITTED = "momentum:git-committed";
export const OPEN_COMMIT = "momentum:git-open-commit";
export const REQUEST_COMMIT = "momentum:git-review-changes";
export type CommitContext = { projectId: string; sessionId?: string };
export type CommitEvent = CommitContext & { commit: string };
export type CommitReview = CommitContext & { touched?: readonly string[] };

export const sameContext = (a: CommitContext, b: CommitContext) =>
  a.projectId === b.projectId && (a.sessionId || "") === (b.sessionId || "");

export function useCommitCopy() {
  return useUiLocale().toLowerCase().startsWith("zh") ? copies.zh : copies.en;
}
export function describeCommitIssue(message: string, copy: typeof copies.en) {
  const code = message.match(/\bGIT_[A-Z_]+\b/)?.[0];
  if (code && Object.hasOwn(copy, code)) return copy[code as keyof typeof copy];
  return message.replace(/^Error: |^Error invoking remote method '[^']+': (?:Error: )?/g, "").slice(0, 360);
}
const scopeKey = (scope: CommitContext) => JSON.stringify([scope.projectId, scope.sessionId || ""]);
const available = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; };
const notify = () => { for (const listener of listeners) listener(); };
export function registerCommitHost(scope: CommitContext) {
  const key = scopeKey(scope);
  available.set(key, (available.get(key) ?? 0) + 1);
  notify();
  return () => {
    const remaining = (available.get(key) ?? 1) - 1;
    if (remaining === 0) available.delete(key); else available.set(key, remaining);
    notify();
  };
}
export function useHasCommitHost(projectId: string | undefined, sessionId: string) {
  return useSyncExternalStore(subscribe, () => !!projectId && available.has(scopeKey({ projectId, sessionId })), () => false);
}
export function dispatchCommitEvent<T extends CommitReview | CommitEvent>(name: string, detail: T) {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}
