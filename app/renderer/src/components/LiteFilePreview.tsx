import { useEffect, useState } from "react";
import type { FileReadResult } from "@shared/file-read";
import { uiText } from "../lib/i18n";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../lib/markdown";

export function EditorPanel({ filePath, revealLine }: { filePath?: string; revealLine?: { line: number } }) {
  const [result, setResult] = useState<{ path: string; value: FileReadResult }>();
  useEffect(() => {
    if (!filePath) return;
    let active = true;
    const show = (value: FileReadResult) => { if (active) setResult({ path: filePath, value }); };
    void window.electronAPI.file.readContent(filePath, true).then(show, () => show({ ok: false, reason: "missing" }));
    return () => { active = false; };
  }, [filePath]);

  if (!filePath) return null;
  if (!result || result.path !== filePath) return <p className="dock-empty" role="status">{uiText("ui.EditorPanel.loading")}</p>;
  const { value } = result;
  if (!value.ok) {
    return <p className="dock-empty" role="status">{value.reason === "too-large"
      ? uiText("attachmentPreview.too-large") : value.reason === "unsupported"
        ? uiText("attachmentPreview.unsupported") : uiText("ui.EditorPanel.couldNotLoadFile")}</p>;
  }
  const markdown = /\.(?:md|markdown|mdx)$/i.test(filePath) && !revealLine;
  return <div className="dock-scroll p-4 min-h-0">
    {markdown
      ? <div className={MARKDOWN_PROSE_CLASS} dangerouslySetInnerHTML={{ __html: renderMarkdownToHtml(value.content, { links: false }) }} />
      : <pre className="m-0 whitespace-pre font-mono text-text-primary" style={{ fontSize: "var(--text-detail)" }}>{value.content}</pre>}
  </div>;
}
