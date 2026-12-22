import { useEffect, useId, useState } from "react";
import type { AttachmentPreview } from "@shared/attachment-preview";
import type { AttachItem } from "./chat-utils";
import { uiText, useUiLocale } from "../lib/i18n";
import { Modal } from "./ui/Modal";
import { IS_LITE } from "@shared/edition";
import { ChatHtmlPreviewFrame } from "./ChatHtmlPreview";

export function SentAttachmentPreview({ file, onClose }: { file: AttachItem; onClose: () => void }) {
  useUiLocale();
  const titleId = useId();
  const [preview, setPreview] = useState<AttachmentPreview>();
  const [interactive, setInteractive] = useState(false);
  const canPreviewHtml = preview?.kind === "text" && !preview.truncated && /\.html?$/i.test(file.name);
  useEffect(() => {
    let current = true;
    void window.electronAPI.file.previewAttachment(file.path).then(result => {
      if (current) setPreview(result);
    }).catch(() => {
      if (current) setPreview({ kind: "unavailable", reason: "missing" });
    });
    return () => { current = false; };
  }, [file.path]);

  return (
    <Modal onClose={onClose} overlayClassName="flex items-center justify-center bg-black/40 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="w-full max-w-3xl max-h-[85vh] min-h-0 flex flex-col rounded-[var(--radius-lg)] bg-surface border border-border text-text-primary">
        <header className="flex min-w-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h2 id={titleId} className="truncate font-medium" title={file.name}>{file.name}</h2>
          <div className="flex shrink-0 gap-2">
            {canPreviewHtml && <button type="button" className="rounded px-2 py-1 text-accent hover:bg-surface-alt"
              onClick={() => setInteractive(value => !value)}>
              {uiText(interactive ? "chatHtmlPreview.source" : "chatHtmlPreview.open")}
            </button>}
            <button type="button" className="rounded px-2 py-1 hover:bg-surface-alt focus-visible:outline"
              onClick={onClose}>{uiText("common.close")}</button>
          </div>
        </header>
        <div className="min-h-0 overflow-auto p-4">
          {!preview && <p role="status">{uiText("attachmentPreview.loading")}</p>}
          {preview?.kind === "unavailable" && <p role="status">{uiText(`attachmentPreview.${preview.reason}`)}</p>}
          {preview?.kind === "image" && <img src={preview.dataUrl} alt={file.name} className="mx-auto max-h-[68vh] max-w-full object-contain" />}
          {preview?.kind === "text" && (!IS_LITE && interactive && canPreviewHtml ? <ChatHtmlPreviewFrame html={preview.text} /> : <>
            <pre className="whitespace-pre-wrap break-words font-mono text-sm">{preview.text || uiText("attachmentPreview.empty")}</pre>
            {preview.truncated && <p className="mt-3 text-sm text-text-muted">{uiText("attachmentPreview.truncated")}</p>}
          </>)}
        </div>
      </section>
    </Modal>
  );
}
