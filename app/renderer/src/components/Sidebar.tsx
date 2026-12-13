import { SelectionIndicator } from "./ui/SelectionIndicator";
import { navigateMenu, useAnchoredPanel } from "./ui/menu";
import { useTranslation } from "react-i18next";
import "../lib/i18n";
import { useState, useCallback, useEffect, useRef } from "react";
import { isInsideOverlay } from "../lib/overlay-stack";
import { FileTreePanel } from "./FileTreePanel";
import { ProjectTreePanel } from "./ProjectTreePanel";
import { TaskPanel } from "./TaskPanel";
import { IssuePanel } from "./IssuePanel";
import { RunPanel } from "./RunPanel";
import { ToolboxPanel } from "./toolbox/ToolboxPanel";
import { DevicePanel } from "./device/DevicePanel";
import { MobileTerminalPanel } from "./device/MobileTerminalPanel";
import { MobileConnectionGuide, useMobileConnectionGuide } from "./device/MobileConnectionGuide";
import { ProjectCreationGuide, useProjectCreationGuide } from "./new-project/ProjectCreationGuide";
import { useThemeStore } from "../stores/theme-store";
import { readVersion, markRead } from "../lib/update-notice";
import { ProjectMenuIcon } from "./ui/ProjectMenuIcon";
import { MlinLauncher } from "./MlinLauncher";
import { ChatViewSwitch } from "./ChatViewSwitch";
import { EnvironmentNotice, useEnvironmentNotice } from "./env/EnvironmentNotice";
import type { SettingsTab } from "./SettingsDialog";
import type { MlinStatus } from "@shared/mlin";

export type SidebarTab = "sessions" | "files";
type DrawerTab = "tasks" | "issues" | "runs";

interface SidebarProps {
  projectPath: string;
  projectId: string;
  mlinStatus?: MlinStatus | null;
  mlinActive?: boolean;
  onOpenMlin?: () => void;
  onOpenMlinSettings?: () => void;
  onResetMlinPrimary?: () => void;
  activeSessionId?: string;
  sessionRefreshKey?: number;
  onSessionDelete?: (sessionId: string) => void;
  /** 侧栏「新聊天」：新建一个空会话标签页 */
  onNewSession?: () => void;
  /** Mlin 未读消息数（0 不显示徽标） */
  mlinUnread?: number;
  onSelectProject?: (projectId: string) => void;
  onSelectProjectSession?: (projectId: string, projectPath: string, sessionId: string) => void;
  onNewSessionInProject?: (projectId: string) => void;
  onOpenDeliveries?: () => void;
  onFileClick?: (filePath: string, fileName: string) => void;
  onNewProject?: () => void;
  onOpenProject?: () => void;
  onImportProject?: () => void;
  onRenameProject?: () => void;
  onSettings?: (page?: SettingsTab) => void;
  settingsOpen?: boolean;
  onEnvironmentRepair?: (id: string) => void;
  onShowUpdate?: () => void;
}

export function Sidebar({
  projectPath, projectId,
  mlinStatus, mlinActive = false, onOpenMlin, onOpenMlinSettings, onResetMlinPrimary,
  activeSessionId, sessionRefreshKey,
  onSessionDelete, onNewSession, mlinUnread = 0,
  onSelectProject, onSelectProjectSession, onNewSessionInProject,
  onFileClick, onOpenDeliveries, onNewProject, onOpenProject, onImportProject, onRenameProject,
  onSettings, settingsOpen, onEnvironmentRepair,
}: SidebarProps): JSX.Element {
  const { t, i18n } = useTranslation();
  const [narrowViewport, setNarrowViewport] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 780px)").matches,
  );
  // 宽屏下用户显式选择的收起偏好；切回宽屏时按此恢复
  const wideCollapsedRef = useRef(false);
  const [collapsed, setCollapsed] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 780px)").matches,
  );
  const isOverlayOpen = narrowViewport && !collapsed;

  // 窄窗（<= 780px）自动折叠侧边栏，拉宽后自动恢复宽屏态，让半屏/小窗拥有充裕的对话宽度
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 780px)");
    const onChange = (e: MediaQueryListEvent) => {
      setNarrowViewport(e.matches);
      if (e.matches) {
        setMenuOpen(false);
        setDrawerOpen(false);
        setToolboxOpen(false);
        setCollapsed(true);
      } else {
        setCollapsed(wideCollapsedRef.current);
      }
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // 窄窗悬浮展开态支持按 Escape 收起
  useEffect(() => {
    if (!isOverlayOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) setCollapsed(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOverlayOpen]);

  const [activeTab, setActiveTab] = useState<SidebarTab>("sessions");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("tasks");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toolboxOpen, setToolboxOpen] = useState(false);
  const [devicePanelOpen, setDevicePanelOpen] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [sessionRefresh, setSessionRefresh] = useState(0);
  const [fileRefresh, setFileRefresh] = useState(0);

  const menuWrapRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  useAnchoredPanel(menuOpen, menuButtonRef, projectMenuRef, collapsed ? "start" : "end");
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const newProjectRef = useRef<HTMLButtonElement>(null);
  const creationGuide = useProjectCreationGuide(projectId);
  const mobileGuide = useMobileConnectionGuide(collapsed || creationGuide.active || toolboxOpen || devicePanelOpen || mobilePanelOpen || menuOpen || drawerOpen);
  const drawerRef = useRef<HTMLDivElement>(null);
  const segRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (searchOpen) window.setTimeout(() => searchInputRef.current?.focus(), 0);
    else setSearchQuery("");
  }, [searchOpen]);

  // 检测是否有可用更新(挂载查询 + 广播实时订阅)
  const [updateInfo, setUpdateInfo] = useState<{ version?: string; downloaded: boolean } | null>(null);
  useEffect(() => {
    window.electronAPI?.app?.hasUpdate?.().then(({ hasUpdate: h, version }) => {
      if (h && version) setUpdateInfo({ version, downloaded: true });
    }).catch(() => {});
    const off = window.electronAPI?.app?.onUpdateStatus?.((data: { status: string; version?: string }) => {
      if (data.status === "available" || data.status === "downloading") {
        setUpdateInfo({ version: data.version, downloaded: false });
      } else if (data.status === "downloaded") {
        setUpdateInfo({ version: data.version, downloaded: true });
      } else if (data.status === "no-update" || data.status === "error") {
        setUpdateInfo(null);
      }
    });
    return () => { off?.(); };
  }, []);

  const dotUnread = updateInfo?.version != null && updateInfo.version !== readVersion("dot");
  const bubbleUnread = updateInfo?.downloaded && updateInfo.version != null && updateInfo.version !== readVersion("bubble");
  const environment = useEnvironmentNotice();
  const showDot = Boolean(environment.id) || (collapsed ? dotUnread || bubbleUnread : dotUnread && !bubbleUnread);
  const openEnvironment = () => {
    if (!environment.id) return;
    settingsButtonRef.current?.focus();
    environment.dismiss();
    onEnvironmentRepair?.(environment.id);
  };

  const handleSettings = () => {
    if (updateInfo?.version) {
      markRead("dot", updateInfo.version);
      markRead("bubble", updateInfo.version);
    }
    if (environment.id && onEnvironmentRepair) openEnvironment();
    else onSettings?.(dotUnread || bubbleUnread ? "about" : undefined);
  };

  // 点击下拉菜单以外区域 → 关闭
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuWrapRef.current && !menuWrapRef.current.contains(target)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // 点击面板/seg 按钮以外区域 → 收起抽屉
  useEffect(() => {
    if (!drawerOpen) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (drawerRef.current && drawerRef.current.contains(target)) return;
      if (segRef.current && segRef.current.contains(target)) return;
      if (isInsideOverlay(target)) return;
      setDrawerOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [drawerOpen]);

  useEffect(() => {
    if (!drawerOpen) return;
    const align = () => {
      const drawerEl = drawerRef.current;
      const btn = segRef.current?.querySelector<HTMLButtonElement>('.sb-seg-btn[aria-expanded="true"]');
      const arrow = drawerEl?.querySelector<HTMLDivElement>(".sb-drawer-arrow");
      if (!drawerEl || !btn || !arrow) return;
      const dRect = drawerEl.getBoundingClientRect();
      const bRect = btn.getBoundingClientRect();
      arrow.style.left = `${bRect.left - dRect.left + bRect.width / 2 - arrow.offsetWidth / 2}px`;
    };
    align();
    window.addEventListener("resize", align);
    return () => window.removeEventListener("resize", align);
  }, [drawerOpen, drawerTab, i18n.resolvedLanguage]);

  const mode = useThemeStore((s) => s.mode);
  const themeLabel = `${t("settings.appearance")}: ${mode === "auto" ? t("settings.followSystem") : mode === "light" ? t("ui.AppearanceTab.light") : t("ui.AppearanceTab.dark")}`;
  const toggleTheme = useCallback(() => {
    useThemeStore.getState().toggle();
  }, []);

  // 保留 tab 切换底层，供后续右侧栏文件视图迁移复用
  const _switchTab = useCallback((tab: SidebarTab) => {
    if (activeTab === tab) return;
    setActiveTab(tab);
    if (tab === "sessions") setSessionRefresh((v) => v + 1);
    else setFileRefresh((v) => v + 1);
  }, [activeTab]);

  const toggleDrawer = useCallback((tab: DrawerTab) => {
    if (drawerTab === tab && drawerOpen) {
      setDrawerOpen(false);
    } else {
      setDrawerTab(tab);
      setDrawerOpen(true);
    }
  }, [drawerTab, drawerOpen]);

  const handleFileSelect = useCallback((filePath: string, fileName: string) => {
    onFileClick?.(filePath, fileName);
    if (narrowViewport) setCollapsed(true);
  }, [onFileClick, narrowViewport]);

  const handleProjectSelect = useCallback((id: string) => {
    onSelectProject?.(id);
    if (narrowViewport) setCollapsed(true);
  }, [onSelectProject, narrowViewport]);

  const handleProjectSessionSelect = useCallback((pid: string, pPath: string, sid: string) => {
    onSelectProjectSession?.(pid, pPath, sid);
    if (narrowViewport) setCollapsed(true);
  }, [onSelectProjectSession, narrowViewport]);

  const handleShowProjectFiles = useCallback((pid: string) => {
    if (pid !== projectId) onSelectProject?.(pid);
    setActiveTab("files");
    setFileRefresh((v) => v + 1);
  }, [projectId, onSelectProject]);

  return (
    <>
      {/* 窄窗下常驻 48px 占位，侧边栏始终悬浮固定定位，避免展开/收起过渡时挤动对话页面 */}
      {narrowViewport && <div className="sidebar-overlay-spacer" aria-hidden="true" />}
      {isOverlayOpen && <div className="sidebar-overlay-scrim" aria-hidden="true" onClick={() => setCollapsed(true)} />}
      <aside className={`sidebar${narrowViewport ? " sidebar-narrow" : ""}${collapsed ? " sidebar-collapsed" : ""}${isOverlayOpen ? " sidebar-overlay" : ""}`}>
        <div className="sb-drag-strip">
          <span role="img" aria-label="Momentum" className={collapsed ? "sb-brand sb-brand-mark" : "sb-brand sb-brand-wordmark"} />
        </div>

        {/* 顶部工作区标题 + 搜索 / 项目菜单 / 收起 */}
        <div className="sb-project-area">
          <ChatViewSwitch />

          {!collapsed && (
            <button
              type="button"
              className="sb-menu-btn" aria-pressed={searchOpen}
              title={t("ui.ProjectTree.searchPlaceholder")}
              aria-label={t("ui.ProjectTree.searchPlaceholder")}
              onClick={() => {
                setActiveTab("sessions");
                setSearchOpen((v) => !v);
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="m21 21-4.3-4.3" />
              </svg>
            </button>
          )}

          <div className="sb-menu-wrap" ref={menuWrapRef}
            onBlur={event => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
            }}
            onKeyDown={event => {
              if (event.key === "Escape" && menuOpen) {
                event.preventDefault();
                setMenuOpen(false);
                menuButtonRef.current?.focus();
              }
            }}>
            <button ref={menuButtonRef} type="button" className="sb-menu-btn" aria-label={t("creation.guide.menuLabel")} aria-expanded={menuOpen} aria-haspopup="menu"
              onKeyDown={event => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                event.preventDefault();
                setMenuOpen(true);
                const first = event.key === "ArrowDown";
                requestAnimationFrame(() => menuWrapRef.current?.querySelector<HTMLButtonElement>(
                  first ? '[role="menuitem"]:first-child' : '[role="menuitem"]:last-child',
                )?.focus());
              }}
              onClick={() => setMenuOpen(!menuOpen)}>
              <ProjectMenuIcon />
            </button>
            {menuOpen && (
              <div ref={projectMenuRef} className="md-menu sb-dropdown" role="menu" onKeyDown={navigateMenu}>
                <button ref={newProjectRef} role="menuitem" className="md-menu-item sb-dropdown-item" onClick={() => { creationGuide.dismiss(); setMenuOpen(false); onNewProject?.(); }}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /><path d="M12 10v6" /><path d="M9 13h6" /></svg>
                  {t("nav.newProject")}
                </button>
                <button role="menuitem" className="md-menu-item sb-dropdown-item" onClick={() => { setMenuOpen(false); (onImportProject ?? onOpenProject)?.(); }}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" /></svg>
                  {t("ui.ProjectTree.importFolder")}
                </button>
                {onRenameProject && (
                  <button role="menuitem" className="md-menu-item sb-dropdown-item" onClick={() => { setMenuOpen(false); onRenameProject(); }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M2 11.5V5a2 2 0 0 1 2-2h3.9c.7 0 1.3.3 1.7.9l.8 1.2c.4.6 1 .9 1.7.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9.5" /><path d="M11.378 13.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z" /></svg>
                    {t("nav.renameProject")}
                  </button>
                )}
                <div className="sb-dropdown-div" />
                <button role="menuitem" className="md-menu-item sb-dropdown-item" onClick={() => { setMenuOpen(false); window.electronAPI?.window?.newWindow?.(); }}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect width="20" height="16" x="2" y="4" rx="2" /><path d="M6 8h.01" /><path d="M10 8h.01" /><path d="M14 8h.01" /></svg>
                  {t("nav.newWindow")}
                </button>
              </div>
            )}
          </div>

          <button
            type="button" className="sb-menu-btn sb-collapse-toggle"
            title={t(collapsed ? "nav.expandSidebar" : "nav.collapseSidebar")}
            aria-label={t(collapsed ? "nav.expandSidebar" : "nav.collapseSidebar")}
            aria-expanded={!collapsed} aria-controls="workspace-sidebar-body"
            onClick={() => {
              setMenuOpen(false);
              setDrawerOpen(false);
              setToolboxOpen(false);
              setCollapsed((value) => {
                const next = !value;
                if (!narrowViewport) wideCollapsedRef.current = next;
                return next;
              });
            }}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M9 5v14" />
              <path d={collapsed ? "m13 9 3 3-3 3" : "m16 9-3 3 3 3"} />
            </svg>
          </button>
        </div>

        {!mlinActive && creationGuide.active && <ProjectCreationGuide target={menuOpen ? newProjectRef : menuButtonRef} menuOpen={menuOpen} onClose={creationGuide.dismiss} />}

        <div id="workspace-sidebar-body" className="sb-body-layout" hidden={collapsed}>
          {/* 工作区快捷入口：新聊天 / Mlin */}
          <div className="sb-actions">
            <button type="button" className="sb-action" onClick={() => { onNewSession?.(); if (narrowViewport) setCollapsed(true); }}>
              <span className="sb-action-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" />
                  <path d="M8 12h8M12 8v8" />
                </svg>
              </span>
              <span className="sb-action-label">{t("nav.newChat")}</span>
            </button>
            {onOpenMlin && (
              <MlinLauncher
                name={mlinStatus?.config.name || "Mlin"}
                active={mlinActive}
                unread={mlinUnread}
                onOpenInMainWindow={() => { onOpenMlin(); if (narrowViewport) setCollapsed(true); }}
                onOpenSettings={() => onOpenMlinSettings?.()}
                onResetPrimary={() => onResetMlinPrimary?.()}
              />
            )}
            {onOpenDeliveries && <button type="button" className="sb-action" onClick={onOpenDeliveries}>
              <span aria-hidden="true" className="sb-action-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M7 8h10M7 12h10M7 16h6"/></svg></span>
              <span className="sb-action-label">{t("deliveries.title")}</span>
            </button>}
          </div>

          {activeTab === "sessions" && searchOpen && (
            <div className="sb-search-wrap">
              <input
                ref={searchInputRef}
                type="text"
                className="sb-search-input"
                placeholder={t("ui.ProjectTree.searchPlaceholder")}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setSearchOpen(false);
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="sb-search-clear"
                  aria-label={t("common.close")}
                  onClick={() => setSearchQuery("")}
                >
                  ✕
                </button>
              )}
            </div>
          )}

          {/* Content */}
          <div className="sb-content">
            <div className={activeTab === "sessions" ? "sb-session-lists flex flex-col min-h-0 flex-1" : "hidden"}>
              <ProjectTreePanel
                activeProjectId={projectId}
                activeSessionId={activeSessionId}
                searchQuery={searchQuery}
                refreshKey={(sessionRefreshKey ?? 0) + sessionRefresh}
                onSelectProject={handleProjectSelect}
                onSelectSession={handleProjectSessionSelect}
                onNewSessionInProject={(pid) => {
                  onNewSessionInProject?.(pid);
                  if (narrowViewport) setCollapsed(true);
                }}
                onShowProjectFiles={handleShowProjectFiles}
                onOpenProjectSettings={(pid) => {
                  if (pid !== projectId) handleProjectSelect(pid);
                  onSettings?.("project");
                }}
                onRenameProject={onRenameProject}
                onSessionDelete={onSessionDelete}
                onNewProject={() => onNewProject?.()}
                onImportProject={() => (onImportProject ?? onOpenProject)?.()}
              />
            </div>
            <div className={activeTab === "files" ? undefined : "hidden"}>
              <FileTreePanel
                projectPath={projectPath}
                onFileClick={handleFileSelect}
                refreshToken={fileRefresh}
              />
            </div>
          </div>

          {/* Drawer — Task / Issue / Run panels */}
          <div ref={drawerRef} inert={!drawerOpen} className={`sb-drawer ${drawerOpen ? "open" : ""} ${drawerTab === "tasks" ? "ptr-left" : drawerTab === "runs" ? "ptr-mid" : "ptr-right"}`}>
            <div className="sb-drawer-body-wrap em-glass">
              <div className="sb-drawer-body">
                {drawerTab === "tasks" && <TaskPanel onCollapse={() => setDrawerOpen(false)} />}
                {drawerTab === "issues" && <IssuePanel projectPath={projectPath} onCollapse={() => setDrawerOpen(false)} />}
                {drawerTab === "runs" && <RunPanel projectPath={projectPath} onCollapse={() => setDrawerOpen(false)} />}
              </div>
            </div>
            <div className="sb-drawer-arrow em-glass" />
          </div>
        </div>

        {/* Footer（保持 Momentum 原生底部栏） */}
        <div className="sb-foot">
          <div className="sb-foot-row" hidden={collapsed}>
            <div className="sb-seg-control" ref={segRef}>
              <SelectionIndicator value={drawerOpen ? drawerTab : ""} selector='button[aria-expanded="true"]' />
              <button className={`sb-seg-btn ${drawerTab === "tasks" && drawerOpen ? "active" : ""}`} type="button" aria-expanded={drawerOpen && drawerTab === "tasks"} onClick={() => toggleDrawer("tasks")}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 17 2 2 4-4" /><path d="m3 7 2 2 4-4" /><path d="M13 6h8" /><path d="M13 12h8" /><path d="M13 18h8" /></svg>
                <span className="sb-seg-label">{t("nav.tasks")}</span>
              </button>
              <button className={`sb-seg-btn ${drawerTab === "runs" && drawerOpen ? "active" : ""}`} type="button" aria-expanded={drawerOpen && drawerTab === "runs"} onClick={() => toggleDrawer("runs")}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polygon points="6 3 20 12 6 21 6 3" /></svg>
                <span className="sb-seg-label">{t("nav.runs")}</span>
              </button>
              <button className={`sb-seg-btn ${drawerTab === "issues" && drawerOpen ? "active" : ""}`} type="button" aria-expanded={drawerOpen && drawerTab === "issues"} onClick={() => toggleDrawer("issues")}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
                <span className="sb-seg-label">{t("nav.issues")}</span>
              </button>
            </div>
          </div>
          <div className="sb-foot-bottom">
            <div className="relative inline-flex gap-1">
              {!collapsed && environment.visible && !settingsOpen && !mobileGuide.visible && !creationGuide.active && onEnvironmentRepair && (
                <EnvironmentNotice runtime={environment.id === "windowsRuntime"} onLater={() => { environment.dismiss(); settingsButtonRef.current?.focus(); }} onRepair={openEnvironment} />
              )}
              <button ref={settingsButtonRef} type="button" aria-label={t("environment.settings")} title={t("environment.settings")} aria-haspopup="dialog"
                aria-expanded={settingsOpen} className={`sb-foot-btn ${showDot ? "has-dot" : ""}`} onClick={handleSettings}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" /></svg>
              </button>
              {!collapsed && bubbleUnread && (
                <button
                  type="button"
                  className="update-install-btn"
                  onClick={() => { window.electronAPI?.app?.installUpdate?.(); }}
                >
                  {t("nav.restartUpdate")}
                </button>
              )}
            </div>
            {!collapsed && (
              <>
                <div className="flex-1" />
                <button
                  type="button"
                  className={`sb-foot-btn ${toolboxOpen ? "bg-surface-hover" : ""}`}
                  aria-label={t("ui.ToolboxPanel.toolbox")}
                  aria-expanded={toolboxOpen}
                  title={t("ui.ToolboxPanel.toolbox")}
                  onClick={() => setToolboxOpen((v) => !v)}
                >
                  <svg width="17" height="17" viewBox="0 0 256 256" fill="currentColor"><path d="M224,64H176V56a24,24,0,0,0-24-24H104A24,24,0,0,0,80,56v8H32A16,16,0,0,0,16,80V192a16,16,0,0,0,16,16H224a16,16,0,0,0,16-16V80A16,16,0,0,0,224,64ZM96,56a8,8,0,0,1,8-8h48a8,8,0,0,1,8,8v8H96ZM224,80v32H192v-8a8,8,0,0,0-16,0v8H80v-8a8,8,0,0,0-16,0v8H32V80Zm0,112H32V128H64v8a8,8,0,0,0,16,0v-8h96v8a8,8,0,0,0,16,0v-8h32v64Z" /></svg>
                </button>
                <button type="button" className="sb-foot-btn" title={themeLabel} aria-label={themeLabel} onClick={toggleTheme}>
                  {mode === "light" ? (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="5" /><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" /></svg>
                  ) : mode === "dark" ? (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" /></svg>
                  ) : (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="9" /><text x="12" y="16" textAnchor="middle" fill="currentColor" stroke="none" style={{ fontSize: "var(--text-11)" }} fontWeight="700" fontFamily="system-ui">A</text></svg>
                  )}
                </button>
              </>
            )}
          </div>
        </div>

        {!collapsed && mobileGuide.visible && <MobileConnectionGuide onClose={mobileGuide.dismiss} onOpen={() => { mobileGuide.dismiss(); setDevicePanelOpen(false); setMobilePanelOpen(true); }} />}
        <ToolboxPanel
          open={toolboxOpen}
          onClose={() => setToolboxOpen(false)}
          onOpenMigrationPanel={() => { setMobilePanelOpen(false); setDevicePanelOpen(true); }}
          onOpenMobilePanel={() => { mobileGuide.dismiss(); setDevicePanelOpen(false); setMobilePanelOpen(true); }}
        />
        <DevicePanel open={devicePanelOpen} onClose={() => setDevicePanelOpen(false)} />
        <MobileTerminalPanel open={mobilePanelOpen} onClose={() => setMobilePanelOpen(false)} />
      </aside>
    </>
  );
}
