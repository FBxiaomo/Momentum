import { useEffect, useState } from "react";
import type { ProjectDelivery, ProjectDeliveryPage } from "@shared/project-deliveries";
import { uiText, useUiLocale } from "../lib/i18n";
import { Modal } from "./ui/Modal";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { ChatDiagram } from "./ChatDiagram";
import { ChatHtmlPreview } from "./ChatHtmlPreview";

export function ProjectDeliveries({ project, onClose, onFile, onSession }: {
  project: string;
  onClose: () => void;
  onFile: (path: string, name: string) => void;
  onSession: (sessionId: string) => void;
}): JSX.Element {
  useUiLocale();
  const [items, setItems] = useState<ProjectDelivery[]>([]);
  const [page, setPage] = useState<number | null>(0);
  const [next, setNext] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<ProjectDelivery>();

  useEffect(() => {
    if (page === null) return;
    let active = true;
    setLoading(true);
    setFailed(false);
    void window.electronAPI.projectDeliveries.list(project, page).then((result: ProjectDeliveryPage) => {
      if (!active) return;
      setItems(previous => [...(page === 0 ? [] : previous), ...result.items]);
      setNext(result.nextOffset);
    }, () => { if (active) setFailed(true); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [project, page]);

  return <>
    <Modal tier="modal" onClose={onClose}>
      <section role="dialog" aria-modal="true" aria-label={uiText("deliveries.title")} className="modal-card flex max-h-[75vh] w-[min(680px,90vw)] flex-col gap-3 rounded-xl bg-[var(--modal-fill)] p-4 text-sm shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="font-medium">{uiText("deliveries.title")}</h2>
          <DialogCloseButton onClick={onClose} />
        </div>
        <ul className="min-h-0 overflow-auto">
          {items.map((item, index) => <li className="flex items-center justify-between gap-3 border-b border-border py-2" key={item.sessionId + ":" + index}>
            <button type="button" className="min-w-0 truncate text-left text-accent hover:underline" onClick={() => {
              if (item.kind === "file") { onFile(item.path, item.name); onClose(); }
              else setSelected(item);
            }}>{item.name}</button>
            <button type="button" className="max-w-[45%] truncate text-xs text-text-secondary hover:underline" onClick={() => {
              onSession(item.sessionId);
              onClose();
            }}>{item.sessionTitle}</button>
          </li>)}
        </ul>
        {selected?.kind === "mermaid" && <div className="max-h-[45vh] overflow-auto rounded-lg border border-border"><ChatDiagram key={selected.source} source={selected.source} /></div>}
        {loading && <p role="status" className="text-text-secondary">{uiText("deliveries.loading")}</p>}
        {failed && <p role="alert" className="text-danger">{uiText("deliveries.failed")}</p>}
        {!loading && !failed && items.length === 0 && next === null && <p className="text-text-secondary">{uiText("deliveries.empty")}</p>}
        {next !== null && <button type="button" className="sb-tab self-start" disabled={loading} onClick={() => setPage(next)}>{uiText("deliveries.more")}</button>}
      </section>
    </Modal>
    {selected?.kind === "html" && <ChatHtmlPreview html={selected.source} onClose={() => setSelected(undefined)} />}
  </>;
}
