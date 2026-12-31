import { useEffect, useState } from "react";
import type { ChatDeliveryAction, ChatDeliveryFile } from "@shared/project-deliveries";
import { uiText, useUiLocale } from "../lib/i18n";
import { DocIcon } from "./ChatBubbleActions";
import type { DeliveryRow } from "./chat-delivery";

type Preview = (path: string, name: string) => void;

function fileSize(size: number) {
  if (size < 1024) return size + " B";
  return size < 1048576 ? Math.ceil(size / 1024) + " KB" : (size / 1048576).toFixed(1) + " MB";
}

function FileCard({ root,sessionId, file, preview }: { root: string;sessionId?:string; file: ChatDeliveryFile; preview: Preview }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function run(action: ChatDeliveryAction) {
    setBusy(true);
    setFailed(false);
    try {
      const current = await window.electronAPI.file.chatDelivery(root, file.relative, action,sessionId);
      if (!current) setFailed(true);
      else if (action === "inspect") preview(current.path, current.name);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const button = "rounded px-2 py-1 text-accent hover:bg-surface-alt focus-visible:outline disabled:opacity-50";
  return <div data-chat-delivery-card data-chat-file-path={file.relative}
    className="flex flex-wrap items-center gap-2 rounded-[var(--radius-lg)] border border-border bg-surface-alt/30 p-3 text-sm">
    <DocIcon name={file.name} />
    <div className="min-w-0 flex-[1_1_160px]">
      <div className="truncate font-medium" title={file.name}>{file.name}</div>
      <div className="flex gap-2 text-xs text-text-muted">
        <span className="truncate" title={file.relative}>{file.relative === file.name ? "./" + file.name : file.relative}</span>
        <span className="shrink-0">{fileSize(file.size)}</span>
      </div>
    </div>
    <div className="flex flex-wrap items-center text-xs">
      <button type="button" className={button} disabled={busy} onClick={() => void run("inspect")}>{uiText("ui.EditorPanel.preview")}</button>
      <button type="button" className={button} disabled={busy} onClick={() => void run("open")}>{uiText("chatDelivery.open")}</button>
      <button type="button" className={button} disabled={busy} onClick={() => void run("reveal")}>{uiText("chatDelivery.reveal")}</button>
    </div>
    {failed && <div className="w-full text-xs text-fail" role="alert">{uiText("chatDelivery.unavailable")}</div>}
  </div>;
}

export function ChatDelivery({ root, sessionId,row, onPreview, onContinue }: { root: string;sessionId?:string; row: DeliveryRow; onPreview?: Preview; onContinue?: () => void }) {
  useUiLocale();
  // Virtual rows can be recycled. Stable keys also avoid inspecting history on every stream frame.
  const key = JSON.stringify([root,sessionId, ...row.paths]);
  const [snapshot, setSnapshot] = useState<{ key: string; files: ChatDeliveryFile[] }>();
  useEffect(() => {
    if (!root || !row.paths.length || !onPreview || !window.electronAPI?.file?.chatDelivery) return;
    let active = true;
    void Promise.all(row.paths.map(path => window.electronAPI.file.chatDelivery(root, path, "inspect",sessionId).catch(() => null)))
      .then(results => {
        const files = new Map<string, ChatDeliveryFile>();
        for (const file of results) if (file) files.set(file.path, file);
        if (active) setSnapshot({ key, files: [...files.values()] });
      });
    return () => { active = false; };
  }, [key, onPreview]);
  const visible = onPreview && snapshot?.key === key ? snapshot.files : [];
  if (!row.receipt && !visible.length) return null;
  return <div className="execution-process-completed flex min-w-0 flex-col gap-2">
    {row.receipt && <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="text-sm text-text-secondary">{uiText("chatDelivery." + row.receipt)}</p>
      {row.receipt === "emptyReply" && onContinue && <button type="button" onClick={onContinue}
        className="rounded-full bg-surface-alt px-2 py-1 text-xs text-text-primary hover:bg-surface-hover">
        {uiText("chatDelivery.continue")}
      </button>}
    </div>}
    {onPreview && visible.length <= 3 && visible.map(file =>
      <FileCard key={file.path} root={root} sessionId={sessionId} file={file} preview={onPreview} />)}
    {onPreview && visible.length > 3 && (
      <>
        <FileCard root={root} sessionId={sessionId} file={visible[0]!} preview={onPreview} />
        <details className="rounded-[var(--radius-lg)] border border-border bg-surface-alt/20 px-3 py-2 text-sm">
          <summary className="cursor-pointer text-text-secondary hover:text-text-primary">
            {uiText("chatDelivery.moreFiles", { v0: visible.length - 1 })}
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            {visible.slice(1).map(file => <FileCard key={file.path} root={root} sessionId={sessionId} file={file} preview={onPreview} />)}
          </div>
        </details>
      </>
    )}
  </div>;
}
