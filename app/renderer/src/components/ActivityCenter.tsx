import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { uiText, useUiLocale } from "../lib/i18n";
import { useChatViewMode } from "../stores/chat-view-mode";
import { useIssueStore } from "../stores/issue-store";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { Modal } from "./ui/Modal";
import { RoundedIcon } from "./ui/RoundedIcon";
import { SelectionIndicator } from "./ui/SelectionIndicator";
import { TaskPanel, type ProjectTask } from "./TaskPanel";
import { IssuePanel } from "./IssuePanel";
import { RunPanel } from "./RunPanel";
import "./activity-center.css";

const tabs = [
  { id: "tasks", icon: "tasks", label: "nav.tasks", countLabel: "activity.unfinished" },
  { id: "runs", icon: "play", label: "nav.runs", countLabel: "activity.running" },
  { id: "issues", icon: "issue", label: "nav.issues", countLabel: "activity.unresolved" },
] as const;
type ActivityTab = typeof tabs[number]["id"];

// 入口和面板共用任务与问题快照。收起时只监听状态，不订阅逐行进程输出。
function useProjectActivity(projectPath: string) {
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [taskError, setTaskError] = useState(false);
  const [running, setRunning] = useState(0);
  const [ready, setReady] = useState(false);
  const taskRequest = useRef(0);
  const runRequest = useRef(0);
  const loadIssues = useIssueStore(s => s.load);
  const unresolved = useIssueStore(s => s.projectPath === projectPath
    ? s.issues.filter(issue => issue.status === "open").length : 0);

  const readTasks = useCallback(async () => {
    const request = ++taskRequest.current;
    try {
      const data = await window.electronAPI.task.read(projectPath);
      if (request !== taskRequest.current) return;
      setTasks(data.tasks.filter(task => !task.title.includes("{{")));
      setTaskError(false);
    } catch (error) {
      if (request !== taskRequest.current) return;
      console.error("[ActivityCenter] Could not read task.json", error);
      setTaskError(true);
    }
  }, [projectPath]);

  const readRunning = useCallback(async () => {
    const request = ++runRequest.current;
    try {
      const ids = await window.electronAPI.process.runningIds(projectPath);
      if (request === runRequest.current) setRunning(ids.length);
    } catch (error) {
      if (request === runRequest.current) console.error("[ActivityCenter] Could not read running commands", error);
    }
  }, [projectPath]);

  const refresh = useCallback(() => Promise.all([readTasks(), readRunning(), loadIssues(projectPath)]),
    [readTasks, readRunning, loadIssues, projectPath]);

  useEffect(() => {
    let current = true;
    const offTasks = window.electronAPI.agent.onTaskStatus(event => {
      if (!event.projectPath || event.projectPath === projectPath) void readTasks();
    });
    const offIssues = window.electronAPI.issue.onChanged(event => {
      if (event.projectPath === projectPath) void loadIssues(projectPath);
    });
    const offRuns = window.electronAPI.process.onStatusChanged(event => {
      if (event.projectPath === projectPath) void readRunning();
    });
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    void refresh().then(() => { if (current) setReady(true); });
    return () => {
      current = false;
      taskRequest.current++;
      runRequest.current++;
      offTasks();
      offIssues();
      offRuns();
      window.removeEventListener("focus", onFocus);
    };
  }, [projectPath, readTasks, readRunning, loadIssues, refresh]);

  const counts = { tasks: tasks.filter(task => task.status !== "done").length, runs: running, issues: unresolved };
  return { tasks, taskError, counts, ready, refresh };
}

export function ActivityCenter({ projectPath, projectName }: { projectPath: string; projectName: string }): JSX.Element {
  useUiLocale();
  const mode = useChatViewMode();
  const { tasks, taskError, counts, ready, refresh } = useProjectActivity(projectPath);
  const [tab, setTab] = useState<ActivityTab | "loading" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const title = uiText("activity.title");
  const summary = tabs.filter(item => counts[item.id] > 0)
    .map(item => uiText(item.countLabel, { v0: counts[item.id] })).join(" · ");
  const preferred = counts.runs ? "runs" : counts.issues ? "issues" : counts.tasks || mode === "work" ? "tasks" : "runs";

  // 仅在打开时选页。即便其他分组收到事件，也不打断正在阅读或编辑的内容。
  useEffect(() => {
    if (tab === "loading" && ready) setTab(preferred);
  }, [tab, ready, preferred]);
  const open = () => {
    setTab(ready ? preferred : "loading");
    if (ready) void refresh();
  };
  const close = () => setTab(null);
  const navigate = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = event.key === "ArrowRight" ? (index + 1) % tabs.length
      : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
      : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    const target = tabs[next]!.id;
    setTab(target);
    document.getElementById(id + "-tab-" + target)?.focus();
  };

  return <>
    <button ref={trigger} type="button" className="project-activity-trigger no-drag" aria-haspopup="dialog"
      aria-expanded={tab !== null} aria-controls={tab ? id : undefined} aria-label={title}
      aria-description={summary || undefined} title={summary ? title + " · " + summary : title} onClick={open}>
      <RoundedIcon name="activity" size={17} />
      {summary && <span className="project-activity-dot" aria-hidden="true" />}
    </button>
    {tab && <Modal onClose={close} overlayClose="press-release" overlayClassName="project-activity-overlay" returnFocusTo={trigger.current}>
      <section id={id} className="project-activity-drawer em-glass motion-drawer-in" role="dialog" aria-modal="true" aria-labelledby={id + "-title"}>
        <header>
          <h2 id={id + "-title"}>{title}</h2>
          <span title={projectName}>{projectName}</span>
          <DialogCloseButton onClick={close} />
        </header>
        <div role="tablist" className="activity-center-tabs" aria-label={title}>
          <SelectionIndicator value={tab} selector='button[aria-selected="true"]' />
          {tabs.map((item, index) => {
            const count = counts[item.id];
            const selected = tab === item.id;
            const label = uiText(item.label);
            return <button key={item.id} type="button" role="tab" id={id + "-tab-" + item.id}
              aria-selected={selected} aria-controls={id + "-panel-" + item.id} aria-label={label}
              aria-description={uiText(item.countLabel, { v0: count })} tabIndex={selected || (tab === "loading" && index === 0) ? 0 : -1}
              className={selected ? "active" : ""} onClick={() => setTab(item.id)} onKeyDown={event => navigate(event, index)}>
              <RoundedIcon name={item.icon} size={14} />
              <span>{label}</span>
              {count > 0 && <span className="activity-center-count" aria-hidden="true">{count}</span>}
            </button>;
          })}
        </div>
        {tab === "loading" && <div role="status" className="m-auto text-xs text-text-secondary">{uiText("ui.MobileWebTab.loading")}</div>}
        {tabs.map(item => <div key={item.id} role="tabpanel" tabIndex={0} hidden={tab !== item.id} id={id + "-panel-" + item.id}
          aria-labelledby={id + "-tab-" + item.id} className="activity-center-body">
          {tab === item.id && (tab === "tasks" ? <TaskPanel projectPath={projectPath} tasks={tasks} loadError={taskError} />
            : tab === "issues" ? <IssuePanel projectPath={projectPath} />
            : <RunPanel projectPath={projectPath} onOpenScript={close} />)}
        </div>)}
      </section>
    </Modal>}
  </>;
}
