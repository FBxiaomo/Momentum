import { useEffect, useRef, useState } from "react";
import { MlinCoordinationApprovals } from "./MlinCoordinationApprovals";
import { MlinManagedActivity } from "./MlinManagedActivity";
import { uiText } from "../../lib/i18n";

const COMPACT_BTN = "inline-flex shrink-0 items-center justify-center rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text-primary transition-colors hover:bg-surface-hover";
const NOTICE_BTN = "inline-flex shrink-0 items-center justify-center rounded-md border border-accent-border bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent transition-opacity hover:opacity-90";

export function MlinApprovalNotice() {
  const [count, setCount] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const api = window.electronAPI?.mlin;
    if (!api?.pendingApprovalCount) return;
    let current = true, reading = false;
    const refresh = async () => {
      if (reading || document.hidden) return;
      reading = true;
      try {
        const [managedPending, coordSummary] = await Promise.all([
          api.pendingApprovalCount(),
          api.coordination?.summary?.().catch(() => null) ?? Promise.resolve(null),
        ]);
        if (current) setCount(managedPending + (coordSummary?.pendingCount ?? 0));
      } catch { /* Keep the last verified state during transient errors. */ }
      finally { reading = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1500);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  if (count === 0) return null;
  return <aside data-mlin-approval-notice className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-divider px-3 py-1.5 text-sm">
    <span role="status" className="min-w-0 text-text-primary">{uiText("mlin.settings.pendingApprovals", {n:count})}</span>
    <button type="button" data-mlin-open-approval className={NOTICE_BTN} onClick={()=>void window.electronAPI.window.openMlin(true).then(()=>setFailed(false),()=>setFailed(true))}>
      {uiText("mlin.settings.reviewApprovals")}
    </button>
    {failed && <span role="alert" className="w-full text-xs text-danger">{uiText("mlin.managed.openError")}</span>}
  </aside>;
}

export function MlinTaskSettings({open,onOpenChange}:{open:boolean;onOpenChange:(open:boolean)=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (window.location.hash === "#/mlin?activity=1") onOpenChange(true);
    return window.electronAPI?.mlin?.onShowPrivateActivity(()=>onOpenChange(true));
  }, [onOpenChange]);
  useEffect(() => {
    const el=dialog.current;
    if (open && el && !el.open) el.showModal();
    if (!open && el?.open) el.close();
  }, [open]);
  return <dialog ref={dialog} onClose={()=>onOpenChange(false)} aria-label={uiText("mlin.settings.tasks")}
    data-mlin-task-settings-dialog className="m-auto max-h-[82vh] w-[min(32rem,94vw)] overflow-auto rounded-lg border border-divider bg-sidebar p-4 text-text-primary backdrop:bg-black/30">
    <div className="flex items-center justify-between gap-2">
      <h2 className="min-w-0 font-semibold">{uiText("mlin.settings.tasks")}</h2>
      <button type="button" className={COMPACT_BTN} onClick={()=>onOpenChange(false)}>{uiText("mlin.local.close")}</button>
    </div>
    {open && (
      <>
        <MlinCoordinationApprovals />
        <MlinManagedActivity />
      </>
    )}
  </dialog>;
}
