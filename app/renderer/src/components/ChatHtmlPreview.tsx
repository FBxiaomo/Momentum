import { useEffect, useId, useState } from "react";
import { uiText, useUiLocale } from "../lib/i18n";
import { Modal } from "./ui/Modal";

export function ChatHtmlPreviewFrame({ html }: { html: string }) {
  useUiLocale();
  const [result, setResult] = useState<{ html: string; url?: string }>();
  useEffect(() => {
    const api = window.electronAPI.chatHtmlPreview;
    let active = true;
    let url: string | undefined;
    const release = (address: string) => {
      void api.close(address).catch(error => console.warn("[chat-html-preview] 无法释放预览", error));
    };
    void api.open(html).then(address => {
      if (!active) {
        release(address);
        return;
      }
      url = address;
      setResult({ html, url: address });
    }).catch(() => { if (active) setResult({ html }); });
    return () => { active = false; if (url) release(url); };
  }, [html]);
  if (result?.html !== html) return <p role="status" className="p-4">{uiText("chatHtmlPreview.loading")}</p>;
  if (!result.url) return <p role="status" className="p-4">{uiText("chatHtmlPreview.unavailable")}</p>;
  return <iframe title={uiText("chatHtmlPreview.title")} sandbox="allow-scripts" referrerPolicy="no-referrer"
    src={result.url} className="block w-full h-[70vh] border-0 bg-white" />;
}

export function ChatHtmlPreview({ html, onClose }: { html: string; onClose: () => void }) {
  useUiLocale();
  const titleId = useId();
  return <Modal onClose={onClose} overlayClassName="flex items-center justify-center bg-black/40 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby={titleId}
      className="w-full max-w-5xl overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface text-text-primary">
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 id={titleId} className="font-medium">{uiText("chatHtmlPreview.title")}</h2>
        <button type="button" className="shrink-0 rounded px-2 py-1 hover:bg-surface-alt focus-visible:outline"
          onClick={onClose}>{uiText("common.close")}</button>
      </header>
      <ChatHtmlPreviewFrame html={html} />
    </section>
  </Modal>;
}
