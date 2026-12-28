import { IS_LITE, PRODUCT_NAME } from "@shared/edition";
import { resetOnboardingProgress } from "../../lib/onboarding-progress";
import { DiagnosticSettings } from "./DiagnosticSettings";
import type { UpdatePreferences, UpdateCheckResult } from "@shared/app-update";
import { useTranslation } from "react-i18next";
import "../../lib/i18n";
import { useEffect, useState } from "react";
import { confirmDialog } from "../ui/ConfirmDialog";
import { useThemeStore } from "../../stores/theme-store";

export function AboutTab(): JSX.Element {
  const { t } = useTranslation();
  const isDark = useThemeStore((s) => s.effective) === "dark";
  const [prefs, setPrefs] = useState<UpdatePreferences>();
  const [saving, setSaving] = useState(false);
  const [prefError, setPrefError] = useState(false);
  const [appVersion, setAppVersion] = useState("");
  const [result, setResult] = useState<UpdateCheckResult | "checking">();

  useEffect(() => {
    const load = () => { void window.electronAPI?.app?.support?.updatePreferences().then(setPrefs).catch(() => setPrefError(true)); };
    load();
    window.addEventListener("focus", load);
    window.electronAPI?.app?.getVersion?.().then(setAppVersion).catch(() => {});
    return () => window.removeEventListener("focus", load);
  }, []);

  const handleCheckUpdate = async () => {
    setResult("checking");
    try {
      setResult(await window.electronAPI.app.checkUpdate());
    } catch {
      setResult("failed");
    }
  };

  const change = async (patch: Partial<UpdatePreferences>) => {
    setSaving(true);
    setPrefError(false);
    try {
      setPrefs(await window.electronAPI.app.support.updatePreferences(patch));
      if (patch.channel) await handleCheckUpdate();
    } catch { setPrefError(true); }
    finally { setSaving(false); }
  };

  /** 重跑初始设置，并在返回工作台后重播新建项目蒙版。 */
  const handleRerunOnboarding = async () => {
    const ok = await confirmDialog({
      title: t("about.rerunOnboarding"),
      message: t("about.rerunMessage"),
      confirmText: t("about.rerun"),
    });
    if (!ok) return;
    await resetOnboardingProgress((value) => window.electronAPI.settings.set("setupComplete", value));
    window.location.reload();
  };

  return (
    <div className="flex flex-col items-center py-6 px-4 space-y-5">
      {/* 应用图标与 Dock 共用亮暗主题素材。 */}
      <img src={isDark ? "./appicon-dark.png" : "./appicon-light.png"} className="w-20 h-20 mb-2" />
      <div className="text-center">
        <h2 className="text-2xl font-bold text-text-primary">{PRODUCT_NAME}</h2>
        <p className="text-sm text-text-secondary mt-1">{t("about.tagline")}</p>
      </div>

      {prefs && <section className="w-full max-w-md space-y-3 border-t border-border pt-4 text-sm text-text-primary">
        <div className="flex items-center justify-between gap-3">
          <span>{t("about.channel")}</span>
          <div className="flex rounded-[var(--radius-lg)] bg-surface-alt p-1" role="group" aria-label={t("about.channel")}>
            {(["stable", "rc"] as const).map(channel => <button key={channel} type="button" aria-pressed={prefs.channel === channel}
              className={"px-3 py-1 text-xs rounded-[var(--radius-md)] " + (prefs.channel === channel ? "bg-surface text-accent shadow-sm" : "text-text-secondary")}
              disabled={saving || result === "checking"} onClick={() => { if (channel !== prefs.channel) void change({ channel }); }}>
              {channel === "rc" ? t("about.rc") : t("about.stable")}
            </button>)}
          </div>
        </div>
        {prefs.channel === "rc" && <p className="text-xs text-text-secondary">{t("about.rcHint")}</p>}
        <label className="flex items-center justify-between gap-3">{t("about.source")}
          <select className="max-w-[65%] rounded-[var(--radius-md)] bg-surface-alt px-2 py-1.5 text-xs" value={prefs.source} disabled={saving || result === "checking"}
            onChange={e => void change({ source: e.target.value as UpdatePreferences["source"] })}>
            <option value="auto">{t("about.auto")}</option><option value="github">{t("about.github")}</option><option value="proxy">{t("about.proxy")}</option>
          </select>
        </label>
        {prefs.source !== "github" && <p className="text-xs text-text-secondary">{prefs.source === "auto" ? t("about.autoHint") : t("about.proxyHint")}</p>}
      </section>}
      {prefError && <p role="alert" className="text-xs text-text-secondary">{t("about.prefError")}</p>}
      {/* 版本号 + 更新检测 */}
      <div className="flex flex-col items-center gap-2">
        <div className="flex items-center gap-2 text-sm">
          <span className="text-text-primary font-medium">v{appVersion || "..."}{appVersion.includes("-rc.") && " · " + t("about.rc")}</span>
          <button type="button" className="settings-action" onClick={() => void handleCheckUpdate()} disabled={saving || result === "checking"}>
            {t("about.checkUpdates")}
          </button>
        </div>
        <a href="https://github.com/FBxiaomo/Momentum/releases" target="_blank" rel="noopener noreferrer" className="text-accent text-xs hover:underline">
          {t("about.previousVersions")}
        </a>
        <div aria-live="polite" className="text-xs text-text-secondary">
          {result === "checking" && t("about.checking")}
          {result === "current" && (appVersion.includes("-rc.") && prefs?.channel === "stable" ? t("about.waitStable") : t("about.latest"))}
          {result === "failed" && t("about.checkFailed")}
          {result === "disabled" && t("about.devDisabled")}
        </div>
      </div>

      <DiagnosticSettings />
      <div className="flex items-center gap-2 text-sm">
        <span className="text-text-secondary">{t("about.repository")}</span>
        <a
          href="https://github.com/FBxiaomo/Momentum"
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent hover:underline"
        >
          github.com/FBxiaomo/Momentum
        </a>
      </div>

      <div className="flex flex-col items-center gap-2 text-sm">
        <span className="text-text-secondary">{t("about.contact")}</span>
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <a
            href="mailto:1092277506@qq.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent hover:underline"
          >
            1092277506@qq.com
          </a>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-text-secondary">{t("about.qqGroup")}</span>
          <span className="text-text-primary select-all">451386112</span>
        </div>
      </div>

      <div className="text-xs text-text-muted space-x-4">
        <span>Electron · React · TypeScript</span>
        <span>Pi Agent SDK</span>
      </div>

      {!IS_LITE && <button
        type="button"
        className="settings-action"
        onClick={handleRerunOnboarding}
      >
        {t("about.rerunOnboarding")}
      </button>}
    </div>
  );
}
