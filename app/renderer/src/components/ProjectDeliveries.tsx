import { useEffect, useState } from "react";
import type { ProjectDelivery } from "@shared/project-deliveries";
import { uiText, useUiLocale } from "../lib/i18n";
import { ChatDiagram } from "./ChatDiagram";
import { RoundedIcon } from "./ui/RoundedIcon";
import { DocIcon } from "./ChatBubbleActions";

export function ProjectDeliveries({ project, active, onFile, onSession, onHtml }: {
  project: string;
  active: boolean;
  onFile: (path: string, name: string) => void;
  onSession: (sessionId: string) => void;
  onHtml: (html: string) => void;
}): JSX.Element {
  useUiLocale();
  const [items, setItems] = useState<ProjectDelivery[]>([]);
  const [request, setRequest] = useState({ page: 0 });
  const [next, setNext] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Exclude<ProjectDelivery, { kind: "file" }>>();

  useEffect(() => {
    let current = true;
    setLoading(true);
    setFailed(false);
    void window.electronAPI.projectDeliveries.list(project, request.page).then(result => {
      if (!current) return;
      setItems(previous => [...(request.page === 0 ? [] : previous), ...result.items]);
      setNext(result.nextOffset);
    }, () => { if (current) setFailed(true); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [project, request]);

  if (selected) return <>
    <div className="dock-tools">
      <button type="button" title={uiText("dock.back")} aria-label={uiText("dock.back")} onClick={() => setSelected(undefined)}>
        <RoundedIcon name="back" />
      </button>
      <strong className="truncate">{selected.name}</strong>
    </div>
    {active && <div className="dock-scroll"><ChatDiagram source={selected.source} /></div>}
  </>;

  const needle = query.trim().toLowerCase();
  const results = items.filter(item => (item.name + " " + item.sessionTitle).toLowerCase().includes(needle));
  return <>
    <div className="dock-tools">
      <label className="dock-search"><RoundedIcon name="search" size={15} />
        <input type="search" value={query} placeholder={uiText("dock.searchDelivery")} aria-label={uiText("dock.searchDelivery")}
          onChange={event => setQuery(event.target.value)} />
      </label>
      <button type="button" title={uiText("dock.refresh")} aria-label={uiText("dock.refresh")} disabled={loading}
        onClick={() => setRequest({ page: 0 })}><RoundedIcon name="retry" /></button>
    </div>
    <div className="dock-scroll">
      {results.map((item, index) => <div className="dock-delivery" key={item.sessionId + ":" + index}>
        <button type="button" className="dock-result" title={item.kind === "file" ? item.path : item.name}
          onClick={() => item.kind === "file" ? onFile(item.path, item.name) : item.kind === "html" ? onHtml(item.source) : setSelected(item)}>
          {item.kind === "file" ? <DocIcon name={item.name} /> : <span className="dock-type">
            <RoundedIcon name={item.kind === "html" ? "code" : "branch"} size={18} /></span>}
          <span className="truncate">{item.name}</span>
        </button>
        <button type="button" className="dock-origin" title={uiText("dock.origin") + " · " + item.sessionTitle}
          onClick={() => onSession(item.sessionId)}><RoundedIcon name="chat" size={13} />
          <span className="truncate">{item.sessionTitle || uiText("dock.origin")}</span>
        </button>
      </div>)}
      {loading && <p role="status" className="dock-empty">{uiText("deliveries.loading")}</p>}
      {failed && <div role="alert" className="dock-empty">{uiText("deliveries.failed")}
        <button type="button" onClick={() => setRequest({ ...request })}>{uiText("ui.ChatPanel.retry")}</button>
      </div>}
      {!loading && !failed && !results.length && <div className="dock-empty"><RoundedIcon name="notes" size={30} />
        {uiText(needle ? "dock.noMatches" : "deliveries.empty")}</div>}
      {!failed && next !== null && <button type="button" className="dock-more" disabled={loading}
        onClick={() => setRequest({ page: next })}>{uiText("deliveries.more")}</button>}
    </div>
  </>;
}
