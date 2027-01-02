import { RoundedIcon } from "./ui/RoundedIcon";
import { navigateMenu } from "./ui/menu";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { applySessionActivity, type SessionActivity, type SessionEntry } from "../stores/session-activity";
import { sessionListActions } from "../stores/session-list-actions";
import { useTabStore } from "../stores/tab-store";
import { contextMenuPosition } from "./ContextMenu";
import { confirmDialog } from "./ui/ConfirmDialog";
import { toast } from "./ui/Toast";
import { SidebarSessionLoadingDots } from "./SidebarSessionLoadingDots";
import { SessionAutoNameItem, useNamingSessions } from "./SessionAutoNameItem";
import { delegateToSquad, squadDeletionNotice } from "./squad/state";
import { SQUAD_TASKS_ENABLED } from "./squad/availability";
import { prefetchSessionHistory } from "../lib/session-history-cache";
import { useTreeMotion } from "./use-tree-motion";

export interface ProjectTreeItem {
  id: string;
  name: string;
  path: string;
  exists?: boolean;
  lastOpenedAt?: string;
}

interface ProjectTreePanelProps {
  activeProjectId?: string;
  activeSessionId?: string;
  suppressSelectionHighlight?: boolean;
  searchQuery: string;
  refreshKey?: number;
  onSelectProject: (projectId: string) => void;
  onSelectSession: (projectId: string, projectPath: string, sessionId: string) => void;
  onNewSessionInProject: (projectId: string) => void;
  onShowProjectFiles: (projectId: string) => void;
  onOpenProjectSettings?: (projectId: string) => void;
  onRenameProject?: () => void;
  onDelegate?: () => void;
  onNewProject: () => void;
  onImportProject: () => void;
}

const DEFAULT_VISIBLE_SESSIONS = 6;
const PINNED_PROJECTS_STORAGE_KEY = "momentum-pinned-projects";
const PROJECT_ORDER_STORAGE_KEY = "momentum-project-order";
const LONG_PRESS_DRAG_MS = 260;
const LONG_PRESS_MOVE_CANCEL_PX = 6;
// 会话列表按项目缓存：面板重挂载时首帧直接显示已有会话，异步刷新结果到达后再覆盖
const sessionListCache = new Map<string, SessionEntry[]>();

function loadPinnedProjects(): Set<string> {
  try {
    const raw = localStorage.getItem(PINNED_PROJECTS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === "string"));
    }
  } catch { /* ignore storage errors */ }
  return new Set();
}

function loadProjectOrder(): string[] {
  try {
    const raw = localStorage.getItem(PROJECT_ORDER_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch { /* ignore storage errors */ }
  return [];
}

function saveProjectOrder(order: string[]): void {
  try {
    localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch { /* ignore storage errors */ }
}

function formatRelativeUpdate(iso?: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return uiText("ui.ProjectTree.justNow");
  if (mins < 60) return uiText("ui.ProjectTree.minutesAgo", { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return uiText("ui.ProjectTree.hoursAgo", { count: hours });
  const days = Math.floor(hours / 24);
  return uiText("ui.ProjectTree.daysAgo", { count: days });
}

/**
 * Codex / WorkBuddy 风格的项目分类会话树。
 *
 * 所有本地项目直接作为一级可折叠分组陈列在侧边栏，每个项目下方缩进展示其历史会话；
 * 点击任意项目的任意会话即可跨项目无缝直达，无需先弹窗切换项目。
 */
export function ProjectTreePanel({
  activeProjectId,
  activeSessionId,
  suppressSelectionHighlight = false,
  searchQuery,
  refreshKey,
  onSelectProject,
  onSelectSession,
  onNewSessionInProject,
  onShowProjectFiles,
  onOpenProjectSettings,
  onDelegate,
  onNewProject,
  onImportProject,
}: ProjectTreePanelProps): JSX.Element {
  useUiLocale();
  const [projects, setProjects] = useState<ProjectTreeItem[]>([]);
  const [pinnedProjectIds, setPinnedProjectIds] = useState<Set<string>>(() => loadPinnedProjects());
  const [projectOrder, setProjectOrder] = useState<string[]>(() => loadProjectOrder());
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [expandedAllSessions, setExpandedAllSessions] = useState<Set<string>>(() => new Set());
  const [sessionsByProject, setSessionsByProject] = useState<Record<string, SessionEntry[]>>(() => {
    const cached: Record<string, SessionEntry[]> = {};
    for (const [projectId, rows] of sessionListCache) cached[projectId] = rows;
    return cached;
  });
  const runningSessions = useTabStore((state) => state.runningSessions);
  const namingSessions = useNamingSessions();

  // 长按拖动排序状态
  const listRef = useRef<HTMLDivElement>(null);
  const captureRows = useTreeMotion(listRef, searchQuery, projects, sessionsByProject);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ projectId: string; position: "before" | "after" } | null>(null);
  const pressTimerRef = useRef<number | null>(null);
  const pressOriginRef = useRef<{ x: number; y: number; projectId: string } | null>(null);
  const draggingIdRef = useRef<string | null>(null);
  const dropTargetRef = useRef<{ projectId: string; position: "before" | "after" } | null>(null);
  const suppressClickRef = useRef(false);

  // 项目右键 /「...」操作菜单
  const [projectMenu, setProjectMenu] = useState<{ project: ProjectTreeItem; x: number; y: number } | null>(null);
  // 会话右键菜单
  const [sessionMenu, setSessionMenu] = useState<{ project: ProjectTreeItem; session: SessionEntry; x: number; y: number } | null>(null);
  // 行内重命名状态
  const [editingSession, setEditingSession] = useState<{ project: ProjectTreeItem; sessionId: string; title: string } | null>(null);
  const renamingRef = useRef(false);
  // 浮层菜单实测定位（通过 Portal 挂载到 body，避免被侧栏裁剪或压在底层）
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  // 悬停项目信息卡（参考图黑色圆角详情浮层）
  const [hoverCard, setHoverCard] = useState<{ project: ProjectTreeItem; top: number; left: number } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  // A send may race an older sidebar read. Replay only changes made while it was in flight.
  const pendingLists = useRef(new Map<string, { path: string; changes: SessionActivity[] }>());
  useEffect(() => sessionListActions.onActivity(event => {
    pendingLists.current.get(event.projectId)?.changes.push(event);
    captureRows();
    setSessionsByProject(prev => {
      const rows = prev[event.projectId] ?? [];
      const next = applySessionActivity(rows, event);
      return next === rows ? prev : { ...prev, [event.projectId]: next };
    });
  }), [captureRows]);

  useEffect(() => {
    for (const [projectId, rows] of Object.entries(sessionsByProject)) sessionListCache.set(projectId, rows);
  }, [sessionsByProject]);

  const loadProjectSessions = useCallback(async (project: ProjectTreeItem) => {
    if (!project.path || project.exists === false) {
      pendingLists.current.delete(project.id);
      setSessionsByProject((prev) => ({ ...prev, [project.id]: [] }));
      return;
    }
    // 同一项目只保留一个在途请求，避免提前加载与展开后的刷新互相丢弃结果
    if (pendingLists.current.get(project.id)?.path === project.path) return;
    const request = { path: project.path, changes: [] as SessionActivity[] };
    pendingLists.current.set(project.id, request);
    try {
      const list = await window.electronAPI.conv.list(project.path, { includePreview: false });
      if (pendingLists.current.get(project.id) !== request) return;
      const rows = request.changes.reduce<SessionEntry[]>(applySessionActivity, list);
      captureRows();
      setSessionsByProject((prev) => ({ ...prev, [project.id]: rows }));
    } catch {
      if (pendingLists.current.get(project.id) !== request) return;
      setSessionsByProject((prev) => ({ ...prev, [project.id]: prev[project.id] ?? [] }));
    } finally {
      if (pendingLists.current.get(project.id) === request) pendingLists.current.delete(project.id);
    }
  }, [captureRows]);

  const ensureProjectSessions = useCallback((project: ProjectTreeItem) => {
    if (sessionListCache.has(project.id) || pendingLists.current.has(project.id)) return;
    void loadProjectSessions(project);
  }, [loadProjectSessions]);

  const projectRead = useRef(0);
  const loadProjects = useCallback(async () => {
    const read = ++projectRead.current;
    try {
      const list = await window.electronAPI.project.list();
      if (read !== projectRead.current) return;
      captureRows();
      setProjects(list);
      // 仅按本地持久化顺序稳定排列：保留已有项目的手动顺序，新项目追加到末尾，不随打开时间自动重排
      setProjectOrder((prev) => {
        const validIds = new Set(list.map((p) => p.id));
        const kept = prev.filter((id) => validIds.has(id));
        const keptSet = new Set(kept);
        const added = list.map((p) => p.id).filter((id) => !keptSet.has(id));
        const next = [...kept, ...added];
        if (next.length !== prev.length || next.some((id, idx) => id !== prev[idx])) {
          saveProjectOrder(next);
          return next;
        }
        return prev;
      });
      setExpandedIds((prev) => {
        if (prev.size > 0) {
          if (activeProjectId && !prev.has(activeProjectId)) {
            const next = new Set(prev);
            next.add(activeProjectId);
            return next;
          }
          return prev;
        }
        // 首次加载：展开当前活跃项目 + 最近打开的前 3 个项目
        const initial = new Set<string>();
        if (activeProjectId) initial.add(activeProjectId);
        list.slice(0, 3).forEach((p) => initial.add(p.id));
        return initial;
      });
    } catch (error) {
      if (read === projectRead.current) console.warn("[sidebar] 刷新项目列表失败，保留现有列表", error);
    } finally {
      if (read === projectRead.current) setLoadingProjects(false);
    }
  }, [activeProjectId, captureRows]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects, refreshKey]);

  // 当前活跃项目切换时，确保其自动展开
  useEffect(() => {
    if (!activeProjectId) return;
    setExpandedIds((prev) => {
      if (prev.has(activeProjectId)) return prev;
      const next = new Set(prev);
      next.add(activeProjectId);
      return next;
    });
  }, [activeProjectId]);

  // 项目列表刷新时重查当前目标；展开和搜索只增加新出现的目标。
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const previousTargets = useRef<{ projects: ProjectTreeItem[]; ids: Set<string> } | undefined>(undefined);
  useEffect(() => {
    const targets = normalizedQuery
      ? projects
      : projects.filter((p) => expandedIds.has(p.id));
    const previous = previousTargets.current;
    previousTargets.current = { projects, ids: new Set(targets.map(project => project.id)) };
    for (const project of targets) {
      if (previous?.projects !== projects || !previous.ids.has(project.id)) {
        void loadProjectSessions(project);
      }
    }
  }, [projects, expandedIds, normalizedQuery, loadProjectSessions]);

  // 接入全局会话列表刷新与标题就地更新广播
  useEffect(() => {
    const reloadActive = () => {
      const targets = projects.filter((p) => p.id === activeProjectId || expandedIds.has(p.id));
      targets.forEach((project) => { void loadProjectSessions(project); });
    };
    sessionListActions.register(reloadActive);
    sessionListActions.registerTitle((sessionId, title) => {
      setSessionsByProject((prev) => {
        let changed = false;
        const next: Record<string, SessionEntry[]> = {};
        for (const [pid, items] of Object.entries(prev)) {
          const updated = items.map((item) => {
            if (item.sessionId !== sessionId) return item;
            changed = true;
            return { ...item, title };
          });
          next[pid] = updated;
        }
        return changed ? next : prev;
      });
    });
    return () => {
      sessionListActions.unregister();
      sessionListActions.unregisterTitle();
    };
  }, [projects, activeProjectId, expandedIds, loadProjectSessions]);

  // 窗口重获焦点时静默刷新项目与展开会话
  useEffect(() => {
    const onFocus = () => { void loadProjects(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [loadProjects]);

  const activeMenuAnchor = projectMenu ?? sessionMenu;
  // 按真实菜单宽高贴合视口边界，防止溢出右侧/底部或遮挡
  useLayoutEffect(() => {
    if (!activeMenuAnchor) return;
    const place = () => {
      const rect = menuRef.current;
      if (rect) {
        setMenuPos(contextMenuPosition(activeMenuAnchor.x, activeMenuAnchor.y, rect.offsetWidth, rect.offsetHeight, window.innerWidth, window.innerHeight));
      } else {
        setMenuPos({ left: activeMenuAnchor.x, top: activeMenuAnchor.y });
      }
    };
    place();
    const previous = document.activeElement;
    menuRef.current?.querySelector("button")?.focus({ preventScroll: true });
    const restoreFocus = (event: KeyboardEvent) => {
      if (event.key === "Escape" && previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", restoreFocus);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("keydown", restoreFocus);
    };
  }, [activeMenuAnchor]);

  // 外部按下、按 Esc、窗口失焦或滚动列表时关闭浮层菜单
  useEffect(() => {
    if (!activeMenuAnchor) return;
    const close = () => {
      setProjectMenu(null);
      setSessionMenu(null);
    };
    const onMouseDown = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.closest("[data-pt-menu]")) return;
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", close);
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node && menuRef.current?.contains(event.target))) close();
    };
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [activeMenuAnchor]);

  useEffect(() => () => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
  }, []);

  const toggleExpand = useCallback((projectId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  }, []);

  const handleToggleProject = useCallback((project: ProjectTreeItem) => {
    if (suppressClickRef.current) return;
    toggleExpand(project.id);
  }, [toggleExpand]);

  const handleProjectHoverStart = useCallback((project: ProjectTreeItem, el: HTMLElement) => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    const rect = el.getBoundingClientRect();
    hoverTimerRef.current = window.setTimeout(() => {
      ensureProjectSessions(project);
      setHoverCard({
        project,
        top: Math.min(rect.top, window.innerHeight - 130),
        left: rect.right + 8,
      });
    }, 320);
  }, [ensureProjectSessions]);

  const handleProjectHoverEnd = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverCard(null);
  }, []);

  const handleTogglePinSession = useCallback(async (project: ProjectTreeItem, session: SessionEntry) => {
    setSessionMenu(null);
    try {
      await window.electronAPI.conv.togglePin(session.sessionId);
      await loadProjectSessions(project);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error ?? ""));
    }
  }, [loadProjectSessions]);

  const handleStartRenameSession = useCallback((project: ProjectTreeItem, session: SessionEntry) => {
    setSessionMenu(null);
    setEditingSession({ project, sessionId: session.sessionId, title: session.title || "" });
  }, []);

  const commitRenameSession = useCallback(async () => {
    if (!editingSession || renamingRef.current) return;
    renamingRef.current = true;
    const { project, sessionId, title } = editingSession;
    const trimmed = title.trim();
    try {
      if (trimmed) {
        await window.electronAPI.conv.rename(sessionId, trimmed, project.path);
        setSessionsByProject((prev) => ({
          ...prev,
          [project.id]: (prev[project.id] ?? []).map((item) => (
            item.sessionId === sessionId ? { ...item, title: trimmed } : item
          )),
        }));
        const ts = useTabStore.getState();
        const tab = ts.tabs.find((item) => item.sessionId === sessionId);
        if (tab) ts.updateTab(tab.id, { title: trimmed });
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error ?? ""));
    } finally {
      renamingRef.current = false;
      setEditingSession(null);
    }
  }, [editingSession]);

  const handleArchiveSession = useCallback(async (project: ProjectTreeItem, session: SessionEntry) => {
    setSessionMenu(null);
    try {
      await window.electronAPI.conv.archiveSession(session.sessionId);
      const ts = useTabStore.getState();
      const tab = ts.tabs.find((item) => item.sessionId === session.sessionId);
      if (tab) ts.closeTab(tab.id);
      await loadProjectSessions(project);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error ?? ""));
    }
  }, [loadProjectSessions]);

  const handleTogglePinProject = useCallback((projectId: string) => {
    setProjectMenu(null);
    setPinnedProjectIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      try {
        localStorage.setItem(PINNED_PROJECTS_STORAGE_KEY, JSON.stringify(Array.from(next)));
      } catch { /* ignore storage errors */ }
      return next;
    });
  }, []);

  const handleCopyProjectName = useCallback(async (project: ProjectTreeItem) => {
    setProjectMenu(null);
    try {
      await navigator.clipboard.writeText(project.name);
      toast(uiText("ui.ProjectTree.copiedProjectName"));
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error ?? ""));
    }
  }, []);

  const handleRevealProjectInExplorer = useCallback(async (project: ProjectTreeItem) => {
    setProjectMenu(null);
    if (project.exists === false) {
      toast(uiText("ui.ProjectPage.directoryDeleted"));
      return;
    }
    try {
      await window.electronAPI.shell.revealInFolder(project.path);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error ?? ""));
    }
  }, []);

  const handleDeleteProject = useCallback(async (project: ProjectTreeItem) => {
    setProjectMenu(null);
    const ok = await confirmDialog({
      title: uiText("ui.ProjectTree.deleteProject"),
      message: uiText("ui.ProjectTree.confirmDeleteProject", { name: project.name }) + await squadDeletionNotice(project.id),
      confirmText: uiText("common.remove"),
      danger: true,
    });
    if (!ok) return;
    try {
      await window.electronAPI.project.delete(project.id);
      sessionListCache.delete(project.id);
      setPinnedProjectIds((prev) => {
        if (!prev.has(project.id)) return prev;
        const next = new Set(prev);
        next.delete(project.id);
        try {
          localStorage.setItem(PINNED_PROJECTS_STORAGE_KEY, JSON.stringify(Array.from(next)));
        } catch { /* ignore */ }
        return next;
      });
      const remaining = projects.filter((item) => item.id !== project.id);
      await loadProjects();
      if (project.id === activeProjectId && remaining[0]) {
        onSelectProject(remaining[0].id);
      }
    } catch (error) {
      toast(appText(error instanceof Error ? error.message : String(error ?? "")));
    }
  }, [projects, activeProjectId, loadProjects, onSelectProject]);

  // 清理长按计时器与拖动状态
  const clearPressTimer = useCallback(() => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  }, []);

  const commitProjectReorder = useCallback((dragId: string, targetId: string, position: "before" | "after") => {
    if (dragId === targetId) return;
    // 跨置顶分组拖动时，同步置顶态以保证项目落到落点指示线所在位置
    setPinnedProjectIds((prevPinned) => {
      const targetPinned = prevPinned.has(targetId);
      const dragPinned = prevPinned.has(dragId);
      if (targetPinned === dragPinned) return prevPinned;
      const next = new Set(prevPinned);
      if (targetPinned) next.add(dragId);
      else next.delete(dragId);
      try {
        localStorage.setItem(PINNED_PROJECTS_STORAGE_KEY, JSON.stringify(Array.from(next)));
      } catch { /* ignore */ }
      return next;
    });
    setProjectOrder((prev) => {
      const base = prev.length > 0 ? [...prev] : projects.map((p) => p.id);
      const allIds = Array.from(new Set([...base, ...projects.map((p) => p.id)]));
      const without = allIds.filter((id) => id !== dragId);
      const targetIdx = without.indexOf(targetId);
      if (targetIdx < 0) return prev;
      const insertAt = position === "before" ? targetIdx : targetIdx + 1;
      without.splice(insertAt, 0, dragId);
      saveProjectOrder(without);
      return without;
    });
  }, [projects]);

  useEffect(() => {
    const cancelDrag = () => {
      clearPressTimer();
      pressOriginRef.current = null;
      if (draggingIdRef.current) {
        draggingIdRef.current = null;
        dropTargetRef.current = null;
        setDraggingId(null);
        setDropTarget(null);
        requestAnimationFrame(() => { suppressClickRef.current = false; });
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!draggingIdRef.current) {
        const origin = pressOriginRef.current;
        if (!origin) return;
        if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > LONG_PRESS_MOVE_CANCEL_PX) {
          clearPressTimer();
          pressOriginRef.current = null;
        }
        return;
      }
      const listEl = listRef.current;
      if (!listEl) return;
      const groups = Array.from(listEl.querySelectorAll<HTMLElement>("[data-project-id]"));
      let nextTarget: { projectId: string; position: "before" | "after" } | null = null;
      for (const group of groups) {
        const pid = group.dataset.projectId;
        if (!pid) continue;
        const row = group.querySelector<HTMLElement>(".pt-project-row") ?? group;
        const rect = row.getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) {
          nextTarget = { projectId: pid, position: "before" };
          break;
        }
        nextTarget = { projectId: pid, position: "after" };
      }
      if (nextTarget && nextTarget.projectId === draggingIdRef.current) {
        nextTarget = null;
      }
      dropTargetRef.current = nextTarget;
      setDropTarget(nextTarget);
    };
    const onPointerUp = () => {
      const dragId = draggingIdRef.current;
      const target = dropTargetRef.current;
      if (dragId && target) {
        commitProjectReorder(dragId, target.projectId, target.position);
      }
      cancelDrag();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && draggingIdRef.current) cancelDrag();
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", cancelDrag);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearPressTimer();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", cancelDrag);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [clearPressTimer, commitProjectReorder]);

  const handleProjectPointerDown = useCallback((e: React.PointerEvent, projectId: string) => {
    if (e.button !== 0 || normalizedQuery) return;
    if ((e.target as HTMLElement | null)?.closest(".pt-project-actions")) return;
    clearPressTimer();
    pressOriginRef.current = { x: e.clientX, y: e.clientY, projectId };
    pressTimerRef.current = window.setTimeout(() => {
      pressTimerRef.current = null;
      handleProjectHoverEnd();
      setProjectMenu(null);
      setSessionMenu(null);
      suppressClickRef.current = true;
      draggingIdRef.current = projectId;
      setDraggingId(projectId);
    }, LONG_PRESS_DRAG_MS);
  }, [normalizedQuery, clearPressTimer, handleProjectHoverEnd]);

  // 过滤后展示的项目与会话（置顶项目排在前面，同组内严格保持用户手动顺序）
  const filteredRows = useMemo(() => {
    const orderIndex = new Map<string, number>();
    projectOrder.forEach((id, idx) => orderIndex.set(id, idx));
    const ordered = [...projects].sort((a, b) => {
      const pa = pinnedProjectIds.has(a.id) ? 1 : 0;
      const pb = pinnedProjectIds.has(b.id) ? 1 : 0;
      if (pa !== pb) return pb - pa;
      const ia = orderIndex.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const ib = orderIndex.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return ia - ib;
    });
    return ordered
      .map((project) => {
        const allSessions = (sessionsByProject[project.id] ?? []).filter((s) => !s.archivedAt);
        if (!normalizedQuery) return { project, sessions: allSessions };
        const projectMatched = project.name.toLowerCase().includes(normalizedQuery);
        const matchedSessions = allSessions.filter((s) =>
          (s.title || "").toLowerCase().includes(normalizedQuery),
        );
        if (!projectMatched && matchedSessions.length === 0) return null;
        return { project, sessions: projectMatched ? allSessions : matchedSessions };
      })
      .filter((row): row is { project: ProjectTreeItem; sessions: SessionEntry[] } => row !== null);
  }, [projects, projectOrder, pinnedProjectIds, sessionsByProject, normalizedQuery]);

  return (
    <div className="pt-root">
      <div className="pt-section-header">
        <span className="pt-section-title">{uiText("ui.ProjectTree.sectionTitle")}</span>
        <div className="pt-section-actions">
          <button
            type="button"
            className="pt-icon-btn"
            title={uiText("ui.ProjectTree.importFolder")}
            aria-label={uiText("ui.ProjectTree.importFolder")}
            onClick={onImportProject}
          >
            <RoundedIcon name="folderImport" size={15} />
          </button>
          <button
            type="button"
            className="pt-icon-btn"
            title={uiText("nav.newProject")}
            aria-label={uiText("nav.newProject")}
            onClick={onNewProject}
          >
            <RoundedIcon name="add" />
          </button>
        </div>
      </div>

      {loadingProjects ? (
        <div className="pt-empty">{uiText("ui.MobileWebTab.loading")}</div>
      ) : filteredRows.length === 0 ? (
        <div className="pt-empty">
          {normalizedQuery ? uiText("ui.ProjectTree.noSearchMatch") : uiText("ui.ProjectTree.noProjects")}
        </div>
      ) : (
        <div ref={listRef} className={`pt-list${draggingId ? " is-dragging" : ""}`}>
          {filteredRows.map(({ project, sessions }) => {
            const isExpanded = Boolean(normalizedQuery) || expandedIds.has(project.id);
            const isCurrentProject = !suppressSelectionHighlight && project.id === activeProjectId;
            const showAll = expandedAllSessions.has(project.id) || Boolean(normalizedQuery);
            const visibleSessions = showAll ? sessions : sessions.slice(0, DEFAULT_VISIBLE_SESSIONS);
            const hasMore = !showAll && sessions.length > DEFAULT_VISIBLE_SESSIONS;
            const isDragging = draggingId === project.id;
            const dropPos = dropTarget?.projectId === project.id ? dropTarget.position : null;

            return (
              <div
                key={project.id}
                data-project-id={project.id}
                className={`pt-group${isDragging ? " is-dragging" : ""}${dropPos === "before" ? " is-drop-before" : ""}${dropPos === "after" ? " is-drop-after" : ""}`}
              >
                <div
                  className={`pt-project-row ${isCurrentProject ? "is-current" : ""} ${project.exists === false ? "is-missing" : ""}`}
                  onPointerDown={(e) => handleProjectPointerDown(e, project.id)}
                  onMouseEnter={(e) => {
                    if (!draggingIdRef.current) handleProjectHoverStart(project, e.currentTarget);
                  }}
                  onMouseLeave={handleProjectHoverEnd}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleProjectHoverEnd();
                    setSessionMenu(null);
                    setProjectMenu({ project, x: e.clientX, y: e.clientY });
                  }}
                >
                  <button
                    type="button"
                    className="pt-project-main"
                    aria-expanded={isExpanded}
                    onClick={() => handleToggleProject(project)}
                  >
                    <RoundedIcon name={isExpanded ? "folderOpen" : "folder"} className="pt-folder-icon" />
                    <span className="pt-project-name">{project.name}</span>
                    {pinnedProjectIds.has(project.id) && (
                      <span className="pt-pin-dot" aria-hidden="true" />
                    )}
                  </button>

                  <div className="pt-project-actions">
                    <button
                      type="button"
                      className="pt-row-btn"
                      title={uiText("ui.ProjectTree.projectActions")}
                      aria-label={uiText("ui.ProjectTree.projectActions")}
                      aria-haspopup="menu"
                      aria-expanded={projectMenu?.project.id === project.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleProjectHoverEnd();
                        const rect = e.currentTarget.getBoundingClientRect();
                        setSessionMenu(null);
                        setProjectMenu({ project, x: rect.left, y: rect.bottom + 4 });
                      }}
                    >
                      <RoundedIcon name="more" size={15} />
                    </button>
                    {project.exists !== false && (
                      <button
                        type="button"
                        className="pt-row-btn"
                        title={uiText("ui.ProjectTree.newSessionHere")}
                        aria-label={uiText("ui.ProjectTree.newSessionHere")}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleProjectHoverEnd();
                          onNewSessionInProject(project.id);
                        }}
                      >
                        <RoundedIcon name="compose" size={15} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="md-fold pt-sessions-fold" inert={!isExpanded} aria-hidden={!isExpanded}>
                  <div className="pt-sessions-fold-inner">
                    <div className="pt-sessions">
                      {sessionsByProject[project.id] === undefined ? null : visibleSessions.length === 0 ? (
                        <div className="pt-session-empty">{uiText("ui.ProjectTree.noSessions")}</div>
                      ) : (
                        visibleSessions.map((session) => {
                          const isActiveSession = !suppressSelectionHighlight && isCurrentProject && session.sessionId === activeSessionId;
                          const isEditing = editingSession?.sessionId === session.sessionId;
                          const isRunning = isExpanded && runningSessions.has(session.sessionId);
                          const isNaming = isExpanded && namingSessions.has(session.sessionId);
                          const title = appText(session.title || uiText("ui.App.newSession"));
                          if (isEditing) {
                            return (
                              <div key={session.sessionId} className={`pt-session-item ${isActiveSession ? "active" : ""}`}>
                                <input
                                  autoFocus
                                  className="w-full min-w-0 bg-surface-alt border border-border rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-text-primary outline-none"
                                  value={editingSession.title}
                                  onChange={(e) => setEditingSession((prev) => (prev ? { ...prev, title: e.target.value } : prev))}
                                  onBlur={() => void commitRenameSession()}
                                  onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                    if (e.key === "Enter") void commitRenameSession();
                                    if (e.key === "Escape") setEditingSession(null);
                                  }}
                                  onClick={(e) => e.stopPropagation()}
                                />
                              </div>
                            );
                          }
                          return (
                            <button
                              key={session.sessionId}
                              type="button"
                              className={`pt-session-item ${isActiveSession ? "active" : ""}`}
                              aria-current={isActiveSession ? "page" : undefined}
                              aria-label={isNaming ? title + " · " + uiText("ui.SessionHistory.naming")
                                : isRunning ? uiText("ui.ProjectTree.runningSession", { title }) : undefined}
                              onClick={() => onSelectSession(project.id, project.path, session.sessionId)}
                              onPointerEnter={() => prefetchSessionHistory(session.sessionId, project.path)}
                              onFocus={() => prefetchSessionHistory(session.sessionId, project.path)}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleProjectHoverEnd();
                                setProjectMenu(null);
                                setSessionMenu({ project, session, x: e.clientX, y: e.clientY });
                              }}
                            >
                              <SidebarSessionLoadingDots running={isRunning} naming={isNaming} />
                              {session.pinnedAt && (
                                <span className="pt-pin-dot" aria-hidden="true" />
                              )}
                              <span className="pt-session-title">{title}</span>
                            </button>
                          );
                        })
                      )}
                      {hasMore && (
                        <button
                          type="button"
                          className="pt-show-more"
                          onClick={() => setExpandedAllSessions((prev) => new Set(prev).add(project.id))}
                        >
                          {uiText("ui.ProjectTree.showMore", { count: sessions.length - DEFAULT_VISIBLE_SESSIONS })}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 项目悬停详情浮层（通过 Portal 挂载到 body，避免被侧栏滚动容器裁剪或遮挡） */}
      {hoverCard && !projectMenu && !sessionMenu && createPortal(
        <div
          className="pt-hover-card"
          style={{ top: hoverCard.top, left: hoverCard.left }}
          role="tooltip"
        >
          <div className="pt-hover-title">{hoverCard.project.name}</div>
          <div className="pt-hover-meta">
            <RoundedIcon name="desktop" size={13} />
            <span>{uiText("ui.ProjectTree.localProject")}</span>
          </div>
          {hoverCard.project.path && (
            <div className="pt-hover-meta">
              <RoundedIcon name="folder" size={13} />
              <span className="truncate">{hoverCard.project.path}</span>
            </div>
          )}
          {hoverCard.project.lastOpenedAt && (
            <div className="pt-hover-meta">
              <RoundedIcon name="clock" size={13} />
              <span>{uiText("ui.ProjectTree.updatedAt", { time: formatRelativeUpdate(hoverCard.project.lastOpenedAt) })}</span>
            </div>
          )}
        </div>,
        document.body,
      )}

      {/* 项目右键 / 下拉菜单（Portal 到 body + 实测边界定位 + no-drag） */}
      {projectMenu && createPortal(
        <div
          ref={menuRef}
          data-pt-menu=""
          className="md-menu pt-context-menu no-drag"
          role="menu"
          onKeyDown={navigateMenu}
          style={menuPos}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            className="md-menu-item pt-menu-item"
            onClick={() => {
              const id = projectMenu.project.id;
              setProjectMenu(null);
              onShowProjectFiles(id);
            }}
          >
            <RoundedIcon name="folderOpen" size={15} className="shrink-0" />
            {uiText("ui.ProjectTree.viewFiles")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="md-menu-item pt-menu-item"
            onClick={() => handleTogglePinProject(projectMenu.project.id)}
          >
            <RoundedIcon name="pin" size={15} className="shrink-0" />
            {pinnedProjectIds.has(projectMenu.project.id)
              ? uiText("ui.ProjectTree.unpinProject")
              : uiText("ui.ProjectTree.pinProject")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="md-menu-item pt-menu-item"
            onClick={() => void handleCopyProjectName(projectMenu.project)}
          >
            <RoundedIcon name="copy" size={15} className="shrink-0" />
            {uiText("ui.ProjectTree.copyProjectName")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="md-menu-item pt-menu-item"
            onClick={() => {
              const id = projectMenu.project.id;
              setProjectMenu(null);
              onOpenProjectSettings?.(id);
            }}
          >
            <RoundedIcon name="settings" size={15} className="shrink-0" />
            {uiText("ui.ProjectTree.projectSettings")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="md-menu-item pt-menu-item"
            onClick={() => void handleRevealProjectInExplorer(projectMenu.project)}
          >
            <RoundedIcon name="external" size={15} className="shrink-0" />
            {window.electronAPI?.platform === "darwin"
              ? uiText("ui.ProjectTree.showInFinder")
              : uiText("ui.ProjectTree.showInExplorer")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="md-menu-item pt-menu-item is-danger"
            onClick={() => void handleDeleteProject(projectMenu.project)}
          >
            <RoundedIcon name="trash" size={15} className="shrink-0" />
            {uiText("ui.ProjectTree.deleteProject")}
          </button>
        </div>,
        document.body,
      )}

      {/* 会话右键菜单（Portal 到 body + 实测边界定位 + no-drag） */}
      {sessionMenu && createPortal(
        <div
          ref={menuRef}
          data-pt-menu=""
          className="md-menu pt-context-menu no-drag"
          role="menu"
          onKeyDown={navigateMenu}
          style={menuPos}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            className="md-menu-item pt-menu-item"
            onClick={() => void handleTogglePinSession(sessionMenu.project, sessionMenu.session)}
          >
            <RoundedIcon name="pin" size={14} className="shrink-0" />
            {sessionMenu.session.pinnedAt ? uiText("ui.SessionHistory.unpin") : uiText("ui.SessionHistory.pinned")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="md-menu-item pt-menu-item"
            onClick={() => handleStartRenameSession(sessionMenu.project, sessionMenu.session)}
          >
            <RoundedIcon name="edit" size={14} className="shrink-0" />
            {uiText("ui.SessionHistory.rename")}
          </button>
          <SessionAutoNameItem className="md-menu-item pt-menu-item"
            sessionId={sessionMenu.session.sessionId}
            projectPath={sessionMenu.project.exists === false ? "" : sessionMenu.project.path}
            close={() => setSessionMenu(null)} />
          {SQUAD_TASKS_ENABLED && <button type="button" role="menuitem" className="md-menu-item pt-menu-item"
            disabled={sessionMenu.project.exists === false || !sessionMenu.session.sessionId}
            onClick={() => {
              const { project, session } = sessionMenu;
              setSessionMenu(null);
              onDelegate?.();
              delegateToSquad({ kind: "project", target: { projectId: project.id, sessionId: session.sessionId },
                title: project.name + " / " + (session.title || uiText("ui.App.newSession")) });
            }}>
            <RoundedIcon name="squad" size={15} className="shrink-0" />
            {uiText("squad.delegate")}
          </button>}
          <button
            type="button"
            role="menuitem"
            className="md-menu-item pt-menu-item"
            onClick={() => void handleArchiveSession(sessionMenu.project, sessionMenu.session)}
          >
            <RoundedIcon name="archive" size={14} className="shrink-0" />
            {uiText("ui.SessionHistory.archive")}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
