import { useId, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { UpdateAction, UpdateOffer } from "@shared/app-update";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../lib/markdown";
import { useAppUpdate } from "../lib/use-app-update";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { Modal } from "./ui/Modal";
import { toast } from "./ui/Toast";

const actionClass = "px-3 py-2 text-xs rounded-[var(--radius-lg)] transition-colors";
const secondaryClass = `${actionClass} text-text-secondary hover:bg-surface-hover hover:text-text-primary`;

export function AppUpdateDialog(): JSX.Element | null {
  const { offer, visible } = useAppUpdate();
  return offer && visible ? <UpdateDialog key={offer.release.version} offer={offer} /> : null;
}

function UpdateDialog({ offer }: { offer: UpdateOffer }): JSX.Element {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const notesId = useId();
  const { currentVersion, release, status, method, progress, errorPhase } = offer;
  const html = useMemo(() => renderMarkdownToHtml(release.notes, { textOnly: true, links: false }), [release.notes]);
  const date = release.publishedAt
    ? new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: "medium" }).format(new Date(release.publishedAt))
    : null;
  const downloading = status === "downloading";
  const installing = status === "installing";
  const ready = status === "downloaded";
  const browser = method === "browser";
  const percent = Math.round(progress?.percent ?? 0);
  const speed = (progress?.bytesPerSecond ?? 0) / 1024 / 1024;
  const act = (action: UpdateAction) => {
    void window.electronAPI.app.updateAction(release.version, action).then(ok => {
      if (!ok && action === "skip") toast(t("about.updateActionFailed"));
    }).catch(() => toast(t("about.updateActionFailed")));
  };
  const close = () => { if (!installing) act("later"); };
  const primaryAction = browser ? "open-release" : ready ? "install" : "download";
  const primaryLabel = browser ? "about.releaseDownloads" : ready ? "about.installAndRestart" : errorPhase === "download" ? "about.retryDownload" : "about.updateNow";

  return (
    <Modal tier="modal" onClose={close} overlayClose={false} overlayClassName="bg-black/40 modal-overlay px-4 py-6">
      <section
        className="modal-card w-full max-w-[38rem] max-h-[85vh] min-h-0 flex flex-col rounded-[var(--radius-xl)] bg-[var(--modal-fill)] shadow-2xl overflow-hidden"
        role="dialog" aria-modal="true" aria-labelledby={titleId}
      >
        <header className="shrink-0 flex items-start justify-between gap-4 px-6 pt-5 pb-4">
          <div>
            <h2 id={titleId} className="text-lg font-semibold text-text-primary">{t("about.available", { version: release.version })}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-text-secondary">
              <span className="rounded-[var(--radius-md)] bg-surface-alt px-2 py-1 font-mono">v{currentVersion} → v{release.version}</span>
              {date && <time dateTime={release.publishedAt ?? undefined}>{date}</time>}
            </div>
          </div>
          <DialogCloseButton disabled={installing} onClick={close} />
        </header>
        <div
          className="selectable min-h-0 overflow-y-auto overscroll-contain bg-surface-alt mx-6 px-4 py-3 rounded-[var(--radius-lg)]"
          tabIndex={0} role="region" aria-labelledby={notesId}
        >
          <h3 id={notesId} className="mb-2 text-xs font-semibold text-text-secondary">{t("about.releaseNotes")}</h3>
          {html
            ? <div className={`${MARKDOWN_PROSE_CLASS} select-text`} dangerouslySetInnerHTML={{ __html: html }} />
            : <p className="text-sm text-text-muted">{t("about.noReleaseNotes")}</p>}
        </div>
        <div className="px-6 pt-3 shrink-0 text-xs text-text-secondary">
          {downloading && (
            <div>
              <div className="flex justify-between gap-3 mb-2 tabular-nums">
                <span>{t("about.downloading", { version: release.version, percent })}</span>
                <span>{new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 1 }).format(speed)} MB/s</span>
              </div>
              <div role="progressbar" aria-label={t("about.updateProgress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
                className="h-1.5 rounded-full overflow-hidden bg-surface-hover">
                <div className="h-full bg-accent transition-[width] duration-spatial-default ease-spatial-default" style={{ width: `${percent}%` }} />
              </div>
            </div>
          )}
          {ready && <p role="status">{t("about.updateReady")}</p>}
          {installing && <p role="status">{t("about.preparingInstall")}</p>}
          {errorPhase === "download" && <p role="status">{t("about.downloadFailed")}</p>}
          {errorPhase === "install" && <p role="status">{t("about.installFailed")}</p>}
          {errorPhase === "browser" && <p role="status">{t("about.updateActionFailed")}</p>}
          {browser && !errorPhase && <p>{t("about.manualInstall")}</p>}
        </div>
        <footer className="shrink-0 flex flex-wrap items-center justify-end gap-2 px-6 py-4">
          {(status === "available" || status === "error") &&
            <button type="button" className={`mr-auto ${secondaryClass}`} onClick={() => act("skip")}>{t("about.skipVersion")}</button>}
          {!browser && (errorPhase === "download" || errorPhase === "browser") &&
            <button type="button" className={secondaryClass} onClick={() => act("open-release")}>{t("about.releaseDownloads")}</button>}
          {!installing && <button type="button" className={secondaryClass} onClick={close}>{t("about.remindLater")}</button>}
          {!downloading && !installing &&
            <button type="button" className={`btn-accent font-medium ${actionClass}`} onClick={() => act(primaryAction)}>{t(primaryLabel)}</button>}
        </footer>
      </section>
    </Modal>
  );
}
