import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "../lib/i18n";
import "./settings/settings-layout.css";
import { useSettingsStore } from "../stores/settings-store";
import { readVersion, markRead } from "../lib/update-notice";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { Modal } from "./ui/Modal";
import { SelectionIndicator } from "./ui/SelectionIndicator";
import { Workbench } from "./settings/Workbench";
import { DataTab, GeneralTab, MaintenanceTab } from "./settings/GeneralTab";
import { ProjectSettingsPage } from "./settings/ProjectSettingsPage";
import { AppearanceTab } from "./settings/AppearanceTab";
import { PluginsTab } from "./settings/PluginsTab";
import { AgentTab } from "./settings/AgentTab";
import { MemoryTab } from "./settings/MemoryTab";
import { CapabilitiesTab, ConversationTab, ProvidersTab } from "./settings/ProvidersTab";
import { AboutTab } from "./settings/AboutTab";
import { useDiscardChanges } from "./settings/useDiscardChanges";

const GROUPS = [
  { label: "settings.navigation.preferences", pages: ["general", "appearance"] },
  { label: "settings.navigation.workspace", pages: ["project", "runs", "files"] },
  { label: "settings.navigation.ai", pages: ["providers", "conversation", "agent", "memory", "capabilities", "plugins"] },
  { label: "settings.navigation.system", pages: ["maintenance", "data", "about"] },
] as const;

export type SettingsTab = (typeof GROUPS)[number]["pages"][number];

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  initialTab?: SettingsTab;
  environmentTarget?: string;
  projectId?: string;
  projectPath?: string;
  onProjectNameChanged?: (id: string, name: string) => void;
  onDeleteProject?: (projectId: string) => void;
  /** 新建项目（列表页的「添加项目」） */
  onAddProject?: () => void;
  /** 重新定位项目目录（目录丢失时） */
  onRelocateProject?: (projectId: string) => void;
}

export function SettingsDialog({ open, ...props }: SettingsDialogProps): JSX.Element | null {
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let receivedStatus = false;
    const app = window.electronAPI?.app;
    const off = app?.onUpdateStatus?.((data) => {
      if (["available", "downloading", "downloaded"].includes(data.status)) {
        receivedStatus = true;
        setUpdateVersion(data.version ?? null);
      } else if (data.status === "no-update" || data.status === "error") {
        receivedStatus = true;
        setUpdateVersion(null);
      }
    });
    app?.hasUpdate?.().then(({ hasUpdate, version }) => {
      if (active && !receivedStatus && hasUpdate && version) setUpdateVersion(version);
    }).catch(() => {});
    return () => { active = false; off?.(); };
  }, []);

  return open ? <SettingsPanel {...props} updateVersion={updateVersion} /> : null;
}

function SettingsPanel({
  onClose,
  initialTab,
  projectId,
  projectPath,
  onProjectNameChanged,
  onDeleteProject,
  onAddProject,
  onRelocateProject,
  environmentTarget,
  updateVersion,
}: Omit<SettingsDialogProps, "open"> & {
  updateVersion: string | null;
}): JSX.Element {
  const { t } = useTranslation();
  const titleId = useId();
  const pageId = useId();
  const [{ activeTab, hasNavigated }, setPage] = useState<{ activeTab: SettingsTab; hasNavigated: boolean }>({
    activeTab: initialTab ?? (environmentTarget ? "maintenance" : "general"),
    hasNavigated: false,
  });
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [roleFooter, setRoleFooter] = useState<HTMLDivElement | null>(null);
  const loadFromElectron = useSettingsStore(state => state.loadFromElectron);
  const confirmDiscard = useDiscardChanges(dirty);

  useEffect(() => { void loadFromElectron(); }, [loadFromElectron]);
  useEffect(() => {
    if (activeTab === "about" && updateVersion) markRead("tab", updateVersion);
  }, [activeTab, updateVersion]);

  const aboutDot = activeTab !== "about" && updateVersion != null && updateVersion !== readVersion("tab");
  const navigation = useRef<HTMLElement>(null);
  useEffect(() => {
    navigation.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest" });
  }, [activeTab]);
  const pageLabel = (page: SettingsTab) => page === "runs" ? t("desk.runs") : page === "files" ? t("desk.files") : t(`settings.navigation.${page}`);
  const selectPage = async (page: SettingsTab) => {
    if (page === activeTab || saving || !(await confirmDiscard())) return;
    setDirty(false);
    setPage({ activeTab: page, hasNavigated: true });
  };
  const requestClose = async () => {
    if (saving || !(await confirmDiscard())) return;
    const field = document.activeElement;
    if (field instanceof HTMLInputElement && field.hasAttribute("data-save-on-blur")) field.blur();
    onClose();
  };

  const pages: Record<SettingsTab, () => JSX.Element> = {
    project: () => (
      <ProjectSettingsPage
        projectId={projectId}
        onProjectNameChanged={onProjectNameChanged}
        onProjectDeleted={onDeleteProject}
        onRelocateProject={onRelocateProject}
        onAddProject={onAddProject}
        onRequestClose={() => void requestClose()}
      />
    ),
    runs: () => <Workbench page="runs" />,
    files: () => <Workbench page="files" />,
    data: () => <DataTab />,
    capabilities: () => <CapabilitiesTab />,
    general: () => <GeneralTab />,
    appearance: () => <AppearanceTab />,
    providers: () => <ProvidersTab onSavingChange={setSaving} onDirtyChange={setDirty} />,
    conversation: () => <ConversationTab />,
    agent: () => <AgentTab onSavingChange={setSaving} onDirtyChange={setDirty} roleFooter={roleFooter} confirmDiscard={confirmDiscard} />,
    memory: () => <MemoryTab />,
    plugins: () => <PluginsTab projectPath={projectPath} />,
    maintenance: () => <MaintenanceTab environmentTarget={environmentTarget} />,
    about: () => <AboutTab />,
  };

  return (
    <Modal onClose={() => void requestClose()} overlayClose={false} overlayClassName="settings-overlay-v3">
      <div className="settings-panel-v3" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="settings-header">
          <h1 id={titleId}>{t("environment.settings")}</h1>
          <select className="settings-page-select em-input" aria-label={t("settings.navigation.choosePage")} value={activeTab}
            disabled={saving} onChange={event => void selectPage(event.target.value as SettingsTab)}>
            {GROUPS.map(group => (
              <optgroup key={group.label} label={t(group.label)}>
                {group.pages.map(page => <option key={page} value={page}>{pageLabel(page)}{page === "about" && aboutDot ? ` · ${t("settings.navigation.updateAvailable")}` : ""}</option>)}
              </optgroup>
            ))}
          </select>
          <DialogCloseButton disabled={saving} onClick={() => void requestClose()} />
        </header>
        <nav ref={navigation} className="settings-navigation" aria-label={t("environment.settings")}>
          <SelectionIndicator value={activeTab} selector='button[aria-current="page"]' className="settings-nav-indicator" />
          {GROUPS.map(group => {
            const labelId = `${titleId}-${group.pages[0]}`;
            return (
              <div key={group.label} className="settings-navigation-group" role="group" aria-labelledby={labelId}>
                <div className="settings-navigation-label" id={labelId}>{t(group.label)}</div>
                {group.pages.map(page => (
                  <button key={page} type="button" className="settings-nav-button" aria-current={page === activeTab ? "page" : undefined}
                    disabled={saving} onClick={() => void selectPage(page)}>
                    {pageLabel(page)}
                    {page === "about" && aboutDot && <span className="tab-update-dot" role="img" aria-label={t("settings.navigation.updateAvailable")} />}
                  </button>
                ))}
              </div>
            );
          })}
        </nav>
        <section className="settings-content" aria-labelledby={pageId}>
          <h2 className="settings-page-heading" id={pageId}>{pageLabel(activeTab)}</h2>
          <div className={`settings-body settings-page-body${hasNavigated ? " settings-page-enter" : ""}`} key={activeTab}>
            {pages[activeTab]()}
          </div>
          <div className="settings-footer" ref={setRoleFooter} />
        </section>
      </div>
    </Modal>
  );
}
