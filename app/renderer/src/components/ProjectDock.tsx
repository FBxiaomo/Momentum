import { forwardRef, lazy, Suspense, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { IS_LITE } from "@shared/edition";
import type { AttachmentPreview } from "@shared/attachment-preview";
import { isProjectDocument } from "@shared/file-read";
import { isImagePath } from "@shared/image-files";
import { uiText, useUiLocale } from "../lib/i18n";
import { useViewerStore } from "../stores/viewer-store";
import { useMountedEditors } from "../lib/use-mounted-editors";
import { confirmDialog } from "./ui/ConfirmDialog";
import { RoundedIcon } from "./ui/RoundedIcon";
import { ProjectDeliveries } from "./ProjectDeliveries";
import { ChatHtmlPreviewFrame } from "./ChatHtmlPreview";
import { CreateProjectFile, DockFiles } from "./DockFiles";
import { LiteWindowsTools } from "./LiteWindowsTools";
import { ProjectTerminal } from "./ProjectTerminal";
import "./project-dock.css";

const dockWidthKey = "momentum.projectDock.width";
function readDockWidth() {
  try {
    const value = Number(localStorage.getItem(dockWidthKey));
    return Number.isSafeInteger(value) && value >= 350 ? value : undefined;
  } catch { return undefined; }
}

const Editor = lazy(() => import("./EditorPanel").then(m => ({ default: m.EditorPanel })));
const pages = [
  ["deliveries", "notes"], ["files", "folderOpen"], ["terminal", "terminal"],
] as const;
type Page = typeof pages[number][0];
type OpenFile = { path: string; name: string; source?: boolean; line?: number };
type Document = Omit<OpenFile, "line"> & { project: string; dirty: boolean; revision: number; revealLine?: { line: number } };
const documentId = (file: Document) => JSON.stringify([file.project, file.path]);
export interface ProjectDockHandle {
  preview: (html: string) => void;
  open: (page: Page, file?: OpenFile) => void;
}
interface Props {
  project: string;
  visible: boolean;
  onVisible: (value: boolean) => void;
  onSession: (id: string) => void;
}

function DocumentPreview({ path }: { path: string }) {
  const [result, setResult] = useState<AttachmentPreview>();
  useEffect(() => {
    let live = true;
    void window.electronAPI.file.previewDocument(path).then(value => { if (live) setResult(value); },
      () => { if (live) setResult({ kind: "unavailable", reason: "missing" }); });
    return () => { live = false; };
  }, [path]);
  if (!result) return <p className="dock-empty" role="status">{uiText("ui.EditorPanel.loading")}</p>;
  if (result.kind !== "text") return <p className="dock-empty" role="status">
    {uiText("attachmentPreview." + (result.kind === "unavailable" ? result.reason : "unsupported"))}
  </p>;
  return <div className="dock-scroll dock-document">
    <strong>{uiText("dock.extract")}</strong>
    <pre>{result.text || uiText("attachmentPreview.empty")}</pre>
    {result.truncated && <p>{uiText("attachmentPreview.truncated")}</p>}
  </div>;
}

function Picture({ path, name, onSource }: OpenFile & { onSource: () => void }) {
  const [src, setSrc] = useState<string | null>();
  useEffect(() => {
    let live = true;
    void window.electronAPI.file.readImage(path).then(url => { if (live) setSrc(url); }, () => { if (live) setSrc(null); });
    return () => { live = false; };
  }, [path]);
  return <div className="dock-picture">
    {src ? <button type="button" title={uiText("dock.enlarge")} onClick={() => useViewerStore.getState().openImage(src, name)}>
      <img alt={name} src={src} /></button> :
      <p>{uiText(src === null ? "ui.viewer-store.couldNotReadImage" : "ui.EditorPanel.loading")}</p>}
    {/\.svg$/i.test(path) && <button type="button" onClick={onSource}>{uiText("ui.EditorPanel.source")}</button>}
  </div>;
}

export const ProjectDock = forwardRef<ProjectDockHandle, Props>(function ProjectDock({ project, visible, onVisible, onSession }, ref) {
  useUiLocale();
  const [page, setPage] = useState<Page>("deliveries");
  const [visited, setVisited] = useState<Set<Page>>(new Set());
  const [documents, setDocuments] = useState<Document[]>([]);
  const [selected, setSelected] = useState("");
  const [treeOpened, setTreeOpened] = useState(false);
  const [browsing, setBrowsing] = useState(true);
  const [wide, setWide] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const [width, setWidth] = useState(readDockWidth);
  const dragOffset = useRef(0);
  const [snippet, setSnippet] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [running, setRunning] = useState(false);
  const [resizing, setResizing] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const currentTab = useRef<HTMLButtonElement>(null);
  const files = documents.filter(doc => doc.project === project);
  const current = files.find(doc => doc.path === selected) ?? files.at(-1);
  const mounted = useMountedEditors(
    documents.map(file => ({ id: documentId(file), dirty: file.dirty })),
    current && documentId(current),
  );
  const coversChat = wide || overlay;
  const editing = page === "files" && !browsing && !!current;

  // Keep the preferred width even when a smaller workspace temporarily clamps it.
  useEffect(() => {
    if (resizing) return;
    try {
      if (width === undefined) localStorage.removeItem(dockWidthKey);
      else localStorage.setItem(dockWidthKey, String(width));
    } catch { /* The current window still retains its width. */ }
  }, [width, resizing]);

  const select = (next: Page) => {
    setPage(next);
    setVisited(old => old.has(next) ? old : new Set([...old, next]));
  };

  const update = (file: Document, patch: Partial<Document>) => {
    setDocuments(all => all.map(d => d.path === file.path && d.project === file.project ? { ...d, ...patch } : d));
  };
  const openFile = (path: string, name: string, source = false, line?: number) => {
    // Windows tool results and file tree entries may use different separators.
    if (/^[A-Za-z]:/.test(path)) path = project.includes("\\") ? path.replaceAll("/", "\\") : path.replaceAll("\\", "/");
    const revealLine = line === undefined ? undefined : { line };
    setDocuments(all => {
      const existing = all.find(d => d.project === project && d.path === path);
      if (!existing) return [...all, { project, path, name, source, revealLine, dirty: false, revision: 0 }];
      if (revealLine || source && !existing.source) return all.map(d => d === existing
        ? { ...d, source: source || d.source, revealLine } : d);
      return all;
    });
    setSelected(path);
    setBrowsing(false);
    select("files");
  };
  const preview = (html: string) => {
    setSnippet(html);
    setCreating(false);
    select("deliveries");
    onVisible(true);
  };
  useImperativeHandle(ref, () => ({
    preview,
    open(next, file) {
      if (next === "deliveries") setSnippet(undefined);
      if (file) openFile(file.path, file.name, file.source, file.line);
      else { if (next === "files") setBrowsing(true); select(next); }
      onVisible(true);
    },
  }));

  useLayoutEffect(() => {
    setSelected("");
    setTreeOpened(false);
    setBrowsing(true);
    setSnippet(undefined);
    setPage("deliveries");
    setVisited(new Set());
    setWide(false);
    // Retain unsaved editor models across project switches, never show them in another project.
    setDocuments(old => old.filter(doc => doc.project === project || doc.dirty));
  }, [project]);
  useEffect(() => {
    if (visible) setVisited(old => old.has(page) ? old : new Set([...old, page]));
  }, [page, visible]);

  useEffect(() => {
    if (page === "files" && !editing) setTreeOpened(true);
  }, [page, editing]);

  useLayoutEffect(() => {
    const parent = panel.current?.parentElement;
    if (!parent) return;
    const measure = () => setOverlay(parent.clientWidth < 760);
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(parent);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  useLayoutEffect(() => {
    const chat = panel.current?.parentElement?.querySelector<HTMLElement>(".project-chat-column");
    if (!chat || !visible || !coversChat) return;
    chat.inert = true;
    if (!panel.current?.contains(document.activeElement)) panel.current?.querySelector<HTMLButtonElement>("[aria-pressed=true]")?.focus();
    return () => { chat.inert = false; };
  }, [visible, coversChat]);

  useLayoutEffect(() => {
    if (!visible) {
      setWide(false);
      setResizing(false);
    }
  }, [visible]);

  useLayoutEffect(() => {
    const tab = currentTab.current?.parentElement;
    const strip = tab?.parentElement;
    if (!visible || page !== "files" || !tab || !strip) return;
    const reveal = () => {
      const bounds = strip.getBoundingClientRect();
      const item = tab.getBoundingClientRect();
      if (item.right > bounds.right) strip.scrollLeft += Math.ceil(item.right - bounds.right);
      else if (item.left < bounds.left) strip.scrollLeft -= Math.ceil(bounds.left - item.left);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [current?.path, visible, page, editing, files.length]);

  const close = () => {
    setWide(false);
    onVisible(false);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".project-dock-trigger")?.focus({ preventScroll: true }));
  };
  const discard = async (doc: Document) => !doc.dirty || confirmDialog({
    title: uiText("dock.unsaved"), message: uiText("dock.discardBody", { v0: doc.name }),
    confirmText: uiText("settings.unsaved.discard"), danger: true,
  });
  const closeFile = async (doc: Document) => {
    if (!await discard(doc)) return;
    setDocuments(all => all.filter(item => item.path !== doc.path || item.project !== doc.project));
    if (files.length === 1) setBrowsing(true);
  };
  const resize = (amount: number) => {
    const available = panel.current?.parentElement?.clientWidth ?? 840;
    setWidth(Math.round(Math.max(350, Math.min(amount, available - 380))));
  };
  return <>
    {visible && overlay && !wide && <button type="button" className="dock-scrim" tabIndex={-1}
      aria-label={uiText("common.close")} onClick={close} />}
    <aside id="project-dock" ref={panel} className="project-dock" inert={!visible} aria-hidden={!visible}
    aria-label={uiText("dock.title")} data-open={visible} data-wide={wide} data-resizing={resizing}
    style={width ? { "--dock-size": width + "px" } as React.CSSProperties : undefined}
    onKeyDown={e => {
      if (e.key === "Escape" && !e.defaultPrevented && !(e.target as Element).closest(".monaco-editor,input")) {
        e.stopPropagation();
        if (wide) setWide(false);
        else if (editing) setBrowsing(true);
        else close();
      }
    }}>
    <div className="dock-frame">
      <header className="dock-header">
        <nav aria-label={uiText("dock.title")}>
          {pages.map(([id, icon]) => <button key={id} type="button" aria-pressed={page === id}
            title={uiText("dock." + id)} aria-label={uiText("dock." + id)} onClick={() => { if (id === "files" && editing) setBrowsing(true); select(id); }}>
            <RoundedIcon name={icon} size={16} /><span>{uiText("dock." + id)}</span>
            {((id === "terminal" && running) || (id === "files" && files.some(f => f.dirty))) &&
              <i className="dock-indicator" aria-label={uiText(id === "terminal" ? "dock.running" : "dock.unsaved")} />}
          </button>)}
        </nav>
        {page === "files" && current && <div className="dock-file-row">
          {editing && <button className="dock-back" type="button" title={uiText("dock.browse")} aria-label={uiText("dock.browse")}
            onClick={() => setBrowsing(true)}><RoundedIcon name="back" size={17} /></button>}
          <div className="dock-tabs">
            {files.map(file => <div key={file.path} className="dock-tab" data-selected={editing && file === current}>
              <button type="button" title={file.path} aria-pressed={editing && file === current} ref={file === current ? currentTab : undefined}
                onClick={() => { setSelected(file.path); setBrowsing(false); }}>
                {file.dirty ? <i className="dock-indicator" aria-label={uiText("dock.unsaved")} /> : <RoundedIcon name="file" size={13} />}
                <span className="truncate">{file.name}</span>
              </button>
              <button type="button" aria-label={uiText("common.close") + " " + file.name} onClick={() => void closeFile(file)}>
                <RoundedIcon name="close" size={13} /></button>
            </div>)}
          </div>
          {editing && <>
            <button type="button" title={uiText("dock.reveal")} aria-label={uiText("dock.reveal")}
              onClick={() => void window.electronAPI.shell.revealInFolder(current.path)}><RoundedIcon name="external" size={14} /></button>
            <button type="button" title={uiText("dock.reload")} aria-label={uiText("dock.reload")}
              onClick={async () => { if (await discard(current)) update(current, { dirty: false, revision: current.revision + 1 }); }}>
              <RoundedIcon name="retry" size={14} /></button>
          </>}
        </div>}
        <button type="button" aria-label={uiText(wide ? "dock.restore" : "dock.expand")}
          title={uiText(wide ? "dock.restore" : "dock.expand")} onClick={() => setWide(!wide)}>
          <RoundedIcon name={wide ? "restore" : "maximize"} size={15} /></button>
        <button type="button" aria-label={uiText("common.close")} title={uiText("common.close")} onClick={close}>
          <RoundedIcon name="close" size={18} /></button>
      </header>
      {visited.has("deliveries") && project && <div key={project + ":deliveries"} className="dock-page" hidden={page !== "deliveries"}>
        {snippet !== undefined && <>
          <div className="dock-tools">
            <button type="button" aria-label={uiText("dock.back")} title={uiText("dock.back")} onClick={() => setSnippet(undefined)}>
              <RoundedIcon name="back" /></button>
            <strong className="flex-1 truncate">{uiText("chatHtmlPreview.title")}</strong>
            <button type="button" className="dock-save" onClick={() => setCreating(!creating)}>{uiText("dock.saveAs")}</button>
          </div>
          {creating && <CreateProjectFile project={project} content={snippet} onCancel={() => setCreating(false)}
            onCreated={(path, name) => { setSnippet(undefined); openFile(path, name, true); }} />}
          {visible && page === "deliveries" && (IS_LITE
            ? <pre className="dock-scroll p-4 whitespace-pre-wrap">{snippet}</pre>
            : <div className="dock-html"><ChatHtmlPreviewFrame html={snippet} /></div>)}
        </>}
        <div className="dock-page" hidden={snippet !== undefined}>
        <ProjectDeliveries project={project} active={visible && page === "deliveries" && snippet === undefined} onFile={openFile} onHtml={preview}
          onSession={id => { onSession(id); if (coversChat) close(); }} />
        </div>
      </div>}
      <div className="dock-page" hidden={page !== "files"}>
        {(treeOpened || (page === "files" && !editing)) && project && <div key={project + ":files"} className="dock-page" hidden={editing}>
          <DockFiles project={project} active={visible && page === "files" && !editing} onFile={openFile} />
        </div>}
        {documents.map(file => {
          if (!mounted.has(documentId(file))) return null;
          const active = current === file && editing && visible;
          return <div key={JSON.stringify([file.project, file.path, file.revision])} className="dock-buffer" hidden={!editing || current !== file}>
            {!IS_LITE && isProjectDocument(file.path) ? <DocumentPreview path={file.path} /> : isImagePath(file.path) && !file.source
              ? <Picture {...file} onSource={() => update(file, { source: true })} />
              : <Suspense fallback={<p className="dock-empty">{uiText("ui.EditorPanel.loading")}</p>}>
                <Editor fileName={file.name} filePath={file.path} revealLine={file.revealLine}
                  dock={{ active, dirty: file.dirty, source: file.source, onDirty: dirty => update(file, { dirty }) }} />
              </Suspense>}
          </div>;
        })}
      </div>
      {visited.has("terminal") && project && <div key={project + ":terminal"} className="dock-page" hidden={page !== "terminal"}>
        {IS_LITE && <LiteWindowsTools terminal />}
        <ProjectTerminal project={project} active={visible && page === "terminal"} onRunning={setRunning} />
      </div>}
    </div>
    {!coversChat && <div className="dock-resize" role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label={uiText("dock.resize")} aria-valuemin={350} aria-valuenow={Math.round(panel.current?.clientWidth || width || 400)}
      onDoubleClick={() => setWidth(undefined)}
      onKeyDown={e => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        resize((panel.current?.clientWidth ?? 400) + (e.key === "ArrowLeft" ? 24 : -24));
      }}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();
        dragOffset.current = e.clientX - (panel.current?.getBoundingClientRect().left ?? e.clientX);
        e.currentTarget.setPointerCapture(e.pointerId);
        setResizing(true);
      }}
      onPointerMove={e => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) resize((panel.current?.getBoundingClientRect().right ?? 0) - e.clientX + dragOffset.current);
      }}
      onLostPointerCapture={() => setResizing(false)} />}
  </aside>
  </>;
});
