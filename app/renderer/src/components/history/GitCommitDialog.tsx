import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import type { GitCommitDiff, GitCommitFile, GitCommitSnapshot } from "@shared/git-commit";
import { Modal } from "../ui/Modal";
import { RoundedIcon } from "../ui/RoundedIcon";
import {
  COMMITTED, OPEN_COMMIT, describeCommitIssue, dispatchCommitEvent, useCommitCopy, type CommitReview,
} from "./git-commit-events";
import "./git-commit.css";

type Props = CommitReview & { onClose: () => void };
const PAGE_SIZE = 40;
const History = lazy(async () => ({ default: (await import("./GitHistory")).GitHistory }));
const Push = lazy(async () => ({ default: (await import("./GitPushDialog")).GitPushDialog }));

// Match exact Git paths; on POSIX a backslash can be part of a filename.
function normalizeTurnPath(path: string) {
  return (window.electronAPI.platform === "win32" ? path.replaceAll("\\", "/") : path).replace(/^\.\//, "");
}

function codeForStatus(file: GitCommitFile) {
  return file.status === "other" ? "otherStatus" : file.status;
}

function FilePath({ path }: { path: string }) {
  const split = path.lastIndexOf("/", path.length - 2);
  return (
    <span className="gc-path">
      <span>{path.slice(split + 1)}</span>
      {split > 0 && (
        <small>
          <bdi>{path.slice(0, split)}</bdi>
        </small>
      )}
    </span>
  );
}

/** 按 unified diff 行前缀高亮，同时保持 pre.textContent 与原始 diff 文本逐字符一致。 */
function ColoredPatch({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <pre className="gc-patch" tabIndex={0}>
      {lines.map((line, i) => {
        const tail = i < lines.length - 1 ? "\n" : "";
        const cls = line.startsWith("@@")
          ? "gc-patch-line gc-patch-hunk"
          : line.startsWith("+") && !line.startsWith("+++")
            ? "gc-patch-line gc-patch-add"
            : line.startsWith("-") && !line.startsWith("---")
              ? "gc-patch-line gc-patch-del"
              : line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ")
                ? "gc-patch-line gc-patch-meta"
                : "gc-patch-line";
        return (
          <span key={i} className={cls}>
            {line}
            {tail}
          </span>
        );
      })}
    </pre>
  );
}

export function GitCommitDialog({ projectId, sessionId, touched, onClose }: Props) {
  const copy = useCommitCopy();
  const titleId = useId();
  const hintId = useId();
  const messageId = useId();
  const aiHintId = useId();
  const [snapshot, setSnapshot] = useState<GitCommitSnapshot>();
  const [selected, select] = useState<Set<string>>(() => new Set());
  const [path, preview] = useState("");
  const [filter, search] = useState("");
  const [limit, grow] = useState(PAGE_SIZE);
  const [diff, setDiff] = useState<GitCommitDiff>();
  const [diffError, setDiffError] = useState("");
  const [compactPane, setCompactPane] = useState<"files" | "diff">("files");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [epoch, reload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [commit, saved] = useState("");
  const [naming, setNaming] = useState(false);
  const [suggestion, setSuggestion] = useState("");
  const [aiError, setAiError] = useState("");
  const lock = useRef(false);
  const mounted = useRef(true);
  const namingJob = useRef<string | null>(null);
  const touchedSet = useMemo(() => new Set((touched ?? []).map(normalizeTurnPath)), [touched]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setSnapshot(undefined);
    select(new Set());
    preview("");
    setCompactPane("files");
    setError("");
    grow(PAGE_SIZE);
    setNaming(false);
    setSuggestion("");
    setAiError("");
    void window.electronAPI.project
      .commitStatus(projectId, sessionId)
      .then((data) => {
        if (!active) return;
        setSnapshot(data);
        // Reloading after an error requires fresh manual review of the new snapshot.
        if (epoch === 0 && !data.blockedReason) {
          const first = data.files.filter((file) => file.selectable && touchedSet.has(file.path));
          select(new Set(first.map((file) => file.path)));
          if (first[0]) preview(first[0].path);
        }
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      });
    return () => {
      active = false;
      const requestId = namingJob.current;
      namingJob.current = null;
      if (requestId) void window.electronAPI.project.commitCancelMessage?.(requestId).catch(() => {});
    };
  }, [projectId, sessionId, epoch, touchedSet]);

  useEffect(() => {
    let active = true;
    setDiff(undefined);
    setDiffError("");
    const file = snapshot?.files.find((f) => f.path === path);
    if (file && snapshot) {
      void window.electronAPI.project
        .commitDiff(projectId, { path: file.path, revision: file.revision }, snapshot.revision, sessionId)
        .then((data) => {
          if (active && data.path === path) setDiff(data);
        })
        .catch((reason) => {
          if (active) setDiffError(String(reason));
        });
    }
    return () => {
      active = false;
    };
  }, [projectId, sessionId, snapshot, path]);

  // Only the turn's Local commit action supplies touched paths and includes untracked files.
  const files = useMemo(() => {
    const all = snapshot?.files ?? [];
    return touched ? all : all.filter((file) => file.status !== "untracked");
  }, [snapshot, touched]);

  const rows = useMemo(() => {
    const match = filter.trim().toLowerCase();
    const inTurn: GitCommitFile[] = [];
    const rest: GitCommitFile[] = [];
    for (const file of files) {
      if (match && !file.path.toLowerCase().includes(match)) continue;
      (touchedSet.has(file.path) ? inTurn : rest).push(file);
    }
    return [...inTurn, ...rest];
  }, [files, filter, touchedSet]);

  const blocked = snapshot?.blockedReason;
  const hasSelectableTurnFiles = touched && !blocked && files.some((file) => file.selectable && touchedSet.has(file.path));
  const branch = snapshot?.branch ?? (snapshot ? (snapshot.head ? copy.detached : copy.noHead) : "…");
  const reviewedSelection = snapshot && {
    revision: snapshot.revision,
    files: files.filter((file) => selected.has(file.path)).map(({ path: p, revision }) => ({ path: p, revision })),
  };
  const canReview = !!reviewedSelection && !blocked && !saving && selected.size > 0 && !error && !commit;
  const canSave = canReview && !!message.trim();

  const resetSuggestion = () => {
    const requestId = namingJob.current;
    namingJob.current = null;
    if (requestId) void window.electronAPI.project.commitCancelMessage?.(requestId).catch(() => {});
    setNaming(false);
    setSuggestion("");
    setAiError("");
  };

  const generateMessage = async () => {
    if (!canReview || !reviewedSelection || namingJob.current || lock.current) return;
    const project = window.electronAPI.project;
    if (!project.commitGenerateMessage) {
      setAiError("GIT_COMMIT_AI_RESTART");
      return;
    }
    const requestId = crypto.randomUUID();
    namingJob.current = requestId;
    setNaming(true);
    setSuggestion("");
    setAiError("");
    try {
      const result = await project.commitGenerateMessage(projectId, reviewedSelection, requestId, sessionId);
      if (namingJob.current !== requestId) return;
      if (!message.trim()) setMessage(result);
      else setSuggestion(result);
    } catch (reason) {
      if (namingJob.current !== requestId) return;
      const issue = String(reason);
      if (/\bGIT_STALE\b/.test(issue)) setError(issue);
      else if (/No handler registered/i.test(issue)) setAiError("GIT_COMMIT_AI_RESTART");
      else setAiError(issue.match(/\bGIT_COMMIT_AI_[A-Z_]+(?::[a-z_]+)?\b/)?.[0] ?? "GIT_COMMIT_AI_FAILED");
    } finally {
      if (namingJob.current === requestId) {
        namingJob.current = null;
        setNaming(false);
      }
    }
  };

  const submit = async () => {
    if (lock.current || !reviewedSelection || !canSave) return;
    resetSuggestion();
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await window.electronAPI.project.commitSelected(
        projectId,
        { ...reviewedSelection, message: message.trim() },
        sessionId,
      );
      dispatchCommitEvent(COMMITTED, { projectId, sessionId, commit: result.commit });
      if (mounted.current) saved(result.commit);
    } catch (reason) {
      if (mounted.current) setError(String(reason));
    } finally {
      lock.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  const toggle = (file: GitCommitFile) => {
    if (saving || !file.selectable || blocked) return;
    resetSuggestion();
    select((prev) => {
      const next = new Set(prev);
      if (!next.delete(file.path)) next.add(file.path);
      return next;
    });
  };

  const [next, setNext] = useState<"history" | "push">();
  if (next === "history") return <Suspense fallback={null}><History projectId={projectId} sessionId={sessionId} initialCommit={commit} onClose={onClose} /></Suspense>;
  if (next === "push") return <Suspense fallback={null}><Push projectId={projectId} sessionId={sessionId} onClose={onClose}
    onRefresh={() => dispatchCommitEvent(COMMITTED, { projectId, sessionId, commit })} /></Suspense>;
  const isCompact = !!commit || !snapshot || !files.length;

  return (
    <Modal
      tier="modal"
      overlayClassName="gc-overlay"
      overlayClose={false}
      onClose={() => {
        if (!lock.current) onClose();
      }}
    >
      <section
        className="gc-dialog"
        data-compact={isCompact || undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={!commit && files.length ? hintId : undefined}
      >
        <header className="gc-head">
          <span className="gc-head-icon" data-state={commit ? "success" : undefined} aria-hidden="true">
            {commit ? (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="m3.2 8.5 3.1 3.1 6.5-6.8" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <circle cx="4" cy="3.5" r="1.7" />
                <circle cx="4" cy="12.5" r="1.7" />
                <circle cx="12" cy="5" r="1.7" />
                <path d="M4 5.2v5.6m8-4.1c0 2.8-2.8 3.3-8 3.3" />
              </svg>
            )}
          </span>
          <h2 id={titleId}>{commit ? copy.success : copy.review}</h2>
          {!commit && (
            <>
              <span className="gc-local">{copy.local}</span>
              <div className="gc-branch">
                <span className="gc-branch-pill">
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                    <circle cx="4" cy="3.5" r="1.6" />
                    <circle cx="4" cy="12.5" r="1.6" />
                    <circle cx="12" cy="5" r="1.6" />
                    <path d="M4 5.1v5.8m8-4.3c0 2.8-2.8 3.3-8 3.3" />
                  </svg>
                  <span>{copy.target}</span>
                  <b title={branch}>{branch}</b>
                </span>
              </div>
            </>
          )}
          <button className="gc-close" type="button" aria-label={copy.close} disabled={saving} onClick={onClose}>
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M3.5 3.5l9 9m0-9-9 9" />
            </svg>
          </button>
        </header>

        {commit ? (
          <>
            <div className="gc-result" role="status">
              <p>{copy.saved}</p>
              <div className="gc-result-meta">
                <span>{copy.key}</span>
                <code>{commit.slice(0, 12)}</code>
              </div>
            </div>
            <footer className="gc-actions">
              <button type="button" onClick={onClose}>
                {copy.close}
              </button>
              <button
                type="button"
                className="gc-primary"
                onClick={() => {
                  const handled = !window.dispatchEvent(new CustomEvent(OPEN_COMMIT, {
                    cancelable: true, detail: { projectId, sessionId, commit },
                  }));
                  if (handled) onClose(); else setNext("history");
                }}
              >
                {copy.history}
              </button>
              {typeof window.electronAPI.project.pushPreview === "function" && <button type="button" onClick={() => setNext("push")}>{copy.pushReview}</button>}
            </footer>
          </>
        ) : (
          <>
            <div className="gc-body">
              {(error || blocked) && (
                <div role="alert" className="gc-alert">
                  <span>{describeCommitIssue(error || blocked || "", copy)}</span>
                  <button type="button" disabled={saving} onClick={() => reload((v) => v + 1)}>
                    {copy.retry}
                  </button>
                </div>
              )}

              {!snapshot ? (
                !error && (
                  <p className="gc-empty" role="status">
                    {copy.reading}
                  </p>
                )
              ) : !files.length ? (
                <p className="gc-empty" role="status">
                  {touched ? copy.none : copy.noneTracked}
                </p>
              ) : (
                <>
                  <p className="gc-hint" id={hintId}>
                    <svg className="gc-hint-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                      <circle cx="8" cy="8" r="6" />
                      <path d="M8 7v3.8M8 5.2h.01" />
                    </svg>
                    <span>{!touched ? copy.scopeAll : hasSelectableTurnFiles ? copy.scope : copy.noSelectableTurnFiles}</span>
                  </p>

                  <div className="gc-switch">
                    <button type="button" aria-pressed={compactPane === "files"} onClick={() => setCompactPane("files")}>
                      {copy.files}
                    </button>
                    <button type="button" aria-pressed={compactPane === "diff"} disabled={!path} onClick={() => setCompactPane("diff")}>
                      {copy.diff}
                    </button>
                  </div>

                  <div className="gc-panes" data-compact-pane={compactPane} data-few={files.length <= 4}>
                    <div className="gc-file-pane">
                      <div className="gc-pane-title">
                        <div>
                          {copy.files} <span>{files.length}</span>
                        </div>
                        {files.length > 8 && (
                          <div className="gc-search-wrap">
                            <svg className="gc-search-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                              <circle cx="7.2" cy="7.2" r="4.5" />
                              <path d="m10.7 10.7 3 3" />
                            </svg>
                            <input
                              type="search"
                              className="gc-search"
                              aria-label={copy.search}
                              value={filter}
                              placeholder={copy.search}
                              onChange={(e) => {
                                search(e.target.value);
                                grow(PAGE_SIZE);
                              }}
                            />
                          </div>
                        )}
                      </div>

                      <ul className="gc-files" aria-label={copy.files}>
                        {rows.slice(0, limit).map((file) => {
                          const isTouched = !!touched && touchedSet.has(file.path);
                          return (
                            <li key={file.path} className={path === file.path ? "gc-active" : ""}>
                              <div className="gc-file-line">
                                <label className="gc-check">
                                  <input
                                    type="checkbox"
                                    aria-label={copy.select + ": " + file.path}
                                    checked={selected.has(file.path)}
                                    disabled={saving || !file.selectable || !!blocked}
                                    onChange={() => toggle(file)}
                                  />
                                </label>
                                <button
                                  type="button"
                                  className="gc-file"
                                  onClick={() => {
                                    preview(file.path);
                                    setCompactPane("diff");
                                  }}
                                  title={file.path}
                                >
                                  <FilePath path={file.path} />
                                  <small className="gc-status" data-touched={isTouched || undefined}>
                                    {copy[codeForStatus(file)]}
                                    {file.index && ![".", " ", "?"].includes(file.index) && " · " + copy.staged}
                                    {touched && " · " + (isTouched ? copy.touched : copy.other)}
                                  </small>
                                </button>
                              </div>
                              {!file.selectable && (
                                <small className="gc-reason">{file.reason ? describeCommitIssue(file.reason, copy) : copy.unsafe}</small>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                      {!rows.length && <p className="gc-empty">{copy.notFound}</p>}
                      {rows.length > limit && (
                        <button className="gc-more" type="button" onClick={() => grow((v) => v + PAGE_SIZE)}>
                          {copy.more} · {rows.length - limit}
                        </button>
                      )}
                    </div>

                    <section className="gc-diff-pane" aria-label={copy.diff}>
                      <div className="gc-pane-title">
                        {copy.diff}
                        {path && (
                          <code className="gc-filename" title={path}>
                            <bdi>{path}</bdi>
                          </code>
                        )}
                      </div>
                      {!path ? (
                        <div className="gc-diff-empty">
                          <span className="gc-diff-empty-icon" aria-hidden="true">
                            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M5 3.5h6.5L15.5 7.5v9a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 16.5V5A1.5 1.5 0 0 1 5 3.5Z" />
                              <path d="M11 3.5v4h4M7 11.5h6M10 9v5" />
                            </svg>
                          </span>
                          <p className="gc-diff-hint">{copy.pick}</p>
                        </div>
                      ) : diffError ? (
                        <div role="alert" className="gc-diff-hint">
                          {describeCommitIssue(diffError, copy)}
                          {/\bGIT_STALE\b/.test(diffError) && (
                            <button type="button" disabled={saving} onClick={() => reload((v) => v + 1)}>
                              {copy.retry}
                            </button>
                          )}
                        </div>
                      ) : !diff ? (
                        <p role="status" className="gc-diff-hint">
                          {copy.reading}
                        </p>
                      ) : (
                        <>
                          {diff.truncated && <p className="gc-diff-hint">{copy.truncated}</p>}
                          {diff.text && !diff.binary ? (
                            <ColoredPatch text={diff.text} />
                          ) : (
                            <p className="gc-diff-hint">{diff.binary ? copy.binary : copy.noDiff}</p>
                          )}
                        </>
                      )}
                    </section>
                  </div>

                  <div className="gc-msg">
                    <div className="gc-msg-head">
                      <label htmlFor={messageId}>{copy.message}</label>
                      <button
                        type="button"
                        className="gc-ai"
                        disabled={!canReview || naming}
                        aria-describedby={aiHintId}
                        onClick={() => void generateMessage()}
                      >
                        <RoundedIcon name="autoTitle" size={14} />
                        {naming ? copy.naming : copy.generate}
                      </button>
                    </div>
                    <textarea
                      id={messageId}
                      rows={2}
                      maxLength={2000}
                      disabled={saving}
                      value={message}
                      placeholder={copy.placeholder}
                      onChange={(e) => {
                        resetSuggestion();
                        setMessage(e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && canSave) {
                          e.preventDefault();
                          void submit();
                        }
                      }}
                    />
                    <small id={aiHintId}>{copy.aiScope}</small>
                    {naming && <small role="status">{copy.naming}</small>}
                    {aiError && <small role="alert">{describeCommitIssue(aiError, copy)}</small>}
                    {suggestion && (
                      <div className="gc-ai-result" role="status">
                        <span>{suggestion}</span>
                        <button
                          type="button"
                          className="gc-ai"
                          onClick={() => {
                            setMessage(suggestion);
                            setSuggestion("");
                          }}
                        >
                          {copy.useSuggestion}
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            <footer className="gc-actions" data-has-selection={selected.size > 0 || undefined}>
              <small>
                {copy.selected.replace("{n}", String(selected.size))} · {copy.hint}
              </small>
              <button type="button" disabled={saving} onClick={onClose}>
                {copy.cancel}
              </button>
              <button type="button" className="gc-primary" disabled={!canSave} onClick={() => void submit()}>
                {saving ? copy.saving : copy.submit}
              </button>
            </footer>
          </>
        )}
      </section>
    </Modal>
  );
}
