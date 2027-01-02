import { RoundedIcon, themeIconNames } from "./ui/RoundedIcon";
import { navigateMenu, useAnchoredPanel } from "./ui/menu";
import { useTranslation } from "react-i18next";
import "../lib/i18n";
import { useState, useCallback, useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  clampSidebarWidth,
  readSidebarWidth,
  writeSidebarWidth,
} from "./sidebar-width";
import { ProjectTreePanel } from "./ProjectTreePanel";
import { ToolboxPanel } from "./toolbox/ToolboxPanel";
import { DevicePanel } from "./device/DevicePanel";
import { MobileTerminalPanel } from "./device/MobileTerminalPanel";
import { MobileConnectionGuide, useMobileConnectionGuide } from "./device/MobileConnectionGuide";
import { ProjectCreationGuide, useProjectCreationGuide } from "./new-project/ProjectCreationGuide";
import { useThemeStore } from "../stores/theme-store";
import { readVersion, markRead } from "../lib/update-notice";
import { useAppUpdate } from "../lib/use-app-update";
import { ProjectMenuIcon } from "./ui/ProjectMenuIcon";
import { MlinLauncher } from "./MlinLauncher";
import { useSquadPending } from "./squad/state";
import { EnvironmentNotice, useEnvironmentNotice } from "./env/EnvironmentNotice";
import type { SettingsTab } from "./SettingsDialog";
import type { MlinStatus } from "@shared/mlin";

interface SidebarProps {
  projectId: string;
  mlinStatus?: MlinStatus | null;
  mlinActive?: boolean;
  squadActive?: boolean;
  onOpenSquad?: () => void;
  onOpenMlin?: () => void;
  onOpenMlinSettings?: () => void;
  onResetMlinPrimary?: () => void;
  activeSessionId?: string;
  sessionRefreshKey?: number;
  /** 侧栏「新聊天」：新建一个空会话标签页 */
  onNewSession?: () => void;
  /** Mlin 未读消息数（0 不显示徽标） */
  mlinUnread?: number;
  onSelectProject?: (projectId: string) => void;
  onSelectProjectSession?: (projectId: string, projectPath: string, sessionId: string) => void;
  onNewSessionInProject?: (projectId: string) => void;
  onShowFiles?: (projectId: string) => void;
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
  projectId, squadActive, onOpenSquad,
  mlinStatus, mlinActive = false, onOpenMlin, onOpenMlinSettings, onResetMlinPrimary,
  activeSessionId, sessionRefreshKey,
  onNewSession, mlinUnread = 0,
  onSelectProject, onSelectProjectSession, onNewSessionInProject,
  onShowFiles, onNewProject, onOpenProject, onImportProject, onRenameProject,
  onSettings, settingsOpen, onEnvironmentRepair,
}: SidebarProps): JSX.Element {
  const { t } = useTranslation();
  const squadPending = useSquadPending();
  const [narrowViewport, setNarrowViewport] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 780px)").matches,
  );
  // 宽屏下用户显式选择的收起偏好；切回宽屏时按此恢复
  const wideCollapsedRef = useRef(false);
  const [collapsed, setCollapsed] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 780px)").matches,
  );
  const [sidebarWidth, setSidebarWidth] = useState<number | undefined>(() => readSidebarWidth());
  const [resizing, setResizing] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const dragOffsetRef = useRef(0);
  const isOverlayOpen = narrowViewport && !collapsed;

  // 拖动结束后持久化用户偏好宽度；窗口变窄时仅由 CSS 临时收窄，不覆盖持久化偏好
  useEffect(() => {
    if (resizing) return;
    writeSidebarWidth(sidebarWidth);
  }, [sidebarWidth, resizing]);

  useEffect(() => {
    if (collapsed || narrowViewport) setResizing(false);
  }, [collapsed, narrowViewport]);

  // 窄窗（<= 780px）自动折叠侧边栏，拉宽后自动恢复宽屏态，让半屏/小窗拥有充裕的对话宽度
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 780px)");
    const onChange = (e: MediaQueryListEvent) => {
      setNarrowViewport(e.matches);
      if (e.matches) {
        setMenuOpen(false);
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
      if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229) setCollapsed(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOverlayOpen]);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toolboxOpen, setToolboxOpen] = useState(false);
  const [devicePanelOpen, setDevicePanelOpen] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);

  const menuWrapRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  useAnchoredPanel(menuOpen, menuButtonRef, projectMenuRef, collapsed ? "start" : "end");
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const newProjectRef = useRef<HTMLButtonElement>(null);
  const creationGuide = useProjectCreationGuide(projectId);
  const mobileGuide = useMobileConnectionGuide(collapsed || creationGuide.active || toolboxOpen || devicePanelOpen || mobilePanelOpen || menuOpen);

  useLayoutEffect(() => {
    if (searchOpen) searchInputRef.current?.focus({ preventScroll: true });
    else setSearchQuery("");
  }, [searchOpen]);

  const { offer } = useAppUpdate();
  const updateInfo = offer && { version: offer.release.version, downloaded: offer.status === "downloaded" };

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

  const mode = useThemeStore((s) => s.mode);
  const themeLabel = `${t("settings.appearance")}: ${mode === "auto" ? t("settings.followSystem") : mode === "light" ? t("ui.AppearanceTab.light") : t("ui.AppearanceTab.dark")}`;
  const toggleTheme = useCallback(() => {
    useThemeStore.getState().toggle();
  }, []);

  const handleProjectSelect = useCallback((id: string) => {
    onSelectProject?.(id);
    if (narrowViewport) setCollapsed(true);
  }, [onSelectProject, narrowViewport]);

  const handleProjectSessionSelect = useCallback((pid: string, pPath: string, sid: string) => {
    onSelectProjectSession?.(pid, pPath, sid);
    if (narrowViewport) setCollapsed(true);
  }, [onSelectProjectSession, narrowViewport]);

  const handleShowProjectFiles = useCallback((pid: string) => {
    onShowFiles?.(pid);
    if (narrowViewport) setCollapsed(true);
  }, [onShowFiles, narrowViewport]);

  return (
    <>
      {/* 窄窗下常驻 48px 占位，侧边栏始终悬浮固定定位，避免展开/收起过渡时挤动对话页面 */}
      {narrowViewport && <div className="sidebar-overlay-spacer" aria-hidden="true" />}
      {narrowViewport && <div className="sidebar-overlay-scrim" aria-hidden="true" inert={!isOverlayOpen} onClick={() => setCollapsed(true)} />}
      <aside
        ref={sidebarRef}
        className={`sidebar${narrowViewport ? " sidebar-narrow" : ""}${collapsed ? " sidebar-collapsed" : ""}${isOverlayOpen ? " sidebar-overlay" : ""}`}
        data-resizing={resizing || undefined}
        style={sidebarWidth !== undefined ? ({ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties) : undefined}
      >
        <div className="sb-drag-strip">
          <span role="img" aria-label="Momentum" className="sb-brand sb-brand-wordmark" />
          <span aria-hidden="true" className="sb-brand sb-brand-mark" />
        </div>

        {/* 顶部工作区标题 + 搜索 / 项目菜单 / 收起 */}
        <div className="sb-project-area">
          {!collapsed && (
            <button
              type="button"
              className="sb-menu-btn" aria-pressed={searchOpen}
              title={t("ui.ProjectTree.searchPlaceholder")}
              aria-label={t("ui.ProjectTree.searchPlaceholder")}
              onClick={() => {
                setSearchOpen((v) => !v);
              }}
            >
              <RoundedIcon name="search" />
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
                  <RoundedIcon name="folderAdd" />
                  {t("nav.newProject")}
                </button>
                <button role="menuitem" className="md-menu-item sb-dropdown-item" onClick={() => { setMenuOpen(false); (onImportProject ?? onOpenProject)?.(); }}>
                  <RoundedIcon name="folderImport" />
                  {t("ui.ProjectTree.importFolder")}
                </button>
                {onRenameProject && (
                  <button role="menuitem" className="md-menu-item sb-dropdown-item" onClick={() => { setMenuOpen(false); onRenameProject(); }}>
                    <RoundedIcon name="edit" />
                    {t("nav.renameProject")}
                  </button>
                )}
                <div className="sb-dropdown-div" />
                <button role="menuitem" className="md-menu-item sb-dropdown-item" onClick={() => { setMenuOpen(false); window.electronAPI?.window?.newWindow?.(); }}>
                  <RoundedIcon name="window" />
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
              setToolboxOpen(false);
              setCollapsed((value) => {
                const next = !value;
                if (!narrowViewport) wideCollapsedRef.current = next;
                return next;
              });
            }}
          >
            <RoundedIcon name={collapsed ? "expandSidebar" : "collapseSidebar"} size={17} />
          </button>
        </div>

        {!mlinActive && !squadActive && creationGuide.active && <ProjectCreationGuide target={menuOpen ? newProjectRef : menuButtonRef} menuOpen={menuOpen} onClose={creationGuide.dismiss} />}

        <div id="workspace-sidebar-body" className="sb-body-layout" inert={collapsed} aria-hidden={collapsed}>
          {/* 工作区快捷入口：新聊天 / Mlin / Squad */}
          <div className="sb-actions">
            <button type="button" className="sb-action" onClick={() => { onNewSession?.(); if (narrowViewport) setCollapsed(true); }}>
              <span className="sb-action-icon" aria-hidden="true">
                <RoundedIcon name="newChat" size={18} />
              </span>
              <span className="sb-action-label">{t("nav.newChat")}</span>
            </button>
            {onOpenMlin && (
              <MlinLauncher
                name={mlinStatus?.config.name || "Mlin"}
                active={mlinActive}
                unread={mlinUnread}
                onOpenSettings={onOpenMlinSettings}
                onResetPrimary={onResetMlinPrimary}
                onOpenInMainWindow={() => { onOpenMlin(); if (narrowViewport) setCollapsed(true); }}
              />
            )}
            {onOpenSquad && <button type="button" className="sb-action" aria-current={squadActive ? "page" : undefined}
              onClick={() => { onOpenSquad(); if (narrowViewport) setCollapsed(true); }}>
              <span className="sb-action-icon"><RoundedIcon name="squad" size={19} /></span>
              <span className="sb-action-label">Squad</span>
              <span className="sb-squad-beta">beta</span>
              {squadPending > 0 && <span className="sq-count" title={t("squad.onlyPending")}>{squadPending}</span>}
            </button>}
          </div>

          {searchOpen && (
            <div className="sb-search-wrap">
              <input
                ref={searchInputRef}
                type="text"
                className="sb-search-input"
                placeholder={t("ui.ProjectTree.searchPlaceholder")}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    setSearchOpen(false);
                  }
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="sb-search-clear"
                  aria-label={t("common.close")}
                  onClick={() => setSearchQuery("")}
                >
                  <RoundedIcon name="close" size={13} />
                </button>
              )}
            </div>
          )}

          {/* Content */}
          <div className="sb-content">
            <div className="sb-session-lists flex flex-col min-h-0 flex-1">
              <ProjectTreePanel
                activeProjectId={projectId}
                activeSessionId={activeSessionId}
                suppressSelectionHighlight={mlinActive || squadActive}
                searchQuery={searchQuery}
                refreshKey={sessionRefreshKey ?? 0}
                onSelectProject={handleProjectSelect}
                onSelectSession={handleProjectSessionSelect}
                onDelegate={() => { if (narrowViewport) setCollapsed(true); }}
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
                onNewProject={() => onNewProject?.()}
                onImportProject={() => (onImportProject ?? onOpenProject)?.()}
              />
            </div>
          </div>
        </div>

        {/* Footer（保持 Momentum 原生底部栏） */}
        <div className="sb-foot">
          {!collapsed && mobileGuide.visible && <MobileConnectionGuide onClose={mobileGuide.dismiss} onOpen={() => { mobileGuide.dismiss(); setDevicePanelOpen(false); setMobilePanelOpen(true); }} />}
          {!collapsed && environment.visible && !settingsOpen && !mobileGuide.visible && !creationGuide.active && onEnvironmentRepair && (
            <EnvironmentNotice runtime={environment.id === "windowsRuntime"} onLater={() => { environment.dismiss(); settingsButtonRef.current?.focus(); }} onRepair={openEnvironment} />
          )}
          <div className="sb-foot-bottom">
            <div className="relative inline-flex gap-1">
              <button ref={settingsButtonRef} type="button" aria-label={t("environment.settings")} title={t("environment.settings")} aria-haspopup="dialog"
                aria-expanded={settingsOpen} className={`sb-foot-btn ${showDot ? "has-dot" : ""}`} onClick={handleSettings}>
                <RoundedIcon name="settings" size={17} />
              </button>
              {!collapsed && bubbleUnread && (
                <button
                  type="button"
                  className="update-install-btn"
                  onClick={() => { void window.electronAPI?.app?.checkUpdate?.().catch(() => {}); }}
                >
                  {t("about.viewUpdate")}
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
                  <RoundedIcon name="toolbox" size={17} />
                </button>
                <button type="button" className="sb-foot-btn" title={themeLabel} aria-label={themeLabel} onClick={toggleTheme}>
                  <RoundedIcon name={themeIconNames[mode]} size={17} />
                </button>
              </>
            )}
          </div>
        </div>

        <ToolboxPanel
          open={toolboxOpen}
          onClose={() => setToolboxOpen(false)}
          onOpenMigrationPanel={() => { setMobilePanelOpen(false); setDevicePanelOpen(true); }}
          onOpenMobilePanel={() => { mobileGuide.dismiss(); setDevicePanelOpen(false); setMobilePanelOpen(true); }}
        />
        <DevicePanel open={devicePanelOpen} onClose={() => setDevicePanelOpen(false)} />
        <MobileTerminalPanel open={mobilePanelOpen} onClose={() => setMobilePanelOpen(false)} />
        {!collapsed && !narrowViewport && (
          <div
            className="sidebar-resize"
            role="separator"
            aria-orientation="vertical"
            tabIndex={0}
            aria-label={t("nav.resizeSidebar")}
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={SIDEBAR_MAX_WIDTH}
            aria-valuenow={Math.round(sidebarRef.current?.clientWidth || sidebarWidth || SIDEBAR_DEFAULT_WIDTH)}
            onDoubleClick={() => setSidebarWidth(undefined)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              const currentWidth = sidebarRef.current?.clientWidth ?? sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH;
              const delta = e.key === "ArrowRight" ? 24 : -24;
              setSidebarWidth(clampSidebarWidth(currentWidth + delta, window.innerWidth));
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              const rect = sidebarRef.current?.getBoundingClientRect();
              dragOffsetRef.current = (rect?.right ?? e.clientX) - e.clientX;
              e.currentTarget.setPointerCapture(e.pointerId);
              setResizing(true);
            }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const left = sidebarRef.current?.getBoundingClientRect().left ?? 0;
              setSidebarWidth(clampSidebarWidth(e.clientX + dragOffsetRef.current - left, window.innerWidth));
            }}
            onLostPointerCapture={() => setResizing(false)}
          />
        )}
      </aside>
    </>
  );
}
