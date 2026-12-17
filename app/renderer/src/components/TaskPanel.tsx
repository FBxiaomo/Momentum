import { uiText, useUiLocale } from "../lib/i18n";
import { useState, useRef, useEffect, useCallback, useId } from "react";
import { useDelegationStore } from "../stores/delegation-store";

interface TaskPanelProps {
  projectPath: string;
}

interface ProjectTask {
  id: string;
  title: string;
  description?: string;
  status: string;
}

const STATUS_ICON: Record<string, JSX.Element> = {
  done: <svg viewBox="0 0 12 12" fill="none" className="w-3 h-3 shrink-0"><circle cx="6" cy="6" r="5" className="fill-success stroke-success" strokeWidth="1"/><path d="M3.5 6l2 2 3-4" className="stroke-inverse" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/></svg>,
  building: <svg viewBox="0 0 12 12" fill="none" className="w-3 h-3 shrink-0"><circle cx="6" cy="6" r="5" className="fill-warning stroke-warning" strokeWidth="1"/><circle cx="6" cy="6" r="2.5" className="fill-inverse animate-pulse"/></svg>,
  evaluating: <svg viewBox="0 0 12 12" fill="none" className="w-3 h-3 shrink-0"><circle cx="6" cy="6" r="5" className="fill-accent stroke-accent" strokeWidth="1"/><circle cx="6" cy="6" r="2.5" className="fill-inverse animate-pulse"/></svg>,
  failed: <svg viewBox="0 0 12 12" fill="none" className="w-3 h-3 shrink-0"><circle cx="6" cy="6" r="5" className="fill-danger stroke-danger" strokeWidth="1"/><path d="M4 4l4 4M8 4l-4 4" className="stroke-inverse" strokeWidth="1.2" strokeLinecap="round"/></svg>,
  pending: <svg viewBox="0 0 12 12" fill="none" className="w-3 h-3 shrink-0"><circle cx="6" cy="6" r="5" className="fill-none stroke-muted" strokeWidth="1"/></svg>,
};

// ── Task Row (hover to expand) ──────────────────────

function TaskRow({ task, runningExec }: { task: ProjectTask; runningExec?: { status: string; durationMs: number } }): JSX.Element {
  useUiLocale();
  const [expanded, setExpanded] = useState(false);
  const descriptionId = useId();
  const hasDesc = !!task.description;
  const Row = hasDesc ? "button" : "div";
  // 委派实时执行覆盖静态 building/evaluating 心跳:显示「运行中 · Ns」
  const isRunning = runningExec?.status === "running";
  const displayStatus = isRunning ? "running" : task.status;
  const durText = isRunning ? uiText("ui.TaskPanel.runningS", { v0: Math.max(1, Math.round(runningExec.durationMs / 1000)) }) : undefined;

  return (
    <div
      className={`group rounded-[var(--radius-lg)] motion-effects-fast ${displayStatus === "building" || displayStatus === "running" || displayStatus === "evaluating" ? "bg-accent-bg" : displayStatus === "failed" ? "bg-danger-soft" : "em-hover-control"} ${displayStatus === "done" ? "opacity-60 hover:opacity-100" : ""}`}
    >
      <Row
        type={hasDesc ? "button" : undefined}
        aria-expanded={hasDesc ? expanded : undefined}
        aria-controls={hasDesc ? descriptionId : undefined}
        className={`flex w-full items-center gap-2.5 rounded-[var(--radius-lg)] px-2.5 py-2 text-left ${hasDesc ? "cursor-pointer focus-visible:outline-accent focus-visible:-outline-offset-2" : "cursor-default"}`}
        onClick={hasDesc ? () => setExpanded(value => !value) : undefined}
      >
        {isRunning ? (
          <svg viewBox="0 0 12 12" fill="none" className="w-3.5 h-3.5 shrink-0 animate-spin text-accent"><circle cx="6" cy="6" r="5" stroke="currentColor" strokeWidth="1.5" opacity="0.3"/><path d="M11 6a5 5 0 00-5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
        ) : (
          <span className="shrink-0">{STATUS_ICON[task.status]}</span>
        )}
        <span className={`text-[length:var(--text-11)] truncate flex-1 leading-snug ${displayStatus === "done" ? "text-text-secondary" : (displayStatus === "building" || displayStatus === "running" || displayStatus === "evaluating") ? "text-text-primary font-medium" : displayStatus === "failed" ? "text-danger" : "text-text-secondary"}`}>
          {task.title}
          {durText && <span className="ml-1.5 text-[length:var(--text-2xs)] text-accent tabular-nums">{durText}</span>}
        </span>
        {hasDesc && (
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
            className={`w-3 h-3 shrink-0 text-text-muted transition-transform ${expanded ? "rotate-180 duration-spatial-fast ease-spatial-fast" : "duration-exit ease-exit"}`}>
            <path d="M4 6l4 4 4-4" />
          </svg>
        )}
      </Row>
      {hasDesc && (
        <div id={descriptionId} className="md-fold" inert={!expanded} aria-hidden={!expanded}>
          <div>
            <p className="px-2.5 pb-2 pl-8 text-[length:var(--text-2xs)] text-text-secondary leading-relaxed">{task.description}</p>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main Panel ──────────────────────────────────────

export function TaskPanel({ projectPath }: TaskPanelProps): JSX.Element {
  useUiLocale();
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [loadError, setLoadError] = useState(false);
  const taskExecutions = useDelegationStore((s) => s.taskExecutions);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [userScrolled, setUserScrolled] = useState(false);

  useEffect(() => {
    if (!projectPath) return;
    let request = 0;
    const refresh = async () => {
      const current = ++request;
      try {
        const { tasks } = await window.electronAPI.task.read(projectPath);
        if (current !== request) return;
        setTasks(tasks.filter((task) => !task.title.includes("{{")));
        setLoadError(false);
      } catch (error) {
        if (current !== request) return;
        console.error("[TaskPanel] Could not read task.json:", error);
        setLoadError(true);
      }
    };
    const off = window.electronAPI.agent.onTaskStatus(({ projectPath: eventPath }) => {
      if (!eventPath || eventPath === projectPath) void refresh();
    });
    void refresh();
    return () => { request++; off(); };
  }, [projectPath]);

  useEffect(() => () => {
    if (scrollTimeout.current) clearTimeout(scrollTimeout.current);
  }, []);

  const doneCount = tasks.filter((task) => task.status === "done").length;

  // 倒序渲染:最新的任务在最前(原 task.json 顺序为任务 1 在顶)
  const reversedTasks = [...tasks].reverse();

  const runningIdx = reversedTasks.findIndex((t) => t.status === "building" || t.status === "evaluating");

  const centerRunning = useCallback(() => {
    if (runningIdx < 0 || !listRef.current) return;
    const el = listRef.current;
    if (runningIdx >= el.children.length) return;
    const row = el.children[runningIdx] as HTMLElement;
    el.scrollTo({ top: row.offsetTop - el.clientHeight / 2 + row.clientHeight / 2, behavior: "smooth" });
  }, [runningIdx]);

  useEffect(() => {
    if (!userScrolled) centerRunning();
  }, [runningIdx, userScrolled, centerRunning]);

  const handleScroll = useCallback(() => {
    setUserScrolled(true);
    if (scrollTimeout.current) clearTimeout(scrollTimeout.current);
    scrollTimeout.current = setTimeout(() => {
      setUserScrolled(false);
      centerRunning();
    }, 5000);
  }, [centerRunning]);

  return (
    <div className="h-full flex flex-col">
      {/* Header:标题 + 进度条 */}
      <div className="flex items-center gap-2 h-9 px-3 shrink-0">
        <span className="text-[length:var(--text-11)] font-semibold tracking-[0.04em] uppercase text-text-secondary">{uiText("nav.tasks")}</span>
        {tasks.length > 0 && (
          <span className="ml-auto text-[length:var(--text-2xs)] text-text-secondary tabular-nums">{doneCount}/{tasks.length} {uiText("ui.TaskPanel.completed")}</span>
        )}
      </div>

      {/* Task list — mint container always visible, fixed area */}
      <div className="flex-1 min-h-0 flex flex-col px-2.5 pt-[3px] pb-2">
        {loadError && <p role="alert" className="px-2.5 py-2 text-xs text-danger">{uiText("ui.TaskPanel.couldNotReadTasks")}</p>}
        <div ref={listRef} onScroll={handleScroll} className="flex-1 min-h-0 overflow-y-auto space-y-1.5">
          {reversedTasks.length > 0 ? (
            reversedTasks.map((task) => (
              <TaskRow key={task.id} task={task} runningExec={taskExecutions[task.id]} />
            ))
          ) : !loadError && (
            <div className="flex items-center justify-center flex-1 py-8 text-[length:var(--text-2xs)] text-text-secondary">{uiText("ui.TaskPanel.noTasks")}</div>
          )}
        </div>
      </div>
    </div>
  );
}
