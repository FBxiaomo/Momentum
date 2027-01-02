import { subscribeChatStream } from "../lib/chat-stream";
import { useUiPatchBlocker } from "../lib/ui-patch-state";
import type { RestoredWorkspace } from "../lib/ui-patch";
import { MlinApprovalNotice } from "../components/mlin/MlinLocalActivity";
import { ProjectDock, type ProjectDockHandle } from "../components/ProjectDock";
import { ActivityCenter } from "../components/ActivityCenter";
import { ProjectFileContext, ProjectHtmlContext, openStandaloneFile } from "../components/project-file-context";
import { DialogCloseButton } from "../components/ui/DialogCloseButton";
import { RoundedIcon } from "../components/ui/RoundedIcon";
import { appText,uiText, useUiLocale } from "../lib/i18n";
import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { Sidebar } from "../components/Sidebar";
import { TabBar } from "../components/TabBar";
import { WorkspaceChatPanel } from "../components/ChatPanel";
import { openSquad, useSquad } from "../components/squad/state";
import { DelegateDialog } from "../components/squad/DelegateDialog";
import { SquadNotice } from "../components/squad/SquadNotice";
import { shouldRememberProject } from "@shared/project-window";
import type { SettingsTab } from "../components/SettingsDialog";
import type { WorkspaceManagementRequest } from "../components/settings/git-workspaces-events";
import type { MlinStatus } from "@shared/mlin";
import { isImagePath } from "@shared/image-files";
import { confirmDialog } from "../components/ui/ConfirmDialog";
import { Modal } from "../components/ui/Modal";
import { toast } from "../components/ui/Toast";
import { useMountedEditors } from "../lib/use-mounted-editors";
import { useTabStore } from "../stores/tab-store";
import { sessionListActions } from "../stores/session-list-actions";
import { setSessionNaming } from "../components/SessionAutoNameItem";
import { useViewerStore, baseName } from "../stores/viewer-store";
import { getWorkspaceDir } from "../lib/getWorkspaceDir";
import { extractDroppedDirectory, hasDraggedFiles, mightContainDirectory } from "../lib/drop-directory";
import { animateSharedAxis } from "../lib/material-motion";

/**
 * 编辑器按需加载：EditorPanel 静态依赖 monaco 内核（4.4MB chunk）。以前它挂在 ProjectPage
 * 的静态图上，入口 chunk 因此 modulepreload 整个 monaco——用户即使从不打开文件编辑，
 * 首屏也要先解析这 4.4MB。改成 React.lazy 后该 chunk 只在首次打开文件 tab 时加载。
 */
const EditorPanel = React.lazy(() =>
  import("../components/EditorPanel").then((mod) => ({ default: mod.EditorPanel })),
);
const SquadPage = React.lazy(() => import("../components/squad/SquadPage"));
const SettingsDialog = React.lazy(() =>
  import("../components/SettingsDialog").then((mod) => ({ default: mod.SettingsDialog })),
);
const NewProjectDialog = React.lazy(() =>
  import("../components/NewProjectDialog").then((mod) => ({ default: mod.NewProjectDialog })),
);
const MlinSettingsModal = React.lazy(() =>
  import("../components/mlin/MlinSettingsModal").then((mod) => ({ default: mod.MlinSettingsModal })),
);
const ImageViewer = React.lazy(() =>
  import("../components/ImageViewer").then((mod) => ({ default: mod.ImageViewer })),
);

export function ProjectPage({ restoredWorkspace }: { restoredWorkspace?: RestoredWorkspace } = {}): JSX.Element {
  const locale = useUiLocale();
  // 重命名弹窗遮罩完整点击:仅 mousedown 也在遮罩上才关闭(拖选输入文字移出遮罩松开不误关)
  const renameOverlayDownRef = useRef(false);
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const restoredRoute = useRef(restoredWorkspace ? location : null);
  const [mlinSettingsOpen, setMlinSettingsOpen] = useState(false);
  const [mlinStatus, setMlinStatus] = useState<MlinStatus | null>(null);
  const [mlinApiUnavailable, setMlinApiUnavailable] = useState(false);
  const [showSettings, setShowSettings] = useState(restoredWorkspace?.about === true);
  const [environmentTarget, setEnvironmentTarget] = useState<string>();
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(restoredWorkspace?.about ? "about" : undefined);
  const [workspaceManagementSeed,setWorkspaceManagementSeed]=useState<WorkspaceManagementRequest>();
  const openWorkspaceManagement = useCallback((request:WorkspaceManagementRequest)=>{
    if(!projectId||request.projectId!==projectId||showSettings)return false;
    setWorkspaceManagementSeed(request);
    setEnvironmentTarget(undefined);setSettingsTab("gitWorkspaces");setShowSettings(true);
    return true;
  },[projectId,showSettings]);
  const [showNewProject, setShowNewProject] = useState(false);
  const [projectPath, setProjectPath] = useState("");
  const [loadedProject, setLoadedProject] = useState<string>();
  const [dockOpen, setDockOpen] = useState(false);
  const dock = useRef<ProjectDockHandle>(null);
  const pendingFiles = useRef<string | undefined>(undefined);
  const [deferSandboxPrewarm, setDeferSandboxPrewarm] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [showOpenProject, setShowOpenProject] = useState(false);
  /** 正被任何窗口打开的项目 id（这些项目隐藏删除按钮——删除进行中的项目会造成不可预期的状态） */
  const [openedInWindows, setOpenedInWindows] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!showOpenProject) return;
    window.electronAPI.project.openedInWindows()
      .then((ids) => setOpenedInWindows(new Set(ids)))
      .catch(() => setOpenedInWindows(new Set()));
  }, [showOpenProject]);
  const [openProjectList, setOpenProjectList] = useState<Array<{ id: string; name: string; path: string; exists?: boolean }>>([]);
  const relocatingRef = useRef(false);
  const [relocatingId, setRelocatingId] = useState<string | null>(null);
  const [projectReload, reloadProject] = useState(0);
  const [windowChoiceTarget, setWindowChoiceTarget] = useState<{ id: string; sid?: string | null; init?: boolean } | null>(null);
  const [projectExists, setProjectExists] = useState(true);
  const [showRenameDialog, setShowRenameDialog] = useState(false);
  const [renameNewName, setRenameNewName] = useState("");
  const [renamePhase, setRenamePhase] = useState<"input" | "copying" | "finalizing">("input");
  const [showFolderDropOverlay, setShowFolderDropOverlay] = useState(false);
  const dragDepthRef = useRef(0);

  // 兜底：窗口失焦或拖拽取消时确保提示浮层立刻收起
  useEffect(() => {
    const clearOverlay = () => {
      dragDepthRef.current = 0;
      setShowFolderDropOverlay(false);
    };
    window.addEventListener("blur", clearOverlay);
    window.addEventListener("dragend", clearOverlay);
    return () => {
      window.removeEventListener("blur", clearOverlay);
      window.removeEventListener("dragend", clearOverlay);
    };
  }, []);

  // 监听重命名进度
  useEffect(() => {
    return window.electronAPI.agent.onRenameProgress(({ phase }) => {
      setRenamePhase(phase as "copying" | "finalizing");
    });
  }, []);

  // 会话改名（自动命名 / 右键改名 / 手机端改名）→ 列表项 + 已打开 tab 标题统一在此更新，
  // 改名入口不再各自手写同步（落点见 sessionListActions.applyTitle）
  useEffect(() => {
    const offNaming = window.electronAPI.agent.onSessionNaming(setSessionNaming);
    const offRenamed = window.electronAPI.agent.onSessionRenamed(({ sessionId, title }) => {
      sessionListActions.applyTitle(sessionId, title);
    });
    // SDK setSessionName 在回合内 emit 的改名回执（event-bridge → agent:stream）。
    // 空闲态改名没有这条（订阅随回合拆除），靠上面的改名广播覆盖
    const offStream = subscribeChatStream((event: StreamEvent) => {
      if (event.type === "session_info_changed" && event.sessionId) {
        sessionListActions.applyTitle(event.sessionId, event.title ?? "");
      }
      // 后台已卸载会话（如手动关 tab 后仍在执行）完成回合时同步清掉运行态标记
      if (event.type === "turn_end" && event.sessionId && event.source !== "worker") {
        const ts = useTabStore.getState();
        if (!ts.tabs.some((t) => t.type === "chat" && t.sessionId === event.sessionId)) {
          ts.setSessionRunning(event.sessionId, false);
        }
      }
      // Mlin 未读：主会话新增了助手消息、而用户当前没看 Mlin 标签页
      if (event.type === "entry_appended" && event.entryRole === "assistant"
        && event.sessionId && event.sessionId === mlinPrimaryRef.current && !mlinActiveRef.current) {
        setMlinUnread((value) => value + 1);
      }
    });
    return () => { offNaming(); offRenamed(); offStream(); };
  }, []);

  // 会话归属校验基准路径：真 useRef + 同步 effect。订阅 effect deps=[] 只在挂载跑一次，
  // 直接读 state 的闭包值会陈旧成初始 ""（曾用普通对象 {current: projectPath} 冒充 ref，
  // 同样只捕获首帧值——校验实际从未生效）；ref 随 projectPath 变化同步，事件回调总是读到当前窗口路径
  const projectPathRef = useRef("");
  useEffect(() => {
    projectPathRef.current = projectPath;
  }, [projectPath]);

  // 监听新会话的 sessionId → 更新 Tab，使历史列表点击能复用而非重复打开
  useEffect(() => {
    return window.electronAPI.agent.onChatSession(({ sessionId, tabId, projectPath: eventPath, source }) => {
      // Mobile sends can update an existing chat, but never claim a desktop draft tab.
      if (source === "mobile") return;
      const ts = useTabStore.getState();
      // 无 tabId 的会话创建（旁路 workspace 翻译/推荐等）不能 fallback 绑到本项目的空 tab：
      // 仅事件归属本项目才允许——归属未知（eventPath 缺失）或本项目路径未就绪（空）时保守不绑
      if (!tabId) {
        const own = projectPathRef.current;
        if (!own || !eventPath || eventPath !== own) return;
      }
      // 精确锚定发送时所在的 tab；发送中用户已关掉该 tab → 丢弃(会话无处显示,不复活旧 tab)
      const tab = tabId
        ? ts.tabs.find((t) => t.id === tabId && t.type === "chat" && !t.sessionId)
        : ts.tabs.find((t) => t.type === "chat" && !t.sessionId);
      if (tab) {
        ts.updateTab(tab.id, {
          sessionId,
          ...(eventPath && !tab.projectPath ? { projectPath: eventPath } : {}),
        });
      }
    });
  }, []);

  const tabs = useTabStore((s) => s.tabs);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const mountedEditors = useMountedEditors(tabs.filter(tab => tab.type === "file"), activeTabId);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const activeChatProjectId = activeTab?.type === "chat" && !activeTab.isMlin
    ? activeTab.projectId ?? projectId ?? null
    : null;
  useLayoutEffect(() => {
    // Keep the route fallback until the new workspace has selected its initial tab.
    if (projectId && loadedProject !== projectId) return;
    window.electronAPI.project.reportActiveChat(projectId, activeChatProjectId);
  }, [projectId, loadedProject, activeChatProjectId]);
  /** 当前前台标签页是否就是 Mlin（侧栏高亮 + 未读清零共用） */
  const mlinTabActive = tabs.some((tab) => tab.id === activeTabId && tab.isMlin);
  const squadActive = tabs.some(tab => tab.id === activeTabId && tab.type === "squad");
  const missingProject = !!projectId && !projectExists && !squadActive && !mlinTabActive;
  const selection = useRef(0);
  const delegation = useSquad(state => state.dialog);
  const tabViewport = useRef<HTMLDivElement>(null);
  // Tab identity stays stable when the first message receives its session ID.
  useLayoutEffect(() => { setDockOpen(false); }, [activeTabId, projectId]);
  const previousTab = useRef({ id: activeTabId, index: -1 });
  const endAxis = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => endAxis.current?.(), []);
  const activeTabIndex = tabs.findIndex(tab => tab.id === activeTabId);
  useLayoutEffect(() => {
    const previous = previousTab.current;
    previousTab.current = { id: activeTabId, index: activeTabIndex };
    const viewport = tabViewport.current;
    if (!viewport || !previous.id || previous.id === activeTabId) return;
    const panes = Array.from(viewport.querySelectorAll<HTMLElement>(":scope > [data-workspace-tab]"));
    const incoming = panes.find(pane => pane.dataset.workspaceTab === activeTabId);
    const outgoing = panes.find(pane => pane.dataset.workspaceTab === previous.id);
    if (!incoming) return;
    // 面板都有不透明表面，交叉淡入会让两侧气泡/卡片重影；只保留方向位移并让新页盖住旧页
    endAxis.current = animateSharedAxis({ viewport, incoming, outgoing, direction: activeTabIndex >= previous.index ? 1 : -1, crossfade: false });
  }, [activeTabId, activeTabIndex, projectExists]);
  const openTab = useTabStore((s) => s.openTab);
  // 图片查看器挂在这一层（全局唯一）：文件树与聊天里的图片入口都要能打开它，
  // 挂进 ChatPanel 时「没有聊天 tab / 多个聊天 tab」两种情况下会分别失效与重复挂载
  const viewerImage = useViewerStore((s) => s.image);
  const closeViewer = useViewerStore((s) => s.closeImage);
  useUiPatchBlocker(!!(mlinSettingsOpen || showNewProject || showOpenProject || showRenameDialog ||
    windowChoiceTarget || relocatingId || showFolderDropOverlay || dockOpen || viewerImage || delegation || squadActive ||
    (projectId && loadedProject !== projectId)));

  const activeSessionId = activeTab?.type === "chat" && !activeTab.isMlin ? activeTab.sessionId : undefined;
  const switchingProject = !!projectId && projectId !== loadedProject;
  const [sessionRefreshKey, setSessionRefreshKey] = useState(0);
  /** Mlin 未读数：Mlin 标签页不在前台时收到的助手消息条数（切回 Mlin 即清零） */
  const [mlinUnread, setMlinUnread] = useState(0);
  const mlinPrimaryRef = useRef<string | undefined>(undefined);
  const mlinActiveRef = useRef(false);

  // 未读判定的两个基准：Mlin 主会话 id（可能在微信端被替换）与“当前是否在看 Mlin”
  useEffect(() => {
    mlinPrimaryRef.current = mlinStatus?.config.primarySessionId ?? undefined;
  }, [mlinStatus]);

  // 切回 Mlin（或 Mlin 在主区被主动打开）即认为已读，未读清零
  useEffect(() => {
    mlinActiveRef.current = mlinTabActive;
    if (mlinTabActive) setMlinUnread(0);
  }, [mlinTabActive]);

  useEffect(() => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi?.getStatus) {
      setMlinApiUnavailable(true);
      return;
    }
    setMlinApiUnavailable(false);
    void mlinApi.getStatus().then(setMlinStatus).catch(() => {});
    return mlinApi.onStatusChanged?.((next) => {
      setMlinStatus(next);
      // 若主对话区里正开着 Mlin 标签页，微信端新建/切换主会话时同步绑定到该标签页
      const ts = useTabStore.getState();
      const mlinTab = ts.tabs.find((t) => t.isMlin);
      if (mlinTab) {
        const nextPrimary = next.config.primarySessionId ?? undefined;
        if (mlinTab.sessionId !== nextPrimary || mlinTab.projectPath !== next.workspacePath) {
          ts.updateTab(mlinTab.id, {
            sessionId: nextPrimary,
            projectPath: next.workspacePath,
            title: next.config.name || "Mlin",
          });
        }
      }
    });
  }, []);

  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const loadingProjectRef = useRef<string | null>(null);
  const projectMetaRef = useRef<{ id: string; path: string; name: string; exists: boolean } | null>(null);
  const prevProjectReloadRef = useRef(projectReload);
  const pendingRouteRef = useRef<{
    projectId: string | undefined;
    search: string;
    hash: string;
    request: number;
    restored: boolean;
  } | null>(null);

  const applyProjectRoute = useCallback((
    targetProjectId: string,
    meta: { path: string; name: string; exists: boolean },
    route: { search: string; hash: string; request: number; restored: boolean },
  ) => {
    if (!meta.exists) return;
    // 目标路径就绪后再切换标签。读盘期间的新选择（包括 Mlin 和 Squad）优先于旧 URL。
    const applySelection = !route.restored && route.request === selection.current;
    if (applySelection) useTabStore.getState().switchProjectTabs(targetProjectId);
    if (shouldRememberProject(route.search)) window.electronAPI.settings.setLastProject(targetProjectId);
    const params = new URLSearchParams(route.search);
    const urlSessionId = params.get("session");
    const isNewProject = params.get("init") === "1";
    const forceNewSession = params.get("new") === "1";
    const tabStore = useTabStore.getState();
    // 补齐本项目已有标签缺失的 projectPath
    for (const t of tabStore.tabs) {
      if (t.projectId === targetProjectId && !t.isMlin && !t.projectPath) {
        tabStore.updateTab(t.id, { projectPath: meta.path });
      }
    }
    if (!applySelection) return;
    if (urlSessionId) {
      const fallbackTitle = isNewProject ? uiText("ui.ProjectPage.newProject") : uiText("ui.App.newSession");
      const fallbackKey = isNewProject ? "ui.ProjectPage.newProject" : "ui.App.newSession";
      tabStore.openTab({
        id: urlSessionId,
        type: "chat",
        title: fallbackTitle,
        titleKey: fallbackKey,
        sessionId: urlSessionId,
        isNewProject,
        projectId: targetProjectId,
        projectPath: meta.path,
      });
      // URL 直达真实会话 → 关掉本项目补建的空 tab
      useTabStore.getState().closeEmptyTab(targetProjectId);
      if (!isNewProject) {
        const expectedHash = route.hash;
        void window.electronAPI.conv.get(urlSessionId, meta.path).then((info) => {
          if (mountedRef.current && window.location.hash === expectedHash && info?.title) {
            const target = useTabStore.getState().tabs.find((t) => t.type === "chat" && t.sessionId === urlSessionId);
            if (target?.titleKey) useTabStore.getState().updateTab(target.id, { title: info.title, titleKey: undefined });
          }
        }).catch(() => {});
      }
    } else if (forceNewSession) {
      const existingEmpty = tabStore.tabs.find((t) => t.type === "chat" && !t.sessionId && !t.isMlin && t.projectId === targetProjectId);
      if (existingEmpty) {
        tabStore.setActiveTab(existingEmpty.id);
      } else {
        tabStore.openTab({
          id: `new-${Date.now()}`,
          type: "chat",
          title: uiText("ui.App.newSession"),
          titleKey: "ui.App.newSession",
          projectId: targetProjectId,
          projectPath: meta.path,
        });
      }
    } else {
      const existingForProject = tabStore.tabs.find(t => t.id === tabStore.activeTabId && t.projectId === targetProjectId)
        ?? tabStore.tabs.find((t) => t.projectId === targetProjectId && !t.isMlin);
      if (existingForProject) {
        tabStore.setActiveTab(existingForProject.id);
      } else {
        tabStore.openTab({
          id: `new-${Date.now()}`,
          type: "chat",
          title: uiText("ui.App.newSession"),
          titleKey: "ui.App.newSession",
          projectId: targetProjectId,
          projectPath: meta.path,
        });
      }
    }
  }, []);

  // 按 projectId / projectReload 加载项目元数据：同项目切换会话（仅 location.key 变化）不作废在途请求、不重发 IPC
  useLayoutEffect(() => {
    let current = true;
    const reloadChanged = prevProjectReloadRef.current !== projectReload;
    prevProjectReloadRef.current = projectReload;
    if (reloadChanged) restoredRoute.current = null;
    if (projectId) {
      loadingProjectRef.current = projectId;
      projectMetaRef.current = null;
      if (reloadChanged) {
        pendingRouteRef.current = {
          projectId,
          search: location.search,
          hash: window.location.hash,
          request: ++selection.current,
          restored: false,
        };
      }
      window.electronAPI.project.get(projectId).then((p) => {
        if (!current) return;
        loadingProjectRef.current = null;
        setLoadedProject(projectId);
        const exists = p?.exists ?? false;
        setProjectExists(exists);
        if (!p || !exists) {
          projectMetaRef.current = { id: projectId, path: "", name: p?.name ?? "", exists: false };
          setProjectPath("");
          setProjectName(p?.name ?? "");
          document.title = uiText("ui.ProjectPage.projectDeletedMomentum");
          pendingRouteRef.current = null;
          return;
        }
        const meta = { id: projectId, path: p.path, name: p.name, exists: true };
        projectMetaRef.current = meta;
        setDeferSandboxPrewarm(p.creationKind === "blank");
        setProjectPath(p.path);
        setProjectName(p.name);
        document.title = `${p.name} — Momentum`;
        const pending = pendingRouteRef.current;
        if (pending && pending.projectId === projectId) {
          pendingRouteRef.current = null;
          applyProjectRoute(projectId, meta, pending);
        }
      }).catch((error: unknown) => {
        if (!current) return;
        loadingProjectRef.current = null;
        projectMetaRef.current = { id: projectId, path: "", name: "", exists: false };
        pendingRouteRef.current = null;
        setLoadedProject(projectId);
        setProjectExists(false);
        setProjectPath("");
        setProjectName("");
        toast(error instanceof Error ? error.message : String(error));
      });
    } else {
      loadingProjectRef.current = null;
      projectMetaRef.current = null;
      setLoadedProject(undefined);
      setProjectPath("");
      setProjectName("");
      document.title = "Momentum";
    }
    return () => { current = false; };
  }, [projectId, projectReload, applyProjectRoute]);

  // 按 URL（?session= / ?new=）同步选中标签；若项目元数据仍在途，仅更新待执行意图并等待其返回
  useLayoutEffect(() => {
    const restored = location === restoredRoute.current && !projectReload;
    if (!restored) restoredRoute.current = null;
    const route = {
      projectId,
      search: location.search,
      hash: window.location.hash,
      request: ++selection.current,
      restored,
    };
    if (!projectId) {
      pendingRouteRef.current = null;
      if (!restored) useTabStore.getState().switchProjectTabs(projectId);
      if (!useTabStore.getState().activeTabId) {
        useTabStore.getState().openTab({ id: `new-${Date.now()}`, type: "chat", title: uiText("ui.App.newSession"), titleKey: "ui.App.newSession" });
      }
      return;
    }
    const meta = projectMetaRef.current;
    if (loadingProjectRef.current !== projectId && meta?.id === projectId && meta.exists) {
      pendingRouteRef.current = null;
      applyProjectRoute(projectId, meta, route);
    } else {
      pendingRouteRef.current = route;
    }
  }, [projectId, location.key, applyProjectRoute]);

  useEffect(() => {
    if (projectId && !projectExists && projectName) document.title = uiText("ui.ProjectPage.projectDeletedMomentum");
  }, [projectId, projectExists, projectName, locale]);

  const toolsAvailable = !!projectId && projectId === loadedProject && projectExists && !!projectPath;
  const showTools = toolsAvailable && !mlinTabActive && !squadActive;
  const showCreation = !mlinTabActive && !squadActive && !projectId
    && !tabs.some(tab => tab.sessionId || tab.type === "file");

  const handleHtml = useCallback((html: string) => dock.current?.preview(html), []);
  const handleFileClick = useCallback((path: string, name: string) => {
    if (!toolsAvailable || !dock.current) return openStandaloneFile(path, name);
    const resolved = /^(?:[a-z]:[\\/]|[\\/]|~[\\/])/i.test(path)
      ? path : projectPath.replace(/[\\/]$/, "") + "/" + path;
    dock.current.open("files", { path: resolved, name });
  }, [toolsAvailable, projectPath]);
  const handleInlineFileClick = useCallback((path: string, name: string, line?: number) => {
    if (isImagePath(path)) void useViewerStore.getState().openImageFile(path);
    else dock.current?.open("files", { path, name, line });
  }, []);

  useLayoutEffect(() => {
    if (!toolsAvailable) { setDockOpen(false); return; }
    if (pendingFiles.current === projectId && !mlinTabActive && !squadActive) {
      pendingFiles.current = undefined;
      dock.current?.open("files");
    }
  }, [toolsAvailable, projectId, mlinTabActive, squadActive]);

  useEffect(() => window.electronAPI.editor.onOpenPrototype(({ projectPath: eventPath, filePath }) => {
    if (!eventPath || eventPath !== projectPath || !toolsAvailable) return;
    const path = filePath ?? eventPath + "/prototype/index.html";
    handleFileClick(path, baseName(path));
  }), [projectPath, handleFileClick, toolsAvailable]);

  const handleSessionClick = useCallback(
    (sessionId: string) => {
      if (switchingProject || !projectExists) {
        navigate(`/project/${projectId}?session=${encodeURIComponent(sessionId)}`);
        return;
      }
      if (sessionId !== activeSessionId) setDockOpen(false);
      selection.current++;
      const path = projectPath || getWorkspaceDir();
      useTabStore.getState().openSession(sessionId, undefined, projectId, path);
      // 迟到的标题仅替换原标签上的占位文字，不能重新激活、复活或覆盖已改名的会话。
      const id = useTabStore.getState().activeTabId;
      void window.electronAPI.conv.get(sessionId, path).then((info) => {
        const store = useTabStore.getState();
        const tab = store.tabs.find(item => item.id === id && item.sessionId === sessionId);
        if (tab?.titleKey && info?.title) store.updateTab(tab.id, { title: info.title });
      }).catch(() => { /* 保留当前标题。 */ });
    },
    [projectId, projectPath, activeSessionId, switchingProject, projectExists, navigate]
  );

  // 再次点击当前空白会话的“新聊天”只更新欢迎图，保留编辑中的草稿和附件。
  const [welcomeRefresh, setWelcomeRefresh] = useState({ tabId: "", revision: 0 });
  const handleNewSession = useCallback(() => {
    if (switchingProject || (projectId && !projectExists)) {
      navigate(`/project/${projectId}?new=1`);
      return;
    }
    selection.current++;
    setDockOpen(false);
    const ts = useTabStore.getState();
    // 已有本项目的空会话 tab(无 sessionId)→ 激活它,不重复新建
    const emptyTab = ts.tabs.find((t) => t.type === "chat" && !t.sessionId && !t.isMlin && (!t.projectId || t.projectId === projectId));
    if (emptyTab) {
      if (emptyTab.id === ts.activeTabId) {
        setWelcomeRefresh(previous => ({ tabId: emptyTab.id, revision: previous.revision + 1 }));
      } else {
        ts.setActiveTab(emptyTab.id);
      }
      return;
    }
    const tabId = `new-${Date.now()}`;
    // sessionId undefined = ChatPanel treats as brand-new session, not resume
    ts.openTab({ id: tabId, type: "chat" as const, title: uiText("ui.App.newSession"), titleKey: "ui.App.newSession", projectId, projectPath });
  }, [projectId, projectPath, switchingProject, projectExists, navigate]);

  const handleOpenProject = useCallback(async () => {
    const projects = await window.electronAPI.project.list();
    setOpenProjectList(projects);
    setShowOpenProject(true);
  }, []);

  // 删除确认弹窗：只在应用内注销项目与该项目的对话，磁盘上的项目目录保持原样
  const [deleteTarget, setDeleteTarget] = useState<{ id: string } | null>(null);
  const handleDeleteProject = useCallback((e: React.MouseEvent, projectIdToDelete: string) => {
    e.stopPropagation();
    setDeleteTarget({ id: projectIdToDelete });
  }, []);
  const confirmDeleteProject = useCallback(async () => {
    if (!deleteTarget) return;
    try {
      await window.electronAPI.project.delete(deleteTarget.id);
      setOpenProjectList((prev) => prev.filter((p) => p.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch(error) {
      toast(appText(error instanceof Error?error.message:String(error)));
      setDeleteTarget(null);
      try {setOpenedInWindows(new Set(await window.electronAPI.project.openedInWindows()));}
      catch(refreshError){console.warn("[project] Open-window status refresh failed:",refreshError);}
    }
  }, [deleteTarget]);

  const openRegisteredProject = useCallback((id: string) => {
    setShowOpenProject(false);
    if (projectId && projectId !== id) {
      setWindowChoiceTarget({ id });
    } else {
      navigate(`/project/${id}`);
    }
  }, [navigate, projectId]);

  const openDroppedDirectory = useCallback(async (dirPath: string) => {
    try {
      const imported = await window.electronAPI.project.import(dirPath);
      if (imported.warning) toast(appText(imported.warning));
      if (projectId && projectId === imported.id) {
        setShowOpenProject(false);
        toast(uiText("ui.ProjectPage.alreadyOpenInThisWindow", { v0: imported.name }));
        return;
      }
      const focused = await window.electronAPI.window.focusProject(imported.id);
      if (focused) {
        setShowOpenProject(false);
        return;
      }
      openRegisteredProject(imported.id);
    } catch (error) {
      toast(uiText("ui.ProjectPage.openFolderFailed", {
        v0: appText(error instanceof Error ? error.message : String(error)),
      }));
    }
  }, [openRegisteredProject, projectId]);

  const handleShellDragEnter = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    dragDepthRef.current += 1;
    if (mightContainDirectory(e.dataTransfer) || !projectId || showOpenProject) {
      setShowFolderDropOverlay(true);
    }
  }, [projectId, showOpenProject]);

  const handleShellDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const handleShellDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setShowFolderDropOverlay(false);
    }
  }, []);

  const handleShellDropCapture = useCallback(() => {
    dragDepthRef.current = 0;
    setShowFolderDropOverlay(false);
  }, []);

  const handleShellDrop = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    void extractDroppedDirectory(files)
      .then((directory) => {
        if (directory) void openDroppedDirectory(directory);
      })
      .catch((error) => {
        console.warn("[drop] 目录探测失败:", error);
      });
  }, [openDroppedDirectory]);

  const handleBrowseFolder = useCallback(async () => {
    const dir = await window.electronAPI.dialog.openDirectory();
    if (!dir) return;
    await openDroppedDirectory(dir);
  }, [openDroppedDirectory]);

  const handleRelocate = useCallback(async (id: string) => {
    if (relocatingRef.current) return;
    relocatingRef.current = true;
    setRelocatingId(id);
    try {
      const relocated = await window.electronAPI.project.relocate(id);
      if (!relocated) return;
      setOpenProjectList(projects => projects.map(project => project.id === id ? relocated : project));
      if (id === projectId) {
        setShowOpenProject(false);
        reloadProject(value => value + 1);
      } else {
        openRegisteredProject(id);
      }
    } catch (error) {
      toast(appText(error instanceof Error ? error.message : String(error)));
    } finally {
      relocatingRef.current = false;
      setRelocatingId(null);
    }
  }, [openRegisteredProject, projectId]);

  const handleRenameProject = useCallback(() => {
    setRenameNewName(projectName);
    setRenamePhase("input");
    setShowRenameDialog(true);
  }, [projectName]);

  const handleRenameConfirm = useCallback(async () => {
    const trimmed = renameNewName.trim();
    if (!trimmed || trimmed === projectName || !projectPath) {
      setShowRenameDialog(false);
      return;
    }
    // 二次确认：提醒用户 EM 将关闭
    const ok = await confirmDialog({
      title: uiText("ui.ProjectPage.renamingWillCloseMomentumContinue"),
      message: uiText("ui.ProjectPage.newNameNewPathSaveYourWork", { v0: trimmed, v1: projectPath.replace(/[^/]+$/, trimmed) }),
      confirmText: uiText("ui.SessionHistory.rename"),
      danger: true,
    });
    if (!ok) return;
    setRenamePhase("copying");
    window.electronAPI.project.renameExec(projectPath, trimmed).then((res) => {
      if (!res.ok) {
        toast(res.error || uiText("ui.ProjectPage.couldNotRename"));
        setRenamePhase("input");
      }
    });
  }, [renameNewName, projectName, projectPath]);

  /** 在当前页面主对话区直接打开/激活 Mlin 助理会话标签页（保持现有项目页面与标签页不动）。 */
  const handleOpenMlin = useCallback(async () => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi?.getStatus) {
      toast(uiText("ui.Mlin.restartRequired"));
      return;
    }
    let currentStatus = mlinStatus;
    const requested = selection.current;
    if (!currentStatus) {
      try {
        currentStatus = await mlinApi.getStatus();
        if (requested !== selection.current) return;
        setMlinStatus(currentStatus);
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error ?? ""));
        return;
      }
    }
    selection.current++;
    const ts = useTabStore.getState();
    const existing = ts.tabs.find((t) => t.isMlin);
    const primaryId = currentStatus.config.primarySessionId ?? undefined;
    const title = currentStatus.config.name || "Mlin";
    if (existing) {
      if (existing.sessionId !== primaryId || existing.projectPath !== currentStatus.workspacePath) {
        ts.updateTab(existing.id, { sessionId: primaryId, projectPath: currentStatus.workspacePath, title });
      }
      ts.setActiveTab(existing.id);
      return;
    }
    ts.openTab({
      id: `mlin-${Date.now()}`,
      type: "chat",
      title,
      isMlin: true,
      projectPath: currentStatus.workspacePath,
      sessionId: primaryId,
    });
  }, [mlinStatus]);

  const handleResetMlinPrimary = useCallback(async () => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi?.resetPrimarySession) {
      toast(uiText("ui.Mlin.restartRequired"));
      return;
    }
    try {
      const next = await mlinApi.resetPrimarySession();
      setMlinStatus(next);
      const ts = useTabStore.getState();
      const existing = ts.tabs.find((t) => t.isMlin);
      if (existing) ts.closeTab(existing.id, true);
      ts.openTab({
        id: `mlin-${Date.now()}`,
        type: "chat",
        title: next.config.name || "Mlin",
        isMlin: true,
        projectPath: next.workspacePath,
      });
      toast(uiText("ui.Mlin.primaryResetNotice"));
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error ?? ""));
    }
  }, []);

  const handleSelectProject = useCallback((targetProjectId: string) => {
    if (targetProjectId === projectId) return;
    navigate(`/project/${targetProjectId}`);
  }, [projectId, navigate]);

  const handleSelectProjectSession = useCallback((targetProjectId: string, _targetPath: string, sessionId: string) => {
    if (targetProjectId === projectId) {
      handleSessionClick(sessionId);
      return;
    }
    setDockOpen(false);
    navigate(`/project/${targetProjectId}?session=${encodeURIComponent(sessionId)}`);
  }, [projectId, handleSessionClick, navigate]);

  const handleNewSessionInProject = useCallback((targetProjectId: string) => {
    if (targetProjectId === projectId) {
      handleNewSession();
      return;
    }
    setDockOpen(false);
    navigate(`/project/${targetProjectId}?new=1`);
  }, [projectId, handleNewSession, navigate]);

  const handleImportProjectDirect = useCallback(async () => {
    try {
      const dir = await window.electronAPI.dialog.openDirectory();
      if (!dir) return;
      const project = await window.electronAPI.project.import(dir);
      setSessionRefreshKey((k) => k + 1);
      navigate(`/project/${project.id}`);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error ?? ""));
    }
  }, [navigate]);

  const projectActions = showTools && (
    <>
      <ActivityCenter key={projectPath} projectPath={projectPath} projectName={projectName} />
      <button type="button" className="project-dock-trigger no-drag w-8 h-8" aria-expanded={dockOpen}
        aria-controls="project-dock" aria-label={uiText("dock.title")} title={uiText("dock.title")}
        onClick={() => setDockOpen(value => !value)}>
        <RoundedIcon name="dock" size={17} />
      </button>
    </>
  );

  const renderTabContent = () => {
    return (
      <>
        {tabs.map((tab) => {
          const isActive = !missingProject && tab.id === activeTabId;
          if (tab.type === "squad") {
            return <div key={tab.id} className="md-workspace-pane absolute inset-0" data-workspace-tab={tab.id}
              inert={!isActive} aria-hidden={!isActive}>
              <React.Suspense fallback={null}>
                <SquadPage active={isActive} onProviders={() => { setSettingsTab("providers"); setShowSettings(true); }}
                  onProject={target => handleSelectProjectSession(target.projectId, "", target.sessionId)} />
              </React.Suspense>
            </div>;
          }
          if (tab.type === "chat") {
            return (
              <div key={tab.id} className="md-workspace-pane absolute inset-0 flex flex-col" data-workspace-tab={tab.id} inert={!isActive} aria-hidden={!isActive}>
                {tab.isMlin && isActive && <><MlinApprovalNotice /><SquadNotice /></>}
                <div className="relative flex-1 min-h-0"><WorkspaceChatPanel
                  historyAction={isActive ? projectActions : undefined}
                  welcomeRevision={tab.id === welcomeRefresh.tabId ? welcomeRefresh.revision : 0}
                  onNewProject={showCreation && isActive ? () => setShowNewProject(true) : undefined}
                  active={isActive} isMlinChat={!!tab.isMlin} mlinPopout={!!tab.isMlin} mlinName={mlinStatus?.config.name}
                  projectPath={tab.projectPath ?? projectPath}
                  projectId={tab.isMlin ? undefined : (tab.projectId ?? projectId)}
                  draftScope={tab.isMlin ? "mlin" : (tab.projectId ?? projectId)}
                  deferSandboxPrewarm={tab.isMlin ? false : deferSandboxPrewarm}
                  sessionId={tab.sessionId}
                  tabId={tab.id}
                  onSessionCreated={(sid) => {
                    if (tab.isMlin) {
                      useTabStore.getState().updateTab(tab.id, { sessionId: sid, title: mlinStatus?.config.name || "Mlin" });
                      if (window.electronAPI?.mlin?.setPrimarySession) {
                        void window.electronAPI.mlin.setPrimarySession(sid).then(setMlinStatus).catch(() => {});
                      }
                      return;
                    }
                    const ts = useTabStore.getState();
                    ts.updateTab(tab.id, { sessionId: sid, title: uiText("ui.App.newSession"), titleKey: "ui.App.newSession" });
                    sessionListActions.touch(tab.projectId ?? projectId, sid, uiText("ui.App.newSession"));
                  }}
                  onFirstSendReceipt={tab.isMlin ? undefined : sid => {
                    sessionListActions.touch(tab.projectId ?? projectId, sid, uiText("ui.App.newSession"));
                  }}
                  onActivity={() => {
                    if (tab.isMlin) return;
                    const current = useTabStore.getState().tabs.find(item => item.id === tab.id);
                    sessionListActions.touch(current?.projectId ?? projectId, current?.sessionId);
                  }}
                  onOpenFile={tab.isMlin ? undefined : handleFileClick}
                  onOpenInlineFile={!tab.isMlin && toolsAvailable ? handleInlineFileClick : undefined}
                  onDropDirectory={(dir) => { void openDroppedDirectory(dir); }}
                  onManageWorkspaces={!tab.isMlin?openWorkspaceManagement:undefined}
                /></div>
              </div>
            );
          }
          if (tab.type === "file") {
            return (
              <div key={tab.id} className="md-workspace-pane absolute inset-0" data-workspace-tab={tab.id} inert={!isActive} aria-hidden={!isActive}>
                {isActive && projectActions && <div className="flex h-10 items-center justify-end gap-0.5 pr-[18px]">{projectActions}</div>}
                <div className={isActive && projectActions ? "absolute inset-x-0 bottom-0 top-10" : "absolute inset-0"}>
                {/* 编辑器 chunk 加载期间留白（不是空态提示）：首次打开文件才有一次几十 ms 的空白 */}
                <React.Suspense fallback={<div className="absolute inset-0" />}>
                  {mountedEditors.has(tab.id) && <EditorPanel filePath={tab.filePath} fileName={tab.title} />}
                </React.Suspense>
                </div>
              </div>
            );
          }
          return null;
        })}
      </>
    );
  };

  return (
    <ProjectHtmlContext.Provider value={showTools ? handleHtml : null}>
    <ProjectFileContext.Provider value={showTools ? handleFileClick : openStandaloneFile}>
    <div
      className="shell-v3 relative"
      onDragEnter={handleShellDragEnter}
      onDragOver={handleShellDragOver}
      onDragLeave={handleShellDragLeave}
      onDropCapture={handleShellDropCapture}
      onDrop={handleShellDrop}
    >
      <Sidebar
        projectId={projectId!}
        mlinStatus={mlinStatus}
        mlinActive={mlinTabActive}
        squadActive={squadActive}
        onOpenSquad={() => { selection.current++; openSquad(); }}
        onOpenMlin={() => void handleOpenMlin()}
        onOpenMlinSettings={() => setMlinSettingsOpen(true)}
        onResetMlinPrimary={() => void handleResetMlinPrimary()}
        activeSessionId={mlinTabActive || squadActive ? undefined : activeSessionId}
        sessionRefreshKey={sessionRefreshKey}
        onNewSession={handleNewSession}
        mlinUnread={mlinUnread}
        onSelectProject={handleSelectProject}
        onSelectProjectSession={handleSelectProjectSession}
        onNewSessionInProject={handleNewSessionInProject}
        onShowFiles={(id) => {
          if (id === projectId && showTools) dock.current?.open("files");
          else {
            pendingFiles.current = id;
            if (id === projectId) handleNewSession();
            else handleSelectProject(id);
          }
        }}
        onNewProject={() => setShowNewProject(true)}
        onOpenProject={handleOpenProject}
        onImportProject={() => void handleImportProjectDirect()}
        onRenameProject={projectId && projectExists ? handleRenameProject : undefined}
        settingsOpen={showSettings}
        onSettings={page => { setEnvironmentTarget(undefined); setSettingsTab(page); setShowSettings(true); }}
        onEnvironmentRepair={id => { setEnvironmentTarget(id); setSettingsTab("maintenance"); setShowSettings(true); }}
      />

      <main className="main-area relative" inert={switchingProject} aria-busy={switchingProject}>
        {projectId && missingProject && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-sm text-text-secondary">
            <p>{uiText("ui.ProjectPage.directoryDeleted2")}</p>
            <button type="button" className="settings-action" data-tone="accent"
              disabled={relocatingId !== null} onClick={() => void handleRelocate(projectId)}>
              {uiText(relocatingId === projectId ? "ui.ProjectPage.relocatingProject" : "ui.ProjectPage.relocateProject")}
            </button>
          </div>
        )}
        {!missingProject && <TabBar projectName={projectName} />}
        {/* 目录异常时保留附件与热更新保护。虚拟列表仍需真实布局，隐藏后不能把整段历史测成零高。 */}
        <div className="project-split" style={missingProject ? { visibility: "hidden", marginTop: "var(--shell-title-height)" } : undefined} inert={missingProject}>
        <div className="project-chat-column" data-project-tools={toolsAvailable || undefined}>

        {/* 标签身份保持稳定，由聊天面板和文件编辑器分别管理空闲回收。 */}
        <div className="workspace-surface md-shared-axis-viewport flex-1 min-h-0" ref={tabViewport}>
          {renderTabContent()}
        </div>
        </div>
        <ProjectDock ref={dock} project={toolsAvailable ? projectPath : ""} visible={showTools && dockOpen}
          onVisible={setDockOpen} onSession={handleSessionClick} />
        </div>
      </main>

      {delegation && <DelegateDialog request={delegation} />}
      {mlinSettingsOpen && (
        <React.Suspense fallback={null}>
          <MlinSettingsModal
            open={mlinSettingsOpen}
            status={mlinStatus}
            apiUnavailable={mlinApiUnavailable}
            onClose={() => setMlinSettingsOpen(false)}
            onStatusUpdated={setMlinStatus}
            onResetPrimarySession={() => void handleResetMlinPrimary()}
          />
        </React.Suspense>
      )}

      {showSettings && (
        <React.Suspense fallback={null}>
          <SettingsDialog
            open={showSettings}
            onClose={() => { setShowSettings(false); setEnvironmentTarget(undefined); setSettingsTab(undefined); setWorkspaceManagementSeed(undefined); }}
            initialTab={settingsTab}
            workspaceManagementSeed={workspaceManagementSeed}
            environmentTarget={environmentTarget}
            projectId={projectId}
            projectPath={projectPath}
            onAddProject={() => { setShowSettings(false); setShowNewProject(true); }}
            onRelocateProject={(id) => { setShowSettings(false); void handleRelocate(id); }}
            onProjectNameChanged={(id,name) => {
              if (id === projectId) {
                setProjectName(name);
                if (projectExists) document.title = `${name} — Momentum`;
              }
              setSessionRefreshKey((value) => value+1);
            }}
            onDeleteProject={(deletedId) => {
              const tabStore = useTabStore.getState();
              for (const tab of tabStore.tabs) {
                if (tab.projectId === deletedId) tabStore.closeTab(tab.id, true);
              }
              // 只在自己打开的项目被删时换项目；删列表里的其他项目不打断当前会话
              if (deletedId !== projectId) return;
              const { tabs, activeTabId } = useTabStore.getState();
              const current = tabs.find(tab => tab.id === activeTabId);
              if (current?.type === "chat" && current.projectId && current.projectId !== deletedId) {
                const query = current.sessionId ? `?session=${encodeURIComponent(current.sessionId)}` : "";
                navigate(`/project/${current.projectId}${query}`);
                return;
              }
              void window.electronAPI.project.list().then((list) => {
                if (list[0]) navigate(`/project/${list[0].id}`);
                else navigate("/");
              }).catch(() => navigate("/"));
            }}
          />
        </React.Suspense>
      )}

      {/* 图片查看器：聊天文件链接 / 文件树图片 / 附件缩略图共用（状态在 viewer-store） */}
      {viewerImage && (
        <React.Suspense fallback={null}>
          <ImageViewer
            view={viewerImage}
            onClose={closeViewer}
            // 看源码：关掉查看器，按原路径在编辑器 tab 打开（仅 svg 会给出这个入口）
            onOpenSource={(path) => {
              closeViewer();
              if (showTools) dock.current?.open("files", { path, name: baseName(path), source: true });
              else openTab({ id: "", type: "file", title: baseName(path), filePath: path });
            }}
          />
        </React.Suspense>
      )}

      {/* Rename Project Dialog */}
      {showRenameDialog && (
        <div className="no-drag fixed inset-0 bg-black/40 flex items-center justify-center z-dialog"
          onMouseDown={(e) => { renameOverlayDownRef.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (renamePhase === "input" && e.target === e.currentTarget && renameOverlayDownRef.current) setShowRenameDialog(false); }}
        >
          <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl w-[400px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 pt-4 pb-2">
              <h2 className="text-base font-semibold text-text-primary">{uiText("nav.renameProject")}</h2>
              {renamePhase === "input" && (
                <DialogCloseButton onClick={() => setShowRenameDialog(false)} />
              )}
            </div>

            {renamePhase === "input" ? (
              <>
                <p className="px-5 pb-3 text-xs text-text-secondary">
                  {uiText("ui.ProjectPage.momentumWillCloseCopyTheProjectTo")}</p>
                <div className="px-5 pb-4">
                  <label className="block text-xs text-text-secondary mb-1.5">{uiText("ui.ProjectPage.newName")}</label>
                  <input
                    className="w-full input px-3 py-2"
                    value={renameNewName}
                    onChange={(e) => setRenameNewName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") handleRenameConfirm(); if (e.key === "Escape") setShowRenameDialog(false); }}
                    autoFocus
                    placeholder={uiText("ui.ProjectPage.enterANewName")}
                  />
                </div>
                <div className="flex items-center justify-end gap-2 px-5 pb-4">
                  <button
                    className="px-4 py-2 text-sm text-text-secondary hover:bg-surface-hover rounded-full transition-colors"
                    onClick={() => setShowRenameDialog(false)}
                  >
                    {uiText("common.cancel")}</button>
                  <button
                    className="px-4 py-2 text-sm btn-accent rounded-full hover:bg-accent-hover transition-colors disabled:opacity-40"
                    disabled={!renameNewName.trim() || renameNewName.trim() === projectName}
                    onClick={handleRenameConfirm}
                  >
                    {uiText("ui.ProjectPage.confirmRename")}</button>
                </div>
              </>
            ) : (
              <div className="px-5 pb-5 text-center">
                <div className="mx-auto w-8 h-8 mb-3">
                  <svg className="animate-spin w-8 h-8 text-accent" viewBox="0 0 24 24" fill="none">
                    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
                    <path d="M12 2a10 10 0 019.95 9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                  </svg>
                </div>
                <p className="text-sm text-text-primary font-medium mb-1">
                  {renamePhase === "copying" ? uiText("ui.ProjectPage.copyingProjectFiles") : uiText("ui.ProjectPage.finishing")}
                </p>
                <p className="text-xs text-text-secondary">
                  {renamePhase === "copying" ? uiText("ui.ProjectPage.largeProjectsMayTakeAWhile") : uiText("ui.ProjectPage.momentumWillRestartShortly")}
                </p>
                <div className="mt-4 w-full bg-surface-alt rounded-full h-1.5 overflow-hidden">
                  <div className="h-full bg-accent rounded-full animate-progress-indeterminate" style={{ width: "40%" }} />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Open Project Picker */}
      {showOpenProject && (
        <Modal overlayClassName="bg-black/40" onClose={() => { if (!relocatingRef.current) setShowOpenProject(false); }}>
          <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl w-[420px] max-w-[calc(100vw_-_2rem)] max-h-[70vh] flex flex-col">
            <div className="flex items-center justify-between px-5 pt-4 pb-2 shrink-0">
              <h2 className="text-base font-semibold text-text-primary">{uiText("nav.openProject")}</h2>
              <DialogCloseButton disabled={relocatingId !== null} onClick={() => setShowOpenProject(false)} />
            </div>
            <p className="px-5 pb-2 text-xs text-text-secondary">{uiText("ui.ProjectPage.chooseAProjectToOpenInThis")}</p>
            <div className="overflow-y-auto flex-1 px-3 pb-3">
              {openProjectList.length === 0 ? (
                <div className="text-center py-8">
                  <p className="text-xs text-text-secondary mb-3">{uiText("ui.ProjectPage.noProjects")}</p>
                  <button
                    className="px-4 py-2 text-sm btn-accent rounded-full hover:bg-accent-hover transition-colors"
                    onClick={() => { setShowOpenProject(false); setShowNewProject(true); }}
                  >
                    {uiText("ui.ProjectPage.createProject")}</button>
                </div>
              ) : (
                openProjectList.map((p) => (
                  <div key={p.id} className="relative group mb-0.5">
                    {p.exists === false ? (
                      <div className="flex items-center gap-3 px-3 py-2.5 pr-9 rounded-[var(--radius-lg)] bg-surface-hover">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-medium text-text-primary truncate">{p.name}</span>
                            <span className="shrink-0 text-[length:var(--text-2xs)] text-text-secondary">{uiText("ui.ProjectPage.directoryDeleted2")}</span>
                          </div>
                          <div className="text-[length:var(--text-11)] text-text-secondary truncate" title={p.path}>{p.path}</div>
                        </div>
                        <button type="button" className="settings-action settings-action--compact"
                          disabled={relocatingId !== null} onClick={() => void handleRelocate(p.id)}>
                          {uiText(relocatingId === p.id ? "ui.ProjectPage.relocatingProject" : "ui.ProjectPage.relocateProject")}
                        </button>
                      </div>
                    ) : (
                      <button type="button" disabled={relocatingId !== null}
                        className={`w-full text-left px-3 py-2.5 pr-9 rounded-[var(--radius-choice)] transition-colors ${p.id === projectId ? "bg-accent-bg" : "hover:bg-surface-hover"}`}
                        onClick={() => openRegisteredProject(p.id)}>
                        <div className={`text-sm font-medium truncate ${p.id === projectId ? "text-accent" : "text-text-primary"}`}>{p.name}</div>
                        <div className="text-[length:var(--text-11)] text-text-secondary truncate" title={p.path}>{p.path}</div>
                      </button>
                    )}
                    {!openedInWindows.has(p.id) && (
                      <button
                        className="absolute top-2 right-2 w-5 h-5 rounded-full flex items-center justify-center text-text-secondary hover:text-danger hover:bg-danger-bg transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[length:var(--text-11)]"
                        type="button" disabled={relocatingId !== null}
                        onClick={(e) => handleDeleteProject(e, p.id)}
                        
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))
              )}
              {/* 浏览文件夹入口 */}
              <div className="border-t border-border mt-2 pt-2">
                <button
                  className="w-full text-left px-3 py-2.5 rounded-[var(--radius-choice)] text-sm text-text-secondary hover:bg-surface-hover transition-colors flex items-center gap-2"
                  type="button" disabled={relocatingId !== null}
                  onClick={handleBrowseFolder}
                >
                  <RoundedIcon name="folderOpen" />
                  {uiText("ui.ProjectPage.browseFolders")}</button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* 窗口选择弹窗：打开/新建项目时，让用户选在当前窗口还是新窗口 */}
      {windowChoiceTarget && (
        <Modal overlayClassName="bg-black/40" overlayClose={false} onClose={() => setWindowChoiceTarget(null)}>
          <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl p-6 w-[400px] flex flex-col gap-4">
            <p className="text-sm text-text-primary font-medium">{uiText("ui.ProjectPage.thisWindowAlreadyHasAProjectWhere")}</p>
            <div className="flex gap-3 justify-end">
              <button
                className="px-5 py-2 rounded-full text-text-secondary text-sm hover:bg-surface-hover transition-colors"
                onClick={async () => {
                  const t = windowChoiceTarget;
                  setWindowChoiceTarget(null);
                  await window.electronAPI.window.openProject(t.id, t.sid ?? undefined, t.init ?? false);
                }}
              >
                {uiText("ui.ProjectPage.openInNewWindow")}</button>
              <button
                className="px-5 py-2 rounded-full btn-accent text-sm hover:bg-accent-hover transition-colors font-medium"
                onClick={() => {
                  const t = windowChoiceTarget;
                  setWindowChoiceTarget(null);
                  const params = new URLSearchParams();
                  if (t.sid) params.set("session", t.sid);
                  if (t.init) params.set("init", "1");
                  const qs = params.toString();
                  navigate(`/project/${t.id}${qs ? `?${qs}` : ""}`);
                }}
              >
                {uiText("ui.ProjectPage.openInThisWindow")}</button>
            </div>
          </div>
        </Modal>
      )}

      {/* 删除项目确认弹窗：与窗口选择弹窗同风格。删除只注销应用内记录与该项目的对话，磁盘目录保留。 */}
      {deleteTarget && (
        <Modal overlayClassName="bg-black/40" overlayClose={false} onClose={() => setDeleteTarget(null)}>
          <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl p-6 w-[400px] flex flex-col gap-4">
            <p className="text-sm text-text-primary font-medium">{uiText("ui.ProjectPage.deleteThisProject")}</p>
            <p className="text-xs text-text-secondary">{uiText("ui.ProjectPage.keepFolder")}</p>
            <div className="flex gap-3 justify-end">
              <button
                className="px-5 py-2 rounded-full text-text-secondary text-sm hover:bg-surface-hover transition-colors"
                onClick={() => setDeleteTarget(null)}
              >
                {uiText("common.cancel")}</button>
              <button
                className="px-5 py-2 rounded-full bg-danger text-white text-sm hover:opacity-90 transition-opacity font-medium"
                onClick={confirmDeleteProject}
              >
                {uiText("common.remove")}</button>
            </div>
          </div>
        </Modal>
      )}

      {showFolderDropOverlay && (
        <div
          className="pointer-events-none fixed inset-0 z-dialog flex items-center justify-center bg-black/35 p-6"
          aria-hidden="true"
        >
          <div className="flex max-w-[420px] flex-col items-center gap-3 rounded-[var(--radius-lg)] border-2 border-dashed border-accent-border bg-[var(--modal-fill)] px-8 py-7 text-center shadow-2xl">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent">
              <RoundedIcon name="folderImport" size={24} />
            </div>
            <div className="text-base font-semibold text-text-primary">
              {uiText("ui.ProjectPage.dropFolderToOpen")}
            </div>
            <p className="text-xs leading-relaxed text-text-secondary">
              {uiText("ui.ProjectPage.dropFolderHint")}
            </p>
          </div>
        </div>
      )}

      {showNewProject && (
        <React.Suspense fallback={null}>
          <NewProjectDialog
            onClose={() => setShowNewProject(false)}
            onCreated={(project, sessionId) => {
              setShowNewProject(false);
              if (projectId && projectId !== project.id) {
                setWindowChoiceTarget({ id: project.id, sid: sessionId, init: !!sessionId });
              } else {
                const params = new URLSearchParams();
                if (sessionId) {
                  params.set("session", sessionId);
                  params.set("init", "1");
                }
                navigate(`/project/${project.id}${sessionId ? `?${params.toString()}` : ""}`);
              }
            }}
          />
        </React.Suspense>
      )}
    </div>
    </ProjectFileContext.Provider>
    </ProjectHtmlContext.Provider>
  );
}
