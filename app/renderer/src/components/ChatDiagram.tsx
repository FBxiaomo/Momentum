import { useEffect, useState } from "react";
import { uiText } from "../lib/i18n";

export function ChatDiagram({ source }: { source: string }): JSX.Element {
  const [preview, setPreview] = useState<{ url: string; summary: string }>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let url: string | undefined;
    setPreview(undefined);
    setFailed(false);
    void window.electronAPI.chatDiagram.render(source).then(({ svg, summary }) => {
      if (!active) return;
      url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      setPreview({ url, summary });
    }, () => { if (active) setFailed(true); });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [source]);

  if (failed) return <p role="status" className="px-3 py-2 text-sm text-text-secondary">{uiText("diagram.failed")}</p>;
  if (!preview) return <p role="status" className="px-3 py-2 text-sm text-text-secondary">{uiText("diagram.loading")}</p>;
  return <figure className="m-0 overflow-x-auto p-3"><img className="mx-auto block max-w-full" src={preview.url} alt={preview.summary} /></figure>;
}
