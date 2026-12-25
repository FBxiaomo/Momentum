import { ActivityMark } from "../ActivityMark";
import { appText, useUiLocale } from "../../lib/i18n";
import { useEffect, useSyncExternalStore } from "react";
import { createToastQueue } from "./toast-queue";

const queue = createToastQueue();

export function toast(message: string, mark?: "branch"): void {
  queue.enqueue(message, "notice", mark);
}

/** Use only for an actual failed operation. Keep actionable failures at their source as well. */
export function toastError(message: string): void {
  queue.enqueue(message, "error");
}

export function ToastHost(): JSX.Element | null {
  useUiLocale();
  const t = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  useEffect(() => {
    if (!t) return;
    const timer = setTimeout(() => queue.finish(t.id), t.tone === "error" ? 6500 : 2500);
    return () => clearTimeout(timer);
  }, [t]);
  if (!t) return null;
  return (
    <div key={t.id} role={t.tone === "error" ? "alert" : "status"} aria-atomic="true"
      className={`md-toast fixed top-4 left-1/2 -translate-x-1/2 z-toast pointer-events-none motion-toast-in${t.tone === "error" ? " is-danger" : ""}`}>
      {t.mark ? <span className="flex items-center gap-2"><ActivityMark size={20} action={t.mark} />{appText(t.message)}</span> : appText(t.message)}
    </div>
  );
}
