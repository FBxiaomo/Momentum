import { lazy, Suspense, useEffect, useId, useState } from "react";
import type { TurnFileChangeSummary } from "@shared/turn-file-changes";
import type { ChatMessage } from "./chat-utils";
import type { TurnPresentation } from "./chat-turn-presentation";
import { DiffView } from "./ChatBlocks";
import { useCommitCopy, type CommitReview } from "./history/git-commit-events";
import { uiText } from "../lib/i18n";

const CommitDialog = lazy(() => import("./history/GitCommitDialog").then(module => ({ default: module.GitCommitDialog })));

const NO_RECORDS: TurnFileChangeSummary[] = [];
const FILE_PREVIEW_LIMIT = 3;

export function useTurnFileChanges(root: string, sessionId: string, active: boolean): TurnFileChangeSummary[] {
  const [snapshot, setSnapshot] = useState<{ root: string; sessionId: string; rows: TurnFileChangeSummary[] }>();
  useEffect(() => {
    const api = window.electronAPI?.turnFileChanges;
    if (!active || !root || !sessionId || sessionId.startsWith("__new_") || !api) return;
    let revision = 0;
    let expiration: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const current = ++revision;
      try {
        const rows = await api.list(root, sessionId);
        if (current !== revision) return;
        clearTimeout(expiration);
        const now = Date.now();
        const visible = rows.filter(row => row.expiresAt > now);
        setSnapshot({ root, sessionId, rows: visible });
        const next = visible.reduce((earliest, row) => Math.min(earliest, row.expiresAt), Infinity);
        if (Number.isFinite(next)) expiration = setTimeout(() => {
          setSnapshot(value => value && { ...value, rows: value.rows.filter(row => row.expiresAt > Date.now()) });
          void load();
        }, Math.min(2_147_483_647, next - now + 1));
      } catch (error) {
        if (current === revision) console.warn("[turn-file-changes] 无法读取本轮变更", error);
      }
    };
    const off = api.onChange(event => {
      if (event.projectPath === root && event.sessionId === sessionId) void load();
    });
    void load();
    return () => { revision++; clearTimeout(expiration); off(); };
  }, [root, sessionId, active]);
  return snapshot?.root === root && snapshot.sessionId === sessionId ? snapshot.rows : NO_RECORDS;
}

export function turnFileChangeRows(
  messages: readonly ChatMessage[],
  turns: ReadonlyMap<number, TurnPresentation>,
  records: readonly TurnFileChangeSummary[],
) {
  const rows = new Map<number, TurnFileChangeSummary[]>();
  if (!records.length) return rows;
  const anchors = new Map<string, number>();
  messages.forEach((message, index) => {
    if (message.role === "ai" && message.entryId && !message.outOfContext) anchors.set(message.entryId, index);
  });
  for (const record of records) {
    const index = anchors.get(record.anchorEntryId);
    if (index === undefined) continue;
    const turn = turns.get(index);
    if (turn?.active) continue;
    const row = [...(turn?.finalEntries.keys() ?? [])].at(-1) ?? turn?.last ?? index;
    rows.set(row, [...(rows.get(row) ?? []), record]);
  }
  return rows;
}

export function TurnFileChangesCard({ root, projectId, sessionId, record, summaryOnly = false, onOpenFile }: {
  root: string;
  sessionId: string;
  projectId?: string;
  record: TurnFileChangeSummary;
  summaryOnly?: boolean;
  onOpenFile?: (path: string, name: string) => void;
}) {

  const commitCopy = useCommitCopy();
  const [review, setReview] = useState<CommitReview>();
  const canReview = !!window.electronAPI?.project?.commitStatus;
  const [restored, setRestored] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  async function undo(file?: string) {
    setPending(true);
    try {
      const count = await window.electronAPI.turnFileChanges?.undo(root, sessionId, record.id, file);
      if (count) {
        setRestored(old => file ? [...old, file] : record.files.map(f => f.path));
        setNotice(uiText("turnFileChanges.restored", { v0: count }));
      }
    } catch (error) { setNotice(String(error)); }
    finally { setPending(false); }
  }
  const filesId = useId();
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [diffs, setDiffs] = useState<ReadonlyMap<string, string>>();
  const hasDiff = !summaryOnly && record.files.some(file => file.hasDiff);
  useEffect(() => {
    const api = window.electronAPI?.turnFileChanges;
    if (!expanded || !hasDiff || !api) return;
    let active = true;
    void api.details(root, sessionId, record.id).then(details => {
      if (active) setDiffs(new Map(details.map(file => [file.path, file.diff])));
    }).catch(error => {
      if (active) setDiffs(new Map());
      console.warn("[turn-file-changes] 无法读取文本差异", error);
    });
    return () => { active = false; };
  }, [expanded, hasDiff, root, sessionId, record.id]);

  const title = uiText(record.source === "delegated" ? "turnFileChanges.delegatedTitle" : "turnFileChanges.title", { v0: record.files.length });
  const added = record.files.reduce((sum, file) => sum + (file.added ?? 0), 0);
  const removed = record.files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
  const partial = record.truncated || record.files.some(file =>
    file.added === null || file.removed === null || (!file.hasDiff && file.added + file.removed > 0));
  const visibleFiles = showAll ? record.files : record.files.slice(0, FILE_PREVIEW_LIMIT);
  const hiddenCount = record.files.length - FILE_PREVIEW_LIMIT;

  return (<>
    <section aria-label={title} className="turn-file-changes-card ml-[var(--chat-content-inset)] mr-[var(--chat-content-inset-right)] mt-2 min-w-0 rounded-[var(--radius-lg)] border border-border bg-surface-alt/50 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{title}</span>
          {!summaryOnly && <span className="tabular-nums text-xs"><span className="text-success">+{added}</span>{" "}<span className="text-danger">−{removed}</span></span>}
          {partial && <span className="text-xs text-text-muted">{uiText("turnFileChanges.partial")}</span>}
        </div>
        {!summaryOnly && expanded && !restored.length && !record.truncated && record.files.every(f => f.canUndo) &&
          <button type="button" disabled={pending} className="text-xs text-accent hover:underline" onClick={() => void undo()}>{uiText("turnFileChanges.undoAll")}</button>}
        <div className="ml-auto flex flex-wrap items-center gap-1">
        {hasDiff && (
          <button type="button" aria-controls={filesId} aria-expanded={expanded}
            className="turn-file-changes-action rounded-[var(--md-radius-item)] px-2 py-1 text-xs text-accent hover:bg-accent-bg focus-visible:outline focus-visible:outline-accent"
            onClick={() => setExpanded(value => !value)}>
            {uiText(expanded ? "turnFileChanges.hide" : "turnFileChanges.view")}
          </button>
        )}
        {canReview && projectId && <button type="button" aria-haspopup="dialog"
          className="turn-file-changes-action rounded-[var(--md-radius-item)] border border-border px-2 py-1 text-xs text-text-secondary hover:text-accent focus-visible:outline focus-visible:outline-accent"
          onClick={() => setReview({ projectId, sessionId, touched: record.files.map(f => f.path) })}>
          {commitCopy.save}
        </button>}
        </div>
      </div>
      {notice && <p role="status" className="px-3 pb-2 text-xs break-words">{notice}</p>}
      <ul id={filesId} className="divide-y divide-border border-t border-border">
        {visibleFiles.map(file => {
          const showDiff = hasDiff && expanded;
          const diff = showDiff ? diffs?.get(file.path) : undefined;
          const separator = root.includes("\\") ? "\\" : "/";
          const parts = file.path.split(/[\\/]/);
          const canOpen = !!root && file.kind !== "deleted" && parts.every(part => part && part !== "." && part !== ".." && !part.includes(":"));
          return (
            <li key={file.path} className="min-w-0 px-3 py-1.5">
              <div className="flex items-center gap-2 text-xs">
                {showDiff && file.canUndo && !restored.includes(file.path) &&
                  <button type="button" disabled={pending} className="text-accent hover:underline" onClick={() => void undo(file.path)}>{uiText("turnFileChanges.undo")}</button>}
                {onOpenFile && canOpen
                  ? <button type="button" className="min-w-0 flex-1 truncate rounded text-left text-link hover:underline focus-visible:outline focus-visible:outline-accent"
                      title={file.path} onClick={() => onOpenFile(`${root.replace(/[\\/]+$/, "")}${separator}${parts.join(separator)}`, parts.at(-1)!)}>{file.path}</button>
                  : <span className="min-w-0 flex-1 truncate" title={file.path}>{file.path}</span>}
                <span className="shrink-0 text-text-muted">{uiText(`turnFileChanges.kind.${file.kind}`)}</span>
                {!summaryOnly && file.added !== null && file.removed !== null && (
                  <span className="shrink-0 tabular-nums"><span className="text-success">+{file.added}</span>{" "}<span className="text-danger">−{file.removed}</span></span>
                )}
              </div>
              {showDiff && (
                <div className="mt-1 min-w-0 rounded-[var(--radius-sm)] bg-surface">
                  {diff ? <DiffView text={diff} filePath={file.path} format="unified" />
                    : <p className="px-2 py-1 text-xs text-text-muted">{uiText(file.hasDiff && !diffs ? "turnFileChanges.loading" : "turnFileChanges.unavailable")}</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {hiddenCount > 0 && (
        <button type="button" aria-controls={filesId} aria-expanded={showAll}
          className="px-3 py-2 text-xs text-accent hover:underline" onClick={() => setShowAll(value => !value)}>
          {showAll ? uiText("turnFileChanges.hideFiles") : uiText("turnFileChanges.showFiles", { v0: hiddenCount })}
        </button>
      )}
    </section>
    {review && review.projectId === projectId && review.sessionId === sessionId && <Suspense fallback={null}>
      <CommitDialog {...review} onClose={() => setReview(undefined)} />
    </Suspense>}
  </>);
}
