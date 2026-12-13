import { useCallback, useState } from "react";
import { uiText, useUiLocale } from "../../lib/i18n";
import { ProjectListPanel, type ListedProject } from "./ProjectListPanel";
import { ProjectSettingsTab } from "./ProjectSettingsTab";
import { toast } from "../ui/Toast";

interface ProjectSettingsPageProps {
  /** 当前打开的项目（列表高亮；也是默认进入详情的目标） */
  projectId?: string;
  onProjectNameChanged?: (id: string, name: string) => void;
  /** 删除完成后的父级跳转（当前项目被删时需要换项目） */
  onProjectDeleted?: (projectId: string) => void;
  /** 重新定位项目目录（由主页面处理对话框与刷新） */
  onRelocateProject?: (projectId: string) => void;
  onAddProject?: () => void;
  onRequestClose?: () => void;
}

/**
 * 设置 → 项目。
 *
 * 两级结构：先列出全部已登记项目（可搜索、添加、删除），
 * 点击某个项目才进入它的详细设置（目录、自定义项、危险操作）。
 */
export function ProjectSettingsPage({
  projectId,
  onProjectNameChanged,
  onProjectDeleted,
  onRelocateProject,
  onAddProject,
  onRequestClose,
}: ProjectSettingsPageProps): JSX.Element {
  useUiLocale();
  const [selected, setSelected] = useState<ListedProject | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const handleRelocate = useCallback((id: string) => {
    if (!onRelocateProject) {
      toast(uiText("ui.ProjectPage.relocateProject"));
      return;
    }
    onRelocateProject(id);
    // 定位对话框由主页面处理；回到列表时重拉一次，避免显示旧路径
    setRefreshToken((value) => value + 1);
  }, [onRelocateProject]);

  if (selected) {
    return (
      <div className="space-y-2">
        <button
          type="button"
          className="ps-link-btn flex items-center gap-1"
          onClick={() => setSelected(null)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          {uiText("ui.ProjectsOverview.backToList")}
        </button>
        <ProjectSettingsTab
          key={selected.id}
          projectId={selected.id}
          projectName={selected.name}
          projectPath={selected.path}
          onProjectNameChanged={(id,name) => {
            setSelected(current => current?.id === id ? {...current,name} : current);
            setRefreshToken(value => value+1);
            onProjectNameChanged?.(id,name);
          }}
          onDeleteProject={(id) => {
            setSelected(null);
            setRefreshToken((value) => value + 1);
            onProjectDeleted?.(id);
          }}
          onRequestClose={onRequestClose}
        />
      </div>
    );
  }

  return (
    <ProjectListPanel
      currentProjectId={projectId}
      onSelectProject={setSelected}
      onAddProject={onAddProject}
      onRelocateProject={handleRelocate}
      onDeletedProject={(id) => {
        setRefreshToken((value) => value + 1);
        onProjectDeleted?.(id);
      }}
      refreshToken={refreshToken}
    />
  );
}
