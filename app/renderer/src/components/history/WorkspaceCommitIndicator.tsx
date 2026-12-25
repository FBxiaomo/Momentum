import { lazy, Suspense, useEffect, useState } from "react";
import {
  COMMITTED, REQUEST_COMMIT, registerCommitHost, sameContext, useCommitCopy,
  type CommitContext, type CommitEvent, type CommitReview,
} from "./git-commit-events";

const CommitDialog = lazy(() => import("./GitCommitDialog").then(module => ({ default: module.GitCommitDialog })));
type Props = CommitContext & { refreshKey?: string | number | boolean };
export function WorkspaceCommitIndicator(props: Props) {
  return <BoundIndicator key={JSON.stringify([props.projectId, props.sessionId])} {...props} />;
}
function BoundIndicator({ projectId, sessionId, refreshKey }: Props) {
  const copy = useCommitCopy();
  const [count, setCount] = useState<number>();
  const [review, setReview] = useState<CommitReview>();
  const [reload, tick] = useState(0);
  useEffect(() => {
    if (!window.electronAPI?.project?.commitStatus) return;
    const scope = { projectId, sessionId };
    const unregister = registerCommitHost(scope);
    const onReview = (event: Event) => {
      const detail = (event as CustomEvent<CommitReview>).detail;
      if (detail && sameContext(detail, scope)) setReview(detail);
    };
    window.addEventListener(REQUEST_COMMIT, onReview);
    return () => { unregister(); window.removeEventListener(REQUEST_COMMIT, onReview); };
  }, [projectId, sessionId]);
  useEffect(() => {
    const api = window.electronAPI?.project;
    if (!api?.commitCount) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let sequence = 0;
    const read = () => {
      clearTimeout(timer); const next = ++sequence;
      timer = setTimeout(() => {
        if (document.hidden) return;
        void api.commitCount(projectId, sessionId).then(n => {
          if (live && next === sequence) setCount(n);
        }).catch(() => { if (live && next === sequence) setCount(undefined); });
      }, 120);
    };
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<CommitEvent>).detail;
      if (detail?.projectId === projectId) read();
    };
    read();
    window.addEventListener("focus", read);
    window.addEventListener(COMMITTED, onChange);
    return () => {
      live = false; clearTimeout(timer);
      window.removeEventListener("focus", read);
      window.removeEventListener(COMMITTED, onChange);
    };
  }, [projectId, sessionId, refreshKey, reload]);
  return <>
    {count !== undefined && count > 0 && <button type="button" aria-haspopup="dialog"
      className="rounded-[var(--radius-sm)] px-1.5 py-1 text-xs text-text-muted hover:text-accent focus-visible:outline focus-visible:outline-accent"
      onClick={() => setReview({ projectId, sessionId })}>{copy.badge} · {count}</button>}
    {review && <Suspense fallback={null}><CommitDialog {...review} onClose={() => { setReview(undefined); tick(v => v + 1); }} /></Suspense>}
  </>;
}
