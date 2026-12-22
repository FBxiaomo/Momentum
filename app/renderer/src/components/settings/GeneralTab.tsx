import { IS_LITE } from "@shared/edition";
import { LiteWindowsTools } from "../LiteWindowsTools";
import { useTranslation } from "react-i18next";
import "../../lib/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { useSettingsStore } from "../../stores/settings-store";
import { EnvPanel } from "../env/EnvPanel";
import { PiImportSection } from "./PiImport";
import { LanguageSelector } from "./LanguageSelector";
import { confirmDialog } from "../ui/ConfirmDialog";

// ── Cache Management ──────────────────────────────────────────────────────────

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function CacheManagementSection(): JSX.Element {
  const { t } = useTranslation();
  const [clearing, setClearing] = useState(false);
  const [updateSize, setUpdateSize] = useState<number | null>(null);
  const [uploadSize, setUploadSize] = useState<number | null>(null);
  const [error, setError] = useState("");
  const pending = useRef(false);

  useEffect(() => {
    let active = true;
    const app = window.electronAPI?.app;
    app?.updateCacheSize?.().then(size => { if (active) setUpdateSize(size); }).catch(() => { if (active) setUpdateSize(-1); });
    window.electronAPI?.upload?.stats?.().then(stats => { if (active) setUploadSize(stats.totalSize); }).catch(() => { if (active) setUploadSize(-1); });
    return () => { active = false; };
  }, []);

  const handleClear = async () => {
    if (pending.current || !updateSize || updateSize < 0) return;
    pending.current = true;
    try {
      const confirmed = await confirmDialog({
        title: t("settings.maintenance.clearInstaller"),
        message: t("settings.maintenance.clearInstallerHint", { size: formatMB(updateSize) }),
        confirmText: t("settings.maintenance.clearInstaller"),
        danger: true,
      });
      if (!confirmed) return;
      setClearing(true);
      setError("");
      const result = await window.electronAPI.app.clearUpdateCache();
      if (result.errors.length) setError(t("settings.maintenance.clearFailed"));
      setUpdateSize(await window.electronAPI.app.updateCacheSize());
    } catch {
      setError(t("settings.maintenance.clearFailed"));
    } finally {
      setClearing(false);
      pending.current = false;
    }
  };
  const sizeText = (size: number | null) => size === null ? t("settings.scanning")
    : size < 0 ? t("settings.maintenance.scanFailed")
    : size === 0 ? t("settings.noCache")
    : formatMB(size);

  return (
    <section>
      <h3 className="settings-row-label">{t("settings.cache")}</h3>
      <div>

        <div className="settings-row">
          <div>
            <h4 className="text-xs font-medium text-text-primary">{t("settings.installerCache")}</h4>
            <p className="settings-row-description" role="status">{sizeText(updateSize)}</p>
          </div>
          {updateSize !== null && updateSize > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="settings-action" data-tone="warning"
                onClick={handleClear}
                disabled={clearing}
              >
                {clearing ? t("settings.clearing") : t("settings.maintenance.clearInstaller")}
              </button>
              <button
                type="button"
                className="settings-action" data-tone="quiet"
                onClick={() => window.electronAPI?.app?.openUpdateCache?.()}
              >
                {t("common.openFolder")}
              </button>
            </div>
          )}
        </div>

        <div className="settings-row">
          <div>
            <h4 className="text-xs font-medium text-text-primary">{t("settings.uploadCache")}</h4>
            <p className="settings-row-description">{sizeText(uploadSize)}</p>
          </div>
          {uploadSize !== null && uploadSize > 0 && (
            <button
              type="button"
              className="settings-action" data-tone="quiet"
              onClick={() => window.electronAPI?.upload?.openDir?.()}
            >
              {t("common.openFolder")}
            </button>
          )}
        </div>
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}

      </div>
    </section>
  );
}

export function GeneralTab(): JSX.Element {
  const { t } = useTranslation();
  const id = useId();
  const { defaultProjectDir, setDefaultProjectDir } = useSettingsStore();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<Promise<void> | null>(null);
  const pickerOpen = useRef(false);
  const saveDirectory = async (value: string) => {
    if (pending.current) return;
    if (value === useSettingsStore.getState().defaultProjectDir) { setDraft(null); return; }
    setDraft(value);
    setSaving(true);
    setError("");
    const write = setDefaultProjectDir(value);
    pending.current = write;
    try {
      await write;
    } catch {
      setError(t("settings.saveFailed"));
    } finally {
      if (pending.current === write) {
        pending.current = null;
        setDraft(null);
        setSaving(false);
      }
    }
  };
  const browse = async () => {
    if (pickerOpen.current) return;
    pickerOpen.current = true;
    setBrowsing(true);
    try {
      const directory = await window.electronAPI.dialog.openDirectory();
      if (directory) {
        await pending.current?.catch(() => {});
        await saveDirectory(directory);
      }
    } catch {
      setError(t("settings.directoryPickerFailed"));
    } finally {
      pickerOpen.current = false;
      setBrowsing(false);
    }
  };
  return (
    <div>
      <LanguageSelector inSettings />
      <form className="settings-row" onSubmit={event => { event.preventDefault(); void saveDirectory(draft ?? defaultProjectDir); }}>
        <div className="settings-row-copy">
          <label htmlFor={id} className="settings-row-label">{t("settings.defaultProjectDir")}</label>
          <p id={`${id}-hint`} className="settings-row-description">{t("settings.defaultProjectDirHint")}</p>
        </div>
        <div className="settings-row-control">
          <div className="flex flex-wrap items-center gap-2">
            <input id={id} aria-describedby={`${id}-hint`} className="em-input min-w-32 flex-1 px-3 py-2 text-text-primary text-sm"
              placeholder="~/MomentumProject" value={draft ?? defaultProjectDir} readOnly={saving || browsing} data-save-on-blur
              onChange={event => setDraft(event.target.value)}
              onBlur={() => { if (draft !== null && !pending.current) void saveDirectory(draft); }} />
            <button type="button" className="settings-action" disabled={browsing} onClick={() => void browse()}>
              {t("ui.PiImport.chooseDirectory")}
            </button>
          </div>
          {error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}
          {saving && <p role="status" className="mt-1 text-xs text-text-secondary">{t("settings.saving")}</p>}
        </div>
      </form>
    </div>
  );
}

export function MaintenanceTab({ environmentTarget }: { environmentTarget?: string }): JSX.Element {
  return <div className="space-y-4">{IS_LITE && <LiteWindowsTools />}<EnvPanel focusId={environmentTarget} /></div>;
}

export function DataTab(): JSX.Element {
  return (
    <div className="space-y-6">
      <CacheManagementSection />
      <PiImportSection />
    </div>
  );
}
