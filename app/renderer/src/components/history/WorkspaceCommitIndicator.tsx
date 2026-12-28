import { lazy, Suspense, useEffect, useState } from "react";
import { COMMITTED, useCommitCopy, type CommitContext, type CommitEvent } from "./git-commit-events";

const PushDialog = lazy(async () => ({ default: (await import("./GitPushDialog")).GitPushDialog }));
const CommitDialog = lazy(() => import("./GitCommitDialog").then(module => ({ default: module.GitCommitDialog })));
type Props = CommitContext & { refreshKey?: string | number | boolean };
export function WorkspaceCommitIndicator(props: Props) {
  return <BoundIndicator key={JSON.stringify([props.projectId, props.sessionId])} {...props} />;
}
function BoundIndicator({ projectId, sessionId, refreshKey }: Props) {
  const copy = useCommitCopy();
  const [count, setCount] = useState<number>();
  const [review, setReview] = useState(false);
  const [push, setPush] = useState(false);
  const [outgoing, setOutgoing] = useState<number | null>(null);
  const [refresh, tick] = useState(0);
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
        void api.pushCount?.(projectId, sessionId).then(n => {
          if (live && next === sequence) setOutgoing(n);
        }).catch(() => { if (live && next === sequence) setOutgoing(null); });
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
  }, [projectId, sessionId, refreshKey, review, refresh]);
  return <>
    {count !== undefined && count > 0 && <button type="button" aria-haspopup="dialog"
      className="rounded-[var(--radius-sm)] px-1.5 py-1 text-xs text-text-muted hover:text-accent focus-visible:outline focus-visible:outline-accent"
      onClick={() => setReview(true)}>{copy.badge} · {count}</button>}
    {typeof window.electronAPI?.project?.pushPreview === "function" && <button type="button" className="ws-history" title={copy.cached}
      aria-haspopup="dialog" onClick={() => setPush(true)}>
      {outgoing == null ? copy.pushReview : copy.outgoing.replace("{n}", String(outgoing))}
    </button>}
    {push && <Suspense fallback={null}><PushDialog projectId={projectId} sessionId={sessionId} onClose={() => setPush(false)} onRefresh={() => tick(n => n + 1)} /></Suspense>}
    {review && <Suspense fallback={null}><CommitDialog projectId={projectId} sessionId={sessionId} onClose={() => setReview(false)} /></Suspense>}
  </>;
}
