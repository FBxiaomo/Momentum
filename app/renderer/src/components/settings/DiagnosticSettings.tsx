import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DiagnosticExport, DiagnosticState } from "@shared/app-update";
import { confirmDialog } from "../ui/ConfirmDialog";
import { Modal } from "../ui/Modal";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { Toggle } from "../ui/Toggle";
import { Select } from "../Select";
import { useUiPatchBlocker } from "../../lib/ui-patch-state";

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const s = String(totalSec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

export function DiagnosticSettings(): JSX.Element | null {
  const { t } = useTranslation();
  const api = window.electronAPI?.app?.support;
  const [status, setStatus] = useState<DiagnosticState>();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [hours, setHours] = useState(24);
  const [result, setResult] = useState<DiagnosticExport>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useUiPatchBlocker(open || busy);
  const [now, setNow] = useState(() => Date.now());

  const remainingMs = Math.max(0, (status?.until ?? 0) - now);
  const verbose = remainingMs > 0;

  useEffect(() => {
    if (!api) return;
    void api.diagnostics().then((data) => {
      setNow(Date.now());
      setStatus(data);
    }).catch(() => setFailed(true));
  }, [api]);

  useEffect(() => {
    const until = status?.until ?? 0;
    if (until <= Date.now()) return;
    const tick = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) {
        clearInterval(tick);
        setStatus((s) => (s ? { ...s, until: 0 } : s));
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [status?.until]);

  const change = async (action: "clear" | "verbose" | "normal") => {
    if (
      action === "clear" &&
      !(await confirmDialog({
        title: t("about.clearLogs"),
        message: t("about.clearHint"),
        confirmText: t("about.clearLogs"),
      }))
    ) {
      return;
    }
    setFailed(false);
    setBusy(true);
    try {
      const next = await api.diagnostics(action);
      setNow(Date.now());
      setStatus(next);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const saved = await api.exportLogs(hours, note);
      if (saved) {
        setResult(saved);
        setNote("");
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    if (!busy) {
      setOpen(false);
      setResult(undefined);
      setNote("");
      setFailed(false);
    }
  };

  if (!api) return null;

  return (
    <section className="about-bento-card" aria-label={t("about.diagnostics")}>
      <div className="about-bento-head">
        <div className="about-bento-title-wrap">
          <span className="about-bento-icon" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
            </svg>
          </span>
          <h3 className="about-bento-title">{t("about.diagnostics")}</h3>
        </div>
        <button
          type="button"
          className="about-tonal-btn"
          disabled={busy}
          onClick={() => setOpen(true)}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          {t("about.getLogs")}
        </button>
      </div>

      <div className="about-bento-body">
        <div className="about-bento-rows">
          <div className="about-control-row">
            <div className="about-control-copy">
              <span className="about-control-label">
                {t("about.verbose")}
                {verbose && (
                  <span className="about-verbose-timer">{formatCountdown(remainingMs)}</span>
                )}
              </span>
              <span className="about-control-sub">{t("about.verboseHint")}</span>
            </div>
            <Toggle
              checked={verbose}
              disabled={busy || !status}
              ariaLabel={t("about.verbose")}
              onChange={(checked) => void change(checked ? "verbose" : "normal")}
            />
          </div>

          <div className="about-control-row">
            <div className="about-control-copy">
              <span className="about-control-label">{t("about.privacyBoundary")}</span>
              <span className="about-control-sub">{t("about.privacyBoundarySub")}</span>
            </div>
            <span className="about-privacy-badge">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
                <path d="m9 12 2 2 4-4" />
              </svg>
              {t("about.localOnly")}
            </span>
          </div>
        </div>

        <div className="about-log-bar">
          <div className="about-log-info">
            <span className="about-log-label">{t("about.localLogs")}</span>
            <span className="about-log-value">
              {failed && !open
                ? t("about.logFailed")
                : status
                  ? `${(status.bytes / 1048576).toFixed(2)} MiB`
                  : "—"}
            </span>
          </div>
          <button
            type="button"
            className="about-ghost-danger-btn"
            disabled={busy || (status?.bytes ?? 0) === 0}
            onClick={() => void change("clear")}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            </svg>
            <span>{t("about.clearLogs")}</span>
          </button>
        </div>
      </div>

      {open && (
        <Modal
          tier="modal"
          onClose={close}
          overlayClose={false}
          overlayClassName="bg-black/40 modal-overlay px-4"
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label={t("about.getLogs")}
            className="modal-card w-full max-w-lg max-h-[85vh] overflow-auto rounded-[var(--radius-xl)] bg-[var(--modal-fill)] shadow-2xl p-5 space-y-4 text-sm text-text-primary"
          >
            <header className="flex items-center justify-between">
              <h3 className="font-semibold">{t(result ? "about.saved" : "about.getLogs")}</h3>
              <DialogCloseButton onClick={close} disabled={busy} />
            </header>
            {result ? (
              <>
                <p className="break-all">
                  {result.name} · {Math.ceil(result.bytes / 1024)} KiB
                </p>
                <p className="text-xs text-text-secondary">{t("about.savedHint")}</p>
                <details>
                  <summary className="cursor-pointer">{t("about.preview")}</summary>
                  <pre className="mt-2 whitespace-pre-wrap break-all text-xs select-text">
                    {result.report}
                  </pre>
                </details>
                <button
                  type="button"
                  className="settings-action"
                  onClick={() => void api.revealLogs().catch(() => setFailed(true))}
                >
                  {t("about.reveal")}
                </button>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor="about-diag-range">{t("about.range")}</label>
                  <div className="w-40">
                    <Select
                      id="about-diag-range"
                      block
                      value={String(hours)}
                      onChange={(value) => setHours(Number(value))}
                      options={[
                        { value: "0.5", label: t("about.halfHour") },
                        { value: "24", label: t("about.day") },
                        { value: "168", label: t("about.week") },
                      ]}
                    />
                  </div>
                </div>
                <label className="block">
                  {t("about.symptom")}
                  <textarea
                    className="mt-2 block w-full resize-none rounded-[var(--radius-md)] bg-surface-alt p-3 text-sm"
                    rows={3}
                    maxLength={400}
                    placeholder={t("about.noteHint")}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
                <p className="text-xs leading-relaxed text-text-secondary">{t("about.privacy")}</p>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={busy}
                    className="btn-accent rounded-[var(--radius-lg)] px-4 py-2"
                    onClick={() => void save()}
                  >
                    {t(busy ? "about.saving" : "about.saveLogs")}
                  </button>
                </div>
              </>
            )}
            {failed && <p role="alert">{t("about.logFailed")}</p>}
          </section>
        </Modal>
      )}
    </section>
  );
}
