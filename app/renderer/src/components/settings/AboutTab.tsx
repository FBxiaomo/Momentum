import { IS_LITE, PRODUCT_NAME } from "@shared/edition";
import { resetOnboardingProgress } from "../../lib/onboarding-progress";
import type { UpdateCheckResult } from "@shared/app-update";
import { useTranslation } from "react-i18next";
import "../../lib/i18n";
import { useEffect, useState } from "react";
import { confirmDialog } from "../ui/ConfirmDialog";
import { useThemeStore } from "../../stores/theme-store";

export function AboutTab(): JSX.Element {
  const { t } = useTranslation();
  const isDark = useThemeStore((s) => s.effective) === "dark";
  const [appVersion, setAppVersion] = useState("");
  const [result, setResult] = useState<UpdateCheckResult | "checking">();

  useEffect(() => {
    window.electronAPI?.app?.getVersion?.().then(setAppVersion).catch(() => {});
  }, []);

  const handleCheckUpdate = async () => {
    setResult("checking");
    try {
      setResult(await window.electronAPI.app.checkUpdate());
    } catch {
      setResult("failed");
    }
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
    <div className="flex flex-col items-center justify-center py-12 space-y-6">
      {/* 应用图标与 Dock 共用亮暗主题素材。 */}
      <img src={isDark ? "./appicon-dark.png" : "./appicon-light.png"} className="w-20 h-20 mb-2" />
      <div className="text-center">
        <h2 className="text-2xl font-bold text-text-primary">{PRODUCT_NAME}</h2>
        <p className="text-sm text-text-secondary mt-1">{t("about.tagline")}</p>
      </div>

      {/* 版本号 + 更新检测 */}
      <div className="flex flex-col items-center gap-2">
        <div className="flex items-center gap-2 text-sm">
          <span className="text-text-primary font-medium">v{appVersion || "..."}</span>
          <button type="button" className="settings-action" onClick={() => void handleCheckUpdate()} disabled={result === "checking"}>
            {t("about.checkUpdates")}
          </button>
        </div>
        <a href="https://github.com/FBxiaomo/Momentum/releases" target="_blank" rel="noopener noreferrer" className="text-accent text-xs hover:underline">
          {t("about.previousVersions")}
        </a>
        <div aria-live="polite" className="text-xs text-text-secondary">
          {result === "checking" && t("about.checking")}
          {result === "current" && t("about.latest")}
          {result === "failed" && t("about.checkFailed")}
          {result === "disabled" && t("about.devDisabled")}
        </div>
      </div>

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
