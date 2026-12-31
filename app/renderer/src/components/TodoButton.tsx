import { memo, useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { ComposerPopover } from "./ui/ComposerPopover";
import { RoundedIcon } from "./ui/RoundedIcon";
import { Tooltip } from "./ui/Tooltip";

interface TodoButtonProps {
  projectPath: string;
  active?: boolean;
  captureTodo?: Ref<(text: string) => void>;
  onInsert?: (text: string) => void;
  draftReady?: boolean;
}

// 仅在输入框挂载时复位超宽标题，后续编辑、刷新清单都不移动光标。
function showTitleStart(input: HTMLInputElement | null) {
  if (!input || input.scrollWidth <= input.clientWidth) return;
  input.setSelectionRange(0, 0);
  input.scrollLeft = 0;
}

function TodoRows({ todos, children: row }: { todos: ProjectTodo[]; children: (todo: ProjectTodo) => JSX.Element }) {
  const [expanded, setExpanded] = useState(false);
  const completedId = useId();
  const completed = todos.filter(todo => todo.status === "done");
  return (
    <>
      {todos.filter(todo => todo.status === "open").map(row)}
      {completed.length > 0 && <>
        <button type="button" aria-expanded={expanded} aria-controls={completedId}
          className="flex w-full items-center gap-1.5 rounded-[var(--radius-md)] px-1.5 py-1.5 text-[length:var(--text-2xs)] text-text-muted hover:bg-surface-hover hover:text-text-primary"
          onClick={() => setExpanded(value => !value)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
            className={`transition-transform duration-spatial-fast ease-spatial-fast ${expanded ? "rotate-90" : ""}`}>
            <path d="m9 6 6 6-6 6" />
          </svg>
          {uiText("ui.TodoButton.completed")}
          <span className="tabular-nums">{completed.length}</span>
        </button>
        <div id={completedId} hidden={!expanded}>{expanded && completed.map(row)}</div>
      </>}
    </>
  );
}

export const TodoButton = memo(function TodoButton(props: TodoButtonProps): JSX.Element {
  return <ProjectTodoButton key={props.projectPath} {...props} />;
});

const ProjectTodoButton = memo(function ProjectTodoButton({
  projectPath, active = true, captureTodo, onInsert, draftReady = true,
}: TodoButtonProps): JSX.Element {
  useUiLocale();
  const [expanded, setOpen] = useState(false);
  const open = active && expanded;
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  const [todos, setTodos] = useState<ProjectTodo[] | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [capture, setCapture] = useState<{ title: string; note: string } | null>(null);
  const [editing, setEditing] = useState<{ id: number; title: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadRevision = useRef(0);
  const resolvedPath = useRef<string>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();

  // 右键摘录单独预填，保留面板内手打的未提交内容，也不改动对话草稿。
  useImperativeHandle(captureTodo, () => (text: string) => {
    if (!active || pending.current) return;
    const title = text.slice(0, 200).split(/\r?\n/, 1)[0]!.replace(/[\uD800-\uDBFF]$/, "");
    setCapture({ title, note: text.slice(title.length).trimStart() });
    setErr(null);
    setOpen(true);
  }, [active]);

  const load = useCallback(async () => {
    const revision = ++loadRevision.current;
    try {
      const r = await window.electronAPI.todos.list(projectPath);
      if (revision !== loadRevision.current) return;
      if (r.ok && Array.isArray(r.data?.todos)) {
        resolvedPath.current = r.projectPath ?? projectPath;
        setTodos(r.data.todos);
        setLoadError(null);
      } else setLoadError(r.error || uiText("messages.todoReadFailed"));
    } catch {
      if (revision === loadRevision.current) setLoadError(uiText("messages.todoReadFailed"));
    }
  }, [projectPath]);

  useEffect(() => {
    const unsub = window.electronAPI.todos.onChanged(data => {
      // 首次加载前还拿不到主进程规范化后的路径（例如 ~/…）。
      if (!pending.current && (!resolvedPath.current || data.projectPath === resolvedPath.current)) void load();
    });
    void load();
    return unsub;
  }, [load]);

  useEffect(() => {
    if (!open) return;
    void load();
    if (trigger.current?.matches(":focus-visible")) panel.current?.querySelector<HTMLElement>("button, input")?.focus();
  }, [open, load]);

  const mutate = async (operation: () => Promise<{ ok: boolean; error?: string }>, onSuccess?: () => void) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      const result = await operation();
      if (result.ok) {
        setErr(null);
        onSuccess?.();
      } else setErr(result.error || uiText("ui.TodoButton.saveFailed"));
    } catch {
      setErr(uiText("ui.TodoButton.saveFailed"));
    } finally {
      pending.current = false;
      setSaving(false);
      void load();
    }
  };

  const title = (capture?.title ?? draft).trim();
  const noteTooLong = (capture?.note.trim().length ?? 0) > 5000;
  const add = () => {
    if (!title || noteTooLong) return;
    void mutate(() => window.electronAPI.todos.add(projectPath, title, capture?.note.trim() || undefined), () => {
      if (capture) setCapture(null);
      else setDraft("");
    });
  };

  const saveEdit = () => {
    if (!editing?.title.trim()) return;
    void mutate(() => window.electronAPI.todos.update(projectPath, editing.id, editing.title.trim()), () => setEditing(null));
  };

  const openCount = todos?.filter(t => t.status === "open").length ?? 0;
  const label = uiText("ui.ChatBlocks.userToDos");
  const error = loadError || err;

  return (
    <div className="relative shrink-0">
      <Tooltip tip={open ? "" : label}>
        <button
          ref={trigger}
          type="button"
          className="inp-icon-btn relative"
          disabled={!active}
          aria-label={label}
          aria-haspopup="dialog"
          aria-controls={open ? panelId : undefined}
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
        >
          <RoundedIcon name="todo" size={17} />
          {openCount > 0 && (
            <span className="absolute top-0 -right-[3px] min-w-[11px] h-[11px] px-0.5 rounded-full bg-accent text-text-inverse text-[8px] font-semibold leading-[11px] text-center pointer-events-none">
              {openCount}
            </span>
          )}
        </button>
      </Tooltip>

      {open && (
        <ComposerPopover anchor={trigger} panel={panel} id={panelId} aria-label={label}
          onDismiss={reason => { setOpen(false); if (reason === "escape") trigger.current?.focus(); }}
          className="em-flat-fields flex w-[360px] flex-col">
          <div className="shrink-0 px-3 pt-2.5 pb-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-text-primary">{capture ? uiText("ui.TodoButton.capture") : label}</span>
              {!capture && <span className="text-[length:var(--text-3xs)] text-text-muted">{todos === null ? "…" : uiText("ui.TodoButton.remainingItems", { v0: openCount, v1: todos.length })}</span>}
            </div>
            <div className="mt-1 text-[length:var(--text-3xs)] text-text-muted">{uiText("ui.TodoButton.scope")}</div>
          </div>
          {error && <div role="alert" className="px-3 py-1.5 text-[length:var(--text-3xs)] text-danger">{appText(error)}</div>}

          {!capture && <div className="max-h-64 min-h-0 overflow-y-auto px-1.5">
            {todos?.length === 0 && !loadError && (
              <div className="px-3 py-3 text-xs text-text-muted text-center">{uiText("ui.TodoButton.noToDosAddAnIdeaOr")}</div>
            )}
            <TodoRows todos={todos ?? []}>{t => (
              <div key={t.id} className="group">
                <div className="flex items-start gap-2 rounded-[var(--radius-md)] px-1.5 py-1.5 hover:bg-surface-hover focus-within:bg-surface-hover transition-colors">
                  <button
                    type="button"
                    role="checkbox" aria-checked={t.status === "done"} aria-label={t.title}
                    className={`mt-0.5 size-4 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                      t.status === "done"
                        ? "bg-accent-subtle text-accent"
                        : "bg-[var(--field-idle)] text-transparent hover:bg-accent-subtle hover:text-accent"
                    }`}

                    disabled={saving}
                    onClick={() => void mutate(() => window.electronAPI.todos.toggle(projectPath, t.id))}
                  >
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
                  </button>
                  {editing?.id === t.id ? (
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <input autoFocus ref={showTitleStart} aria-label={uiText("menu.edit")} maxLength={200}
                        className="em-input w-full px-2 py-1 text-xs" value={editing.title} disabled={saving}
                        onChange={event => setEditing({ id: t.id, title: event.target.value })}
                        onKeyDown={event => {
                          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                          if (event.key === "Enter") { event.preventDefault(); void saveEdit(); }
                          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!saving) setEditing(null); }
                        }} />
                      <div className="flex gap-2 text-xs">
                        <button type="button" className="text-accent disabled:opacity-40" disabled={saving || !editing.title.trim()} onClick={() => void saveEdit()}>{uiText("ui.TodoButton.save")}</button>
                        <button type="button" className="text-text-secondary" disabled={saving} onClick={() => setEditing(null)}>{uiText("common.cancel")}</button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      {t.note ? (
                        <button type="button" aria-expanded={expandedId === t.id}
                          className={`flex-1 min-w-0 text-left text-xs leading-relaxed break-words ${t.status === "done" ? "text-text-muted line-through" : "text-text-primary"}`}
                          onClick={() => setExpandedId(value => value === t.id ? null : t.id)}>
                          {t.title} <RoundedIcon name="notes" size={12} className="inline-block text-text-muted" />
                        </button>
                      ) : (
                        <span className={`flex-1 min-w-0 text-xs leading-relaxed break-words ${t.status === "done" ? "text-text-muted line-through" : "text-text-primary"}`}>{t.title}</span>
                      )}
                      {onInsert && <Tooltip tip={uiText("ui.TodoButton.insert")} className="shrink-0">
                        <button type="button" disabled={saving || !draftReady} aria-label={uiText("ui.TodoButton.insert")}
                          className="inline-flex size-5 items-center justify-center rounded-[var(--radius-sm)] text-accent enabled:hover:bg-accent-subtle disabled:text-text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)_and_(pointer:coarse)]:opacity-100 transition-opacity"
                          onClick={() => { setOpen(false); onInsert([t.title, t.note].filter(Boolean).join("\n\n")); }}>
                          <RoundedIcon name="back" size={16} className="-rotate-45" />
                        </button>
                      </Tooltip>}
                    </div>
                  )}
                  <button type="button" aria-label={uiText("menu.edit")} title={uiText("menu.edit")}
                    disabled={saving} className="text-text-muted hover:text-text-primary shrink-0 mt-0.5 disabled:opacity-40"
                    onClick={() => { setEditing({ id: t.id, title: t.title }); setErr(null); }}>
                    {/* User supplied Lucide square-pen, scaled to match the row controls. */}
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/></svg>
                  </button>
                  <button
                    type="button"
                    aria-label={uiText("ui.AgentTemplateSettings.delete")}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-text-muted hover:text-danger transition-opacity shrink-0 mt-0.5"

                    disabled={saving}
                    onClick={() => void mutate(() => window.electronAPI.todos.remove(projectPath, t.id), () => {
                      if (editing?.id === t.id) setEditing(null);
                      if (expandedId === t.id) setExpandedId(null);
                    })}
                  >
                    <RoundedIcon name="close" size={13} />
                  </button>
                </div>
                {expandedId === t.id && t.note && (
                  <div className="px-3 pb-2 pl-[26px] text-[length:var(--text-3xs)] text-text-secondary whitespace-pre-wrap max-h-40 overflow-y-auto">{t.note}</div>
                )}
              </div>
            )}</TodoRows>
          </div>}

          <div className="shrink-0 space-y-2 px-3 pt-2 pb-2.5">
            <div className="flex items-center gap-1.5">
              <input
                key={capture ? "capture" : "add"}
                autoFocus={!!capture}
                ref={capture ? showTitleStart : undefined}
                value={capture?.title ?? draft}
                readOnly={saving}
                aria-label={uiText("ui.TodoButton.title")}
                onChange={e => capture ? setCapture({ ...capture, title: e.target.value }) : setDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== "Enter") return;
                  e.preventDefault();
                  add();
                }}
                placeholder={uiText("ui.TodoButton.addAToDoEnterToConfirm")}
                className="em-input flex-1 min-w-0 h-8 px-2.5 text-xs"
              />
              {!capture && <button type="button" onClick={add} disabled={saving || !title}
                className="btn-accent h-8 px-3 rounded-[var(--radius-lg)] text-xs disabled:opacity-40 disabled:cursor-not-allowed shrink-0">{uiText("ui.TodoButton.add")}</button>}
            </div>
            {capture && <>
              <textarea className="em-input block w-full resize-none px-2.5 py-2 text-xs" rows={3} readOnly={saving}
                aria-label={uiText("ui.TodoButton.note")} placeholder={uiText("ui.TodoButton.note")}
                value={capture.note} onChange={e => setCapture({ ...capture, note: e.target.value })} />
              {noteTooLong && <div role="alert" className="text-xs text-danger">{uiText("ui.TodoButton.noteTooLong")}</div>}
              <div className="flex items-center justify-end gap-3">
                <button type="button" disabled={saving} className="text-xs text-text-secondary"
                  onClick={() => { setCapture(null); setErr(null); }}>{uiText("common.cancel")}</button>
                <button type="button" onClick={add} disabled={saving || !title || noteTooLong}
                  className="btn-accent h-8 px-3 rounded-[var(--radius-lg)] text-xs disabled:opacity-40">{uiText("ui.TodoButton.add")}</button>
              </div>
            </>}
          </div>
        </ComposerPopover>
      )}
    </div>
  );
});
