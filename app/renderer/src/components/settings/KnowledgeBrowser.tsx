import { useEffect, useState } from "react";
import type { KnowledgeRevision, MemoryPage } from "@shared/memory";
import { uiText, useUiLocale } from "../../lib/i18n";

export function KnowledgeBrowser() {
  useUiLocale();
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [scope, setScope] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [history, setHistory] = useState(false);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<MemoryPage>();
  const [selected, setSelected] = useState("");
  const [revisions, setRevisions] = useState<KnowledgeRevision[]>();
  const [revision, setRevision] = useState<number>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    void window.electronAPI.project.list().then(rows => {
      if (active) setProjects(rows);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    void window.electronAPI.memory.searchKnowledge({ query, projectId: scope || undefined, history, offset })
      .then(result => { if (active) setPage(result); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [open, scope, query, history, offset]);
  useEffect(() => {
    if (!open || !selected) return;
    let active = true;
    void window.electronAPI.memory.knowledgeRevisions(selected, scope || undefined)
      .then(result => { if (active) setRevisions(result); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [open, scope, selected]);
  const clearResults = () => {
    setPage(undefined);
    setSelected("");
    setFailed(false);
  };
  const current = revisions?.find(item => item.revision === revision) ?? revisions?.[0];
  return <section className="border-t border-border pt-3">
    <button className="sb-tab" type="button" aria-expanded={open} onClick={() => {
      clearResults();
      setOpen(value => !value);
    }}>{uiText("knowledge.title")}</button>
    {open && <div className="mt-2 grid gap-2">
      <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
        event.preventDefault();
        const next = search.trim();
        if (next === query && !offset) return;
        clearResults();
        setOffset(0);
        setQuery(next);
      }}>
        <select aria-label={uiText("knowledge.scope")} className="em-input max-w-48" value={scope} onChange={event => {
          clearResults();
          setOffset(0);
          setScope(event.target.value);
        }}>
          <option value="">{uiText("knowledge.global")}</option>
          {projects.map(project => <option value={project.id} key={project.id}>{project.name}</option>)}
        </select>
        <input className="em-input min-w-28 flex-1" value={search} onChange={event => setSearch(event.target.value)}
          maxLength={240} aria-label={uiText("knowledge.search")} placeholder={uiText("knowledge.search")} />
        <button type="submit" className="sb-tab">{uiText("knowledge.search")}</button>
        <label><input type="checkbox" checked={history} onChange={event => {
          clearResults();
          setOffset(0);
          setHistory(event.target.checked);
        }} /> {uiText("knowledge.history")}</label>
      </form>
      {failed && <p role="alert" className="text-danger">{uiText("knowledge.failed")}</p>}
      {!failed && page?.items.length === 0 && <p>{uiText("knowledge.empty")}</p>}
      <ul className="max-h-52 overflow-auto divide-y divide-border">
        {page?.items.map(item => <li key={item.key}>
          <button type="button" className="block w-full text-left p-2 hover:bg-surface-alt" aria-pressed={selected === item.key}
            onClick={() => {
              if (selected === item.key) { setRevision(item.matchedRevision ?? item.revision); return; }
              setRevisions(undefined);
              setRevision(item.matchedRevision ?? item.revision);
              setSelected(item.key);
            }}>
            <span className="block break-words">{item.summary ?? item.text}</span>
            <span className="text-text-muted">{new Date(item.updatedAt).toLocaleDateString()} · {item.tags.join(" · ")}</span>
          </button>
        </li>)}
      </ul>
      <div className="flex gap-2">
        {offset > 0 && <button className="sb-tab" type="button" onClick={() => {
          clearResults();
          setOffset(Math.max(0, offset - 20));
        }}>{uiText("knowledge.previous")}</button>}
        {page?.next !== undefined && <button className="sb-tab" type="button" onClick={() => {
          clearResults();
          setOffset(page.next!);
        }}>{uiText("knowledge.next")}</button>}
      </div>
      {selected && current && <article className="rounded border border-border p-2">
        <label>{uiText("knowledge.revision")} <select className="em-input" value={current.revision} onChange={event => setRevision(Number(event.target.value))}>
          {revisions?.map(row => <option key={row.revision} value={row.revision}>{row.revision} · {new Date(row.updatedAt).toLocaleString()}</option>)}
        </select></label>
        <p className="mt-2 whitespace-pre-wrap break-words">{current.text}</p>
        {current.details && <p className="mt-2 whitespace-pre-wrap break-words text-text-secondary">{current.details}</p>}
        <ul className="mt-2 text-text-muted">
          {current.sources.map((source, index) => <li className="break-all" key={index}>
            {uiText(source.deleted ? "knowledge.deleted" : source.type === "manual" ? "knowledge.manual" : "knowledge.session")}
            {source.sessionId && !source.deleted && " · " + source.sessionId}
            {source.entryId && !source.deleted && " · " + source.entryId}
          </li>)}
        </ul>
      </article>}
    </div>}
  </section>;
}
