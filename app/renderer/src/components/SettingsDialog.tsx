import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import "../lib/i18n";
import "./settings/settings-layout.css";
import { useSettingsStore } from "../stores/settings-store";
import { readVersion, markRead } from "../lib/update-notice";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { Modal } from "./ui/Modal";
import { SelectionIndicator } from "./ui/SelectionIndicator";
import { GeneralTab, MaintenanceTab } from "./settings/GeneralTab";
import { AppearanceTab } from "./settings/AppearanceTab";
import { PluginsTab } from "./settings/PluginsTab";
import { AgentTab } from "./settings/AgentTab";
import { MemoryTab } from "./settings/MemoryTab";
import { ConversationTab, ProvidersTab } from "./settings/ProvidersTab";
import { AboutTab } from "./settings/AboutTab";
import { useDiscardChanges } from "./settings/useDiscardChanges";

const GROUPS = [
  { label: "settings.navigation.preferences", pages: ["general", "appearance"] },
  { label: "settings.navigation.ai", pages: ["providers", "conversation", "agent", "memory"] },
  { label: "settings.navigation.system", pages: ["plugins", "maintenance", "about"] },
] as const;

export type SettingsTab = (typeof GROUPS)[number]["pages"][number];
const PAGE_ORDER: readonly SettingsTab[] = GROUPS.flatMap(group => [...group.pages]);

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  initialTab?: SettingsTab;
  environmentTarget?: string;
  projectPath?: string;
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

function SettingsPanel({ onClose, initialTab, projectPath, environmentTarget, updateVersion }: Omit<SettingsDialogProps, "open"> & {
  updateVersion: string | null;
}): JSX.Element {
  const { t } = useTranslation();
  const titleId = useId();
  const pageId = useId();
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab ?? (environmentTarget ? "maintenance" : "general"));
  const [navDirection, setNavDirection] = useState<"none" | "forward" | "backward">("none");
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
  const pageLabel = (page: SettingsTab) => t(`settings.navigation.${page}`);
  const selectPage = async (page: SettingsTab) => {
    if (page === activeTab || saving || !(await confirmDiscard())) return;
    setDirty(false);
    setNavDirection(PAGE_ORDER.indexOf(page) > PAGE_ORDER.indexOf(activeTab) ? "forward" : "backward");
    setActiveTab(page);
  };
  const requestClose = async () => {
    if (saving || !(await confirmDiscard())) return;
    const field = document.activeElement;
    if (field instanceof HTMLInputElement && field.hasAttribute("data-save-on-blur")) field.blur();
    onClose();
  };

  const pages: Record<SettingsTab, () => JSX.Element> = {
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
        <nav className="settings-navigation" aria-label={t("environment.settings")}>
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
          <div className="settings-body settings-page-body" key={activeTab} data-nav-direction={navDirection}>
            {pages[activeTab]()}
          </div>
          <div className="settings-footer" ref={setRoleFooter} />
        </section>
      </div>
    </Modal>
  );
}
