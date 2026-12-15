import { useEffect, useRef, useState } from "react";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { FileTreePanel } from "./FileTreePanel";
import { RoundedIcon } from "./ui/RoundedIcon";

export function CreateProjectFile({ project, content = "", onCreated, onCancel }: {
  project: string; content?: string; onCreated: (path: string, name: string) => void; onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function create() {
    const file = name?.trim();
    if (saving || !file) return;
    if (/[\\/:*?"<>|]/.test(file) || file === "." || file.endsWith(".")) {
      setError(uiText("dock.badName"));
      return;
    }
    setSaving(true);
    const path = project.replace(/[\\/]$/, "") + (project.includes("\\") ? "\\" : "/") + file;
    try {
      await window.electronAPI.file.createFile(path, content);
      if (!mounted.current) return;
      onCreated(path, file);
    } catch (cause) {
      setError(appText(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      setSaving(false);
    }
  }

  return <form className="dock-new" onSubmit={e => { e.preventDefault(); void create(); }}>
      <div className="dock-tools">
        <input autoFocus disabled={saving} className="dock-search" aria-label={uiText("dock.new")} placeholder={uiText("dock.newHint")}
          value={name} onChange={e => { setError(""); setName(e.target.value); }}
          onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }} />
        <button type="submit" disabled={saving || !name.trim()}>{uiText("dock.create")}</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>;
}

export function DockFiles({ project, onFile, active }: {
  project: string; active: boolean; onFile: (path: string, name: string, source?: boolean) => void;
}) {
  useUiLocale();
  const [query, setQuery] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [collapse, setCollapse] = useState(0);
  const [creating, setCreating] = useState(false);
  const previous = useRef(active);
  useEffect(() => {
    if (active && !previous.current) setRefresh(value => value + 1);
    previous.current = active;
  }, [active]);

  return <>
    <div className="dock-tools">
      <label className="dock-search"><RoundedIcon name="search" size={15} />
        <input type="search" aria-label={uiText("dock.searchFiles")} placeholder={uiText("dock.searchFiles")}
          value={query} onChange={e => setQuery(e.target.value)} />
      </label>
      <button type="button" title={uiText("dock.new")} aria-label={uiText("dock.new")}
        aria-expanded={creating} onClick={() => setCreating(value => !value)}><RoundedIcon name="add" /></button>
      <button type="button" title={uiText("dock.fold")} aria-label={uiText("dock.fold")}
        onClick={() => { setQuery(""); setCollapse(n => n + 1); }}><RoundedIcon name="fold" /></button>
      <button type="button" title={uiText("dock.refresh")} aria-label={uiText("dock.refresh")}
        onClick={() => setRefresh(n => n + 1)}><RoundedIcon name="retry" /></button>
    </div>
    {creating && <CreateProjectFile project={project} onCancel={() => setCreating(false)} onCreated={(path, file) => {
      setCreating(false);
      setQuery("");
      setRefresh(value => value + 1);
      onFile(path, file, true);
    }} />}
    <div className="dock-scroll dock-tree">
      <FileTreePanel projectPath={project} query={query} refreshToken={refresh} collapseAllKey={collapse} onFileClick={onFile} />
    </div>
  </>;
}
