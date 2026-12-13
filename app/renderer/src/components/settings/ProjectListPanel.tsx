import { useCallback, useEffect, useMemo, useState } from "react";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { ContextMenu, type ContextMenuData } from "../ContextMenu";
import { confirmDialog } from "../ui/ConfirmDialog";
import { toast } from "../ui/Toast";

export interface ListedProject {
  id: string;
  name: string;
  path: string;
  exists?: boolean;
}

interface ProjectListPanelProps {
  /** 当前打开的项目 id（列表里高亮） */
  currentProjectId?: string;
  onSelectProject: (project: ListedProject) => void;
  onAddProject?: () => void;
  onRelocateProject: (id: string) => void;
  /** 删除完成后的父级处理（例如当前项目被删时跳转） */
  onDeletedProject?: (id: string) => void;
  /** 变化时重拉列表（例如重新定位后路径已变） */
  refreshToken?: number;
}

/** 项目名首字：中文取首字、西文取首字母（大写），作为列表徽标 */
function badgeLabel(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  return Array.from(trimmed)[0]!.toUpperCase();
}

/**
 * 设置 → 项目：全部已登记项目的列表。
 * 点击某个项目才进入它的设置详情（目录、自定义项、危险操作），与上游 EasyMint 的项目页一致。
 */
export function ProjectListPanel({
  currentProjectId,
  onSelectProject,
  onAddProject,
  onRelocateProject,
  onDeletedProject,
  refreshToken,
}: ProjectListPanelProps): JSX.Element {
  useUiLocale();
  const [projects, setProjects] = useState<ListedProject[] | null>(null);
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<ContextMenuData | null>(null);

  const reload = useCallback(() => {
    let current = true;
    window.electronAPI.project.list()
      .then((list) => { if (current) setProjects(list); })
      .catch((error: unknown) => {
        if (!current) return;
        setProjects([]);
        toast(appText(error instanceof Error ? error.message : String(error)));
      });
    return () => { current = false; };
  }, []);

  useEffect(() => reload(), [reload, refreshToken]);

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!projects) return [];
    if (!keyword) return projects;
    return projects.filter((p) =>
      p.name.toLowerCase().includes(keyword) || p.path.toLowerCase().includes(keyword),
    );
  }, [projects, query]);

  /** 删除：先确认（项目文件夹会进回收站），成功后从本地列表移除并告知父级 */
  const removeProject = async (project: ListedProject) => {
    const ok = await confirmDialog({
      title: uiText("ui.ProjectTree.deleteProject"),
      message: uiText("ui.ProjectTree.confirmDeleteProject", { name: project.name }),
      confirmText: uiText("ui.AgentTemplateSettings.delete"),
      danger: true,
    });
    if (!ok) return;
    try {
      await window.electronAPI.project.delete(project.id);
      setProjects((prev) => prev?.filter((item) => item.id !== project.id) ?? prev);
      onDeletedProject?.(project.id);
    } catch (error) {
      toast(appText(error instanceof Error ? error.message : String(error)));
    }
  };

  const openMenu = (project: ListedProject, button: HTMLElement) => {
    const rect = button.getBoundingClientRect();
    setMenu({
      x: rect.right - 160,
      y: rect.bottom + 4,
      items: [
        ...(project.exists === false
          ? [{ label: uiText("ui.ProjectPage.relocateProject"), onClick: () => onRelocateProject(project.id) }]
          : [{
              label: uiText("ui.ProjectSettings.openFolder"),
              onClick: () => {
                void window.electronAPI.shell.revealInFolder(project.path).catch((error: unknown) => {
                  toast(appText(error instanceof Error ? error.message : String(error)));
                });
              },
            }]),
        { label: uiText("ui.ProjectTree.deleteProject"), onClick: () => void removeProject(project) },
      ],
    });
  };

  return (
    <div className="ps-root">
      <div className="ps-header flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="ps-project-title">{uiText("ui.ProjectsOverview.title")}</h3>
          <p className="ps-subtitle">{uiText("ui.ProjectsOverview.subtitle")}</p>
        </div>
        {onAddProject && (
          <button
            type="button"
            className="settings-action btn-accent flex shrink-0 items-center gap-1"
            onClick={onAddProject}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className="h-3.5 w-3.5" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            {uiText("ui.ProjectsOverview.addProject")}
          </button>
        )}
      </div>

      <div className="relative">
        <svg
          viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          type="search"
          className="w-full rounded-[var(--radius-lg)] border border-border bg-surface-alt py-2 pl-9 pr-3 text-sm text-text-primary placeholder:text-text-muted focus:outline-none"
          placeholder={uiText("ui.ProjectsOverview.searchPlaceholder")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <div className="ps-list-card">
        {projects === null ? (
          <div className="ps-list-empty">{uiText("ui.MobileWebTab.loading")}</div>
        ) : visible.length === 0 ? (
          <div className="ps-list-empty">
            {uiText(projects.length === 0 ? "ui.ProjectPage.noProjects" : "ui.ProjectsOverview.noMatch")}
          </div>
        ) : (
          visible.map((project) => (
            <div key={project.id} className="ps-item-row">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
                onClick={() => onSelectProject(project)}
              >
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-surface-alt text-xs font-medium text-text-secondary"
                >
                  {badgeLabel(project.name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className={`truncate text-sm font-medium ${project.id === currentProjectId ? "text-accent" : "text-text-primary"}`}>
                      {project.name}
                    </span>
                    {project.exists === false && (
                      <span className="shrink-0 text-[length:var(--text-2xs)] text-text-secondary">
                        {uiText("ui.ProjectPage.directoryDeleted2")}
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-[length:var(--text-2xs)] text-text-muted" title={project.path}>
                    {project.path}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="ps-icon-btn"
                aria-label={uiText("ui.ProjectsOverview.moreActions", { v0: project.name })}
                title={uiText("ui.ProjectsOverview.moreActions", { v0: project.name })}
                onClick={(event) => openMenu(project, event.currentTarget)}
              >
                <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4" aria-hidden="true">
                  <circle cx="5" cy="12" r="1.6" />
                  <circle cx="12" cy="12" r="1.6" />
                  <circle cx="19" cy="12" r="1.6" />
                </svg>
              </button>
            </div>
          ))
        )}
      </div>

      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}
