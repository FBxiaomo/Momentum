import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DiagnosticExport, DiagnosticState } from "@shared/app-update";
import { confirmDialog } from "../ui/ConfirmDialog";
import { Modal } from "../ui/Modal";
import { DialogCloseButton } from "../ui/DialogCloseButton";

export function DiagnosticSettings() {
  const { t } = useTranslation();
  const api = window.electronAPI?.app?.support;
  const [status, setStatus] = useState<DiagnosticState>();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [hours, setHours] = useState(24);
  const [result, setResult] = useState<DiagnosticExport>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const verbose = (status?.until ?? 0) > Date.now();
  useEffect(() => {
    if (!api) return;
    void api.diagnostics().then(setStatus).catch(() => setFailed(true));
  }, [api]);
  useEffect(() => {
    if (!status?.until) return;
    const timer = setTimeout(() => setStatus(s => s && { ...s, until: 0 }), Math.max(0, status.until - Date.now()));
    return () => clearTimeout(timer);
  }, [status?.until]);
  const change = async (action: "clear" | "verbose" | "normal") => {
    if (action === "clear" && !await confirmDialog({ title: t("about.clearLogs"), message: t("about.clearHint"), confirmText: t("about.clearLogs") })) return;
    setFailed(false);
    setBusy(true);
    try { setStatus(await api.diagnostics(action)); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const saved = await api.exportLogs(hours, note);
      if (saved) { setResult(saved); setNote(""); }
    } catch { setFailed(true); }
    finally { setBusy(false); }
  };
  const close = () => { if (!busy) { setOpen(false); setResult(undefined); setNote(""); setFailed(false); } };
  if (!api) return null;
  return <section className="w-full max-w-md space-y-3 border-t border-border pt-4 text-sm text-text-primary">
    <div className="flex items-center justify-between gap-3">
      <h3 className="font-medium">{t("about.diagnostics")}</h3>
      <button type="button" className="settings-action" disabled={busy} onClick={() => setOpen(true)}>{t("about.getLogs")}</button>
    </div>
    <label className="flex items-center justify-between gap-3 cursor-pointer">
      <span>{t("about.verbose")}<small className="block text-text-muted">{t("about.verboseHint")}</small></span>
      <input type="checkbox" checked={verbose} disabled={busy || !status} onChange={() => void change(verbose ? "normal" : "verbose")} />
    </label>
    <div className="flex items-center justify-between gap-3 text-xs text-text-secondary">
      <span>{t("about.localLogs")} · {status ? (status.bytes / 1048576).toFixed(2) + " MiB" : "—"}</span>
      <button type="button" className="hover:text-text-primary" disabled={busy} onClick={() => void change("clear")}>{t("about.clearLogs")}</button>
    </div>
    {failed && !open && <p role="alert">{t("about.logFailed")}</p>}
    {open && <Modal tier="modal" onClose={close} overlayClose={false} overlayClassName="bg-black/40 modal-overlay px-4">
      <section role="dialog" aria-modal="true" aria-label={t("about.getLogs")} className="modal-card w-full max-w-lg max-h-[85vh] overflow-auto rounded-[var(--radius-xl)] bg-[var(--modal-fill)] shadow-2xl p-5 space-y-4 text-sm text-text-primary">
        <header className="flex items-center justify-between"><h3 className="font-semibold">{t(result ? "about.saved" : "about.getLogs")}</h3><DialogCloseButton onClick={close} disabled={busy} /></header>
        {result ? <>
          <p className="break-all">{result.name} · {Math.ceil(result.bytes / 1024)} KiB</p>
          <p className="text-xs text-text-secondary">{t("about.savedHint")}</p>
          <details><summary className="cursor-pointer">{t("about.preview")}</summary>
            <pre className="mt-2 whitespace-pre-wrap break-all text-xs select-text">{result.report}</pre></details>
          <button type="button" className="settings-action" onClick={() => void api.revealLogs().catch(() => setFailed(true))}>{t("about.reveal")}</button>
        </> : <>
          <label className="flex items-center justify-between">{t("about.range")}
            <select className="bg-surface-alt text-text-primary rounded px-2 py-1" value={hours} onChange={e => setHours(Number(e.target.value))}>
              <option value="0.5">{t("about.halfHour")}</option><option value="24">{t("about.day")}</option><option value="168">{t("about.week")}</option>
            </select>
          </label>
          <label className="block">{t("about.symptom")}
            <textarea className="mt-2 block w-full resize-none rounded-[var(--radius-md)] bg-surface-alt p-3 text-sm" rows={3} maxLength={400} placeholder={t("about.noteHint")} value={note} onChange={e => setNote(e.target.value)} />
          </label>
          <p className="text-xs leading-relaxed text-text-secondary">{t("about.privacy")}</p>
          <div className="flex justify-end"><button type="button" disabled={busy} className="btn-accent rounded-[var(--radius-lg)] px-4 py-2" onClick={() => void save()}>{t(busy ? "about.saving" : "about.saveLogs")}</button></div>
        </>}
        {failed && <p role="alert">{t("about.logFailed")}</p>}
      </section>
    </Modal>}
  </section>;
}
