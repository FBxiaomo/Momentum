import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { GitCommitDiff, GitCommitFile, GitCommitSnapshot } from "@shared/git-commit";
import { Modal } from "../ui/Modal";
import {
  COMMITTED, OPEN_COMMIT, describeCommitIssue, dispatchCommitEvent, useCommitCopy, type CommitReview,
} from "./git-commit-events";
import "./git-commit.css";

type Props = CommitReview & { onClose: () => void };
const PAGE_SIZE = 40;
// Git names are case sensitive even on hosts where the host filesystem is not.
function normalizeTurnPath(path: string) {
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}
function codeForStatus(file: GitCommitFile) {
  return file.status === "other" ? "otherStatus" : file.status;
}
function FilePath({ path }: { path: string }) {
  const split = path.lastIndexOf("/", path.length - 2);
  return <span className="gc-path">
    <span>{path.slice(split + 1)}</span>
    {split > 0 && <small><bdi>{path.slice(0, split)}</bdi></small>}
  </span>;
}
export function GitCommitDialog({ projectId, sessionId, touched, onClose }: Props) {
  const copy = useCommitCopy(), titleId = useId(), hintId = useId();
  const [snapshot, setSnapshot] = useState<GitCommitSnapshot>();
  const [selected, select] = useState<Set<string>>(() => new Set());
  const [path, preview] = useState(""), [filter, search] = useState(""), [limit, grow] = useState(PAGE_SIZE);
  const [diff, setDiff] = useState<GitCommitDiff>(), [diffError, setDiffError] = useState("");
  const [compactPane, setCompactPane] = useState<"files" | "diff">("files");
  const [message, setMessage] = useState(""), [error, setError] = useState("");
  const [epoch, reload] = useState(0), [saving, setSaving] = useState(false), [commit, saved] = useState("");
  const lock = useRef(false), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setSnapshot(undefined); select(new Set()); preview(""); setCompactPane("files"); setError(""); grow(PAGE_SIZE);
    void window.electronAPI.project.commitStatus(projectId, sessionId).then(data => {
      if (active) setSnapshot(data);
    }).catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [projectId, sessionId, epoch]);
  useEffect(() => {
    let active = true;
    setDiff(undefined); setDiffError("");
    if (path && snapshot) {
      void window.electronAPI.project.commitDiff(projectId, path, snapshot.revision, sessionId)
        .then(data => { if (active && data.path === path) setDiff(data); })
        .catch(reason => { if (active) { const issue = String(reason); if (/\bGIT_STALE\b/.test(issue)) setError(issue); else setDiffError(issue); } });
    }
    return () => { active = false; };
  }, [projectId, sessionId, snapshot, path]);
  const touchedSet = useMemo(() => new Set((touched ?? []).map(normalizeTurnPath)), [touched]);
  // Only the turn's Save version action supplies touched paths and includes untracked files.
  const files = useMemo(() => {
    const all = snapshot?.files ?? [];
    return touched ? all : all.filter(file => file.status !== "untracked");
  }, [snapshot, touched]);
  const rows = useMemo(() => {
    const match = filter.trim().toLowerCase();
    const inTurn: GitCommitFile[] = [], rest: GitCommitFile[] = [];
    for (const file of files) {
      if (match && !file.path.toLowerCase().includes(match)) continue;
      (touchedSet.has(file.path) ? inTurn : rest).push(file);
    }
    return [...inTurn, ...rest];
  }, [files, filter, touchedSet]);
  const blocked = snapshot?.blockedReason;
  const branch = snapshot?.branch ?? (snapshot ? (snapshot.head ? copy.detached : copy.noHead) : "…");
  const canSave = !!snapshot && !blocked && !saving && selected.size > 0 && !!message.trim() && !error && !commit;
  const submit = async () => {
    if (lock.current || !snapshot || !canSave) return;
    lock.current = true; setSaving(true); setError("");
    try {
      const result = await window.electronAPI.project.commitSelected(projectId, {
        revision: snapshot.revision, paths: [...selected], message: message.trim(),
      }, sessionId);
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
    select(prev => { const next = new Set(prev); if (!next.delete(file.path)) next.add(file.path); return next; });
  };
  return <Modal tier="modal" overlayClassName="gc-overlay" overlayClose={false}
    onClose={() => { if (!lock.current) onClose(); }}>
    <section className="gc-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}
      aria-describedby={!commit && files.length ? hintId : undefined}>
      <header className="gc-head">
        <h2 id={titleId}>{commit ? copy.success : copy.review}</h2>
        {!commit && <>
          <span className="gc-local">{copy.local}</span>
          <div className="gc-branch">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <circle cx="4" cy="3" r="1.6"/><circle cx="4" cy="13" r="1.6"/><circle cx="12" cy="5" r="1.6"/>
              <path d="M4 4.6v6.8m8-4.8c0 3-3 3.5-8 3.5"/>
            </svg>
            <span>{copy.target}</span><b title={branch}>{branch}</b>
          </div>
        </>}
        <button className="gc-close" type="button" aria-label={copy.close} disabled={saving} onClick={onClose}>×</button></header>
      {commit ? <>
        <div className="gc-result" role="status"><p>{copy.saved}</p><span>{copy.key}</span> <code>{commit.slice(0, 12)}</code></div>
        <footer className="gc-actions"><button type="button" onClick={onClose}>{copy.close}</button>
          <button type="button" className="gc-primary" onClick={() => {
            onClose(); dispatchCommitEvent(OPEN_COMMIT, { projectId, sessionId, commit });
          }}>{copy.history}</button></footer>
      </> : <>
        {(error || blocked) && <div role="alert" className="gc-alert">
          <span>{describeCommitIssue(error || blocked || "", copy)}</span>
          <button type="button" disabled={saving} onClick={() => reload(v => v + 1)}>{copy.retry}</button>
        </div>}
        {!snapshot ? (!error && <p className="gc-empty" role="status">{copy.reading}</p>) :
          !files.length ? <p className="gc-empty" role="status">{touched ? copy.none : copy.noneTracked}</p> : <>
            <p className="gc-hint" id={hintId}>{touched ? copy.scope : copy.scopeAll}</p>
            <div className="gc-switch">
              <button type="button" aria-pressed={compactPane === "files"} onClick={() => setCompactPane("files")}>{copy.files}</button>
              <button type="button" aria-pressed={compactPane === "diff"} disabled={!path} onClick={() => setCompactPane("diff")}>{copy.diff}</button>
            </div>
            <div className="gc-panes" data-compact-pane={compactPane} data-few={files.length <= 4}>
              <div className="gc-file-pane">
                <div className="gc-pane-title">
                  <div>{copy.files} <span>{files.length}</span></div>
                  {files.length > 8 && <input type="search" className="gc-search" aria-label={copy.search}
                    value={filter} placeholder={copy.search} onChange={e => { search(e.target.value); grow(PAGE_SIZE); }} />}
                </div>
                <ul className="gc-files" aria-label={copy.files}>{rows.slice(0, limit).map(file =>
                  <li key={file.path} className={path === file.path ? "gc-active" : ""}>
                    <div className="gc-file-line"><label className="gc-check">
                      <input type="checkbox" aria-label={copy.select + ": " + file.path} checked={selected.has(file.path)}
                        disabled={saving || !file.selectable || !!blocked} onChange={() => toggle(file)} /></label>
                      <button type="button" className="gc-file" onClick={() => { preview(file.path); setCompactPane("diff"); }} title={file.path}>
                        <FilePath path={file.path}/>
                        <small className="gc-status">{copy[codeForStatus(file)]}
                          {file.index && ![".", " ", "?"].includes(file.index) && " · " + copy.staged}
                          {touched && " · " + (touchedSet.has(file.path) ? copy.touched : copy.other)}
                        </small></button></div>
                    {!file.selectable && <small className="gc-reason">{file.reason ? describeCommitIssue(file.reason, copy) : copy.unsafe}</small>}
                  </li>)}</ul>
                {!rows.length && <p className="gc-empty">{copy.notFound}</p>}
                {rows.length > limit && <button className="gc-more" type="button" onClick={() => grow(v => v + PAGE_SIZE)}>{copy.more} · {rows.length - limit}</button>}
              </div>
              <section className="gc-diff-pane" aria-label={copy.diff}>
                <div className="gc-pane-title">
                  {copy.diff}{path && <code className="gc-filename" title={path}><bdi>{path}</bdi></code>}
                </div>
                {!path ? <p className="gc-diff-hint">{copy.pick}</p> :
                  diffError ? <p role="alert" className="gc-diff-hint">{describeCommitIssue(diffError, copy)}</p> :
                  !diff ? <p role="status" className="gc-diff-hint">{copy.reading}</p> :
                  <>{diff.truncated && <p className="gc-diff-hint">{copy.truncated}</p>}
                    {diff.text && !diff.binary ? <pre className="gc-patch" tabIndex={0}>{diff.text}</pre> :
                      <p className="gc-diff-hint">{diff.binary ? copy.binary : copy.noDiff}</p>}</>}
              </section>
            </div>
            <label className="gc-msg"><span>{copy.message}</span><textarea rows={2} maxLength={2000}
              disabled={saving} value={message} placeholder={copy.placeholder} onChange={e => setMessage(e.target.value)}/></label>
          </>}
        <footer className="gc-actions"><small>{copy.selected.replace("{n}", String(selected.size))} · {copy.hint}</small>
          <button type="button" disabled={saving} onClick={onClose}>{copy.cancel}</button>
          <button type="button" className="gc-primary" disabled={!canSave} onClick={() => void submit()}>{saving ? copy.saving : copy.submit}</button>
        </footer>
      </>}
    </section>
  </Modal>;
}
