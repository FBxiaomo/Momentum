import { useEffect, useId, useRef, useState } from "react";
import type { GitPushPreview } from "@shared/git-push";
import copies from "@shared/i18n/git-push-ui.json";
import { useUiLocale } from "../../lib/i18n";
import { Modal } from "../ui/Modal";
import "./git-commit.css";
import "./git-push.css";

type Props = { projectId: string; sessionId?: string; onClose: () => void; onRefresh: () => void };
type CopyKey = keyof typeof copies.en;

function issue(reason: unknown, fallback: CopyKey): CopyKey {
  const code = String(reason).match(/\bGIT_[A-Z_]+\b/)?.[0];
  return code && Object.hasOwn(copies.en, code) ? code as CopyKey : fallback;
}

function repository(address: string) {
  return address.split(/[?#]/, 1)[0]!.replace(/^([a-z][\w+.-]*:\/\/)?[^/]*@/i, "$1");
}

export function GitPushDialog(props: Props) {
  return <PushReview key={JSON.stringify([props.projectId, props.sessionId])} {...props} />;
}

function PushReview({ projectId, sessionId, onClose, onRefresh }: Props) {
  const copy = useUiLocale().toLowerCase().startsWith("zh") ? copies.zh : copies.en;
  const titleId = useId();
  const [revision, reload] = useState(0);
  const [preview, setPreview] = useState<GitPushPreview>();
  const [error, setError] = useState<CopyKey>();
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const lock = useRef(false);

  useEffect(() => {
    let active = true;
    void window.electronAPI.project.pushPreview(projectId, sessionId).then(
      data => { if (active) setPreview(data); },
      reason => { if (active) setError(issue(reason, "failed")); },
    );
    return () => { active = false; };
  }, [projectId, sessionId, revision]);

  function checkAgain() {
    setPreview(undefined);
    setError(undefined);
    reload(n => n + 1);
  }

  function close() {
    if (!lock.current) onClose();
  }

  async function confirm() {
    if (lock.current || done || error || preview?.state !== "ready" || !preview.commits.length) return;
    lock.current = true;
    setSending(true);
    try {
      await window.electronAPI.project.pushConfirm(projectId, preview, sessionId);
    } catch (reason) {
      // A transport failure can occur after the remote accepted the push.
      setPreview(undefined);
      setError(issue(reason, "GIT_PUSH_UNKNOWN"));
      return;
    } finally {
      lock.current = false;
      setSending(false);
    }
    setDone(true);
    onRefresh();
  }

  return (
    <Modal tier="modal" overlayClassName="gc-overlay" overlayClose={false} onClose={close}>
      <section className="gc-dialog gp-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="gc-head">
          <span className="gc-head-icon" data-state={done ? "success" : undefined} aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d={done ? "M3 8l3 3 7-7" : "M8 11V2m-4 4 4-4 4 4M2 11v3h12v-3"} />
            </svg>
          </span>
          <h2 id={titleId}>{copy.title}</h2>
          <button className="gc-close" type="button" aria-label={copy.close} disabled={sending} onClick={close}>×</button>
        </header>
        <div className="gp-content">
          {done ? <strong role="status">{copy.success}</strong> : error ? (
            <div className="gc-alert" role="alert">{copy[error]}</div>
          ) : !preview ? <span role="status">{copy.loading}</span> : (
            <>
              <dl>
                <dt>{copy.repository}</dt><dd>{repository(preview.destination)}</dd>
                <dt>{copy.remote}</dt><dd>{preview.remote}</dd>
                <dt>{copy.branch}</dt><dd>{preview.branch}</dd>
                <dt>{copy.target}</dt><dd>{preview.target}</dd>
              </dl>
              {preview.state !== "ready" && <strong role="status">{copy[preview.state]}</strong>}
              <strong>{copy.count.replace("{n}", String(preview.commits.length))}</strong>
              <p>{copy.scope}</p>
              {preview.commits.length > 0 && (
                <ol tabIndex={0}>
                  {preview.commits.map(({ id, subject }) => (
                    <li key={id}><code title={id}>{id.slice(0, 10)}</code><bdi>{subject}</bdi></li>
                  ))}
                </ol>
              )}
            </>
          )}
        </div>
        <footer className="gc-actions">
          <button type="button" disabled={sending} onClick={close}>{copy.close}</button>
          {!done && (error || preview) && (preview?.state === "ready" ? (
            <button type="button" className="gc-primary" disabled={sending || !preview.commits.length} onClick={confirm}>
              {sending ? copy.sending : copy.confirm}
            </button>
          ) : <button type="button" onClick={checkAgain}>{copy.check}</button>)}
        </footer>
      </section>
    </Modal>
  );
}
