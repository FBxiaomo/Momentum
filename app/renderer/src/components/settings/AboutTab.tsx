import { useEffect, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { IS_LITE, PRODUCT_NAME } from "@shared/edition";
import type { UpdateCheckResult, UpdatePreferences } from "@shared/app-update";
import "../../lib/i18n";
import "./about-page.css";
import { resetOnboardingProgress } from "../../lib/onboarding-progress";
import { useAppUpdate } from "../../lib/use-app-update";
import { useThemeStore } from "../../stores/theme-store";
import { confirmDialog } from "../ui/ConfirmDialog";
import { toast } from "../ui/Toast";
import { Select } from "../Select";
import { DiagnosticSettings } from "./DiagnosticSettings";

const CONTACT_EMAIL = "1092277506@qq.com";
const QQ_GROUP = "451386112";

export function AboutTab(): JSX.Element {
  const { t } = useTranslation();
  const isDark = useThemeStore((s) => s.effective) === "dark";
  const { offer } = useAppUpdate();
  const [prefs, setPrefs] = useState<UpdatePreferences>();
  const [saving, setSaving] = useState(false);
  const [prefError, setPrefError] = useState(false);
  const [appVersion, setAppVersion] = useState("");
  const [result, setResult] = useState<UpdateCheckResult | "checking">();
  const [copiedKey, setCopiedKey] = useState<"email" | "qq" | null>(null);

  useEffect(() => {
    const load = () => {
      void window.electronAPI?.app?.support
        ?.updatePreferences()
        .then(setPrefs)
        .catch(() => setPrefError(true));
    };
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

  const handlePrimaryUpdateAction = async () => {
    if (offer?.status === "downloaded") {
      try {
        const ok = await window.electronAPI.app.updateAction(offer.release.version, "install");
        if (!ok) toast(t("about.updateActionFailed"));
      } catch {
        toast(t("about.updateActionFailed"));
      }
      return;
    }
    if (offer?.status === "available" || offer?.status === "error") {
      try {
        const ok = await window.electronAPI.app.updateAction(offer.release.version, "download");
        if (!ok) toast(t("about.updateActionFailed"));
      } catch {
        toast(t("about.updateActionFailed"));
      }
      return;
    }
    await handleCheckUpdate();
  };

  const change = async (patch: Partial<UpdatePreferences>) => {
    setSaving(true);
    setPrefError(false);
    try {
      setPrefs(await window.electronAPI.app.support.updatePreferences(patch));
      if (patch.channel) await handleCheckUpdate();
    } catch {
      setPrefError(true);
    } finally {
      setSaving(false);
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

  const handleCopy = async (key: "email" | "qq", value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // 忽略剪贴板受限场景
    }
    setCopiedKey(key);
    toast(t("about.copiedValue", { value }));
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1600);
  };

  const handleHeroPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty("--about-mx", `${e.clientX - rect.left}px`);
    e.currentTarget.style.setProperty("--about-my", `${e.clientY - rect.top}px`);
  };

  const handleCancelDownload = async () => {
    if (!offer) return;
    try {
      const ok = await window.electronAPI.app.updateAction(offer.release.version, "cancel");
      if (!ok) toast(t("about.updateActionFailed"));
    } catch {
      toast(t("about.updateActionFailed"));
    }
  };

  const isChecking = result === "checking";
  const isDownloading = offer?.status === "downloading";
  const isDownloaded = offer?.status === "downloaded";
  const downloadPercent = Math.round(offer?.progress?.percent ?? 0);
  const isRcBuild = appVersion.includes("-rc.");
  const hasDiagnostics = Boolean(window.electronAPI?.app?.support);

  // 计算 Hero 状态栏的指示点样式与文案
  let statusTone: "ok" | "checking" | "available" | "error" | "muted" = "ok";
  let statusCopy = t("about.latest");

  if (isChecking) {
    statusTone = "checking";
    statusCopy = t("about.checking");
  } else if (isDownloading && offer) {
    statusTone = "checking";
    statusCopy = t("about.downloading", { version: offer.release.version, percent: downloadPercent });
  } else if (isDownloaded) {
    statusTone = "ok";
    statusCopy = t("about.updateReady");
  } else if (offer?.status === "available") {
    statusTone = "available";
    statusCopy = t("about.available", { version: offer.release.version });
  } else if (offer?.status === "error") {
    statusTone = "error";
    statusCopy = t("about.downloadFailed");
  } else if (result === "failed") {
    statusTone = "error";
    statusCopy = t("about.checkFailed");
  } else if (result === "disabled") {
    statusTone = "muted";
    statusCopy = t("about.devDisabled");
  } else if (result === "current" && isRcBuild && prefs?.channel === "stable") {
    statusTone = "muted";
    statusCopy = t("about.waitStable");
  }

  const primaryBtnLabel = isChecking
    ? t("about.checkingShort")
    : isDownloading
      ? t("about.downloadingShort")
      : isDownloaded
        ? t("about.installUpdate")
        : offer?.status === "available"
          ? t("about.downloadNow")
          : offer?.status === "error"
            ? t("about.retryDownload")
            : t("about.checkUpdates");

  // 底部微提示槽始终只展示单条精炼说明（配合固定高度，切换渠道或下载源时零跳动）
  const updateHintCopy = prefError
    ? t("about.prefError")
    : prefs
      ? prefs.channel === "rc"
        ? t("about.rcHint")
        : prefs.source === "auto"
          ? t("about.autoHint")
          : prefs.source === "proxy"
            ? t("about.proxyHint")
            : t("about.githubHint")
      : "";

  return (
    <div className="about-page">
      {/* 1. 品牌身份与版本更新 Hero 卡 */}
      <div className="about-hero" onPointerMove={handleHeroPointerMove}>
        <div className="about-hero-main">
          <div className="about-hero-brand">
            <div className="about-icon-badge" aria-hidden="true">
              {/* 应用图标与 Dock 共用亮暗主题素材 */}
              <img src={isDark ? "./appicon-dark.png" : "./appicon-light.png"} alt="" />
            </div>
            <div className="about-hero-copy">
              <div className="about-title-row">
                {IS_LITE ? (
                  <h2 className="about-product-title">{PRODUCT_NAME}</h2>
                ) : (
                  <svg className="about-wordmark" viewBox="0 0 222 34" role="img" aria-label={PRODUCT_NAME}>
                    <g transform="translate(7 0) skewX(-10)" fill="currentColor" fillRule="evenodd">
                      <path d="M0 30V4h6l8.8 13.1-3.2 4.7-5.8-8.6V30Zm13-6.4L26 4h5v26h-5.8V13l-8.9 14.9Z" />
                      <path transform="translate(35 0)" d="M4 11h12l4 4v11l-4 4H4l-4-4V15Zm3 4.2-1.8 1.8v7l1.8 1.8h6l1.8-1.8v-7L13 15.2Z" />
                      <path transform="translate(59 0)" d="M0 30V11h4.8v2l2-2h5.5l2.8 2.7 2.7-2.7H25l4 4v15h-5.1V17.4l-1.8-1.8h-3l-1.8 1.8V30h-5.1V17.4l-1.8-1.8H7.1l-2 2V30Z" />
                      <path transform="translate(93 0)" d="M4 11h12l4 4v7.4H5.2v1.8L7 26h12l-2.9 4H4l-4-4V15Zm3 4.2L5.2 17v1.8h9.6V17l-1.7-1.8Z" />
                      <path transform="translate(117 0)" d="M0 30V11h4.8v2l2-2H16l4 4v15h-5.2V17.4L13 15.6H7.2l-2 2V30Z" />
                      <path transform="translate(141 0)" d="M3.4 7l5.3-3v7H16l-2.6 4.4H8.7v8.5l1.8 1.8H16L13.3 30H7l-3.6-3.6v-11H0V11h3.4Z" />
                      <path transform="translate(159 0)" d="M0 11h5.2v12.7L7 25.5h5.8l2-2V11H20v19h-4.8v-2l-2 2H4l-4-4Z" />
                      <path transform="translate(183 0)" d="M0 30V11h4.8v2l2-2h5.5l2.8 2.7 2.7-2.7H25l4 4v15h-5.1V17.4l-1.8-1.8h-3l-1.8 1.8V30h-5.1V17.4l-1.8-1.8H7.1l-2 2V30Z" />
                    </g>
                  </svg>
                )}
                <span className="about-version-pill">v{appVersion || "..."}</span>
                {isRcBuild && <span className="about-channel-tag">{t("about.rc")}</span>}
              </div>
              <p className="about-tagline">{t("about.tagline")}</p>
              <div className="about-status-line" aria-live="polite">
                <span
                  className={
                    "about-status-dot" +
                    (statusTone === "checking"
                      ? " is-checking"
                      : statusTone === "available"
                        ? " is-available"
                        : statusTone === "error"
                          ? " is-error"
                          : statusTone === "muted"
                            ? " is-muted"
                            : "")
                  }
                />
                <span className="about-status-text">{statusCopy}</span>
              </div>
            </div>
          </div>

          <div className="about-hero-actions">
            {isDownloading && (
              <button
                type="button"
                className="about-cancel-btn"
                onClick={() => void handleCancelDownload()}
              >
                {t("about.cancelDownload")}
              </button>
            )}
            <button
              type="button"
              className="about-primary-btn"
              onClick={() => void handlePrimaryUpdateAction()}
              disabled={saving || isChecking || isDownloading}
            >
              <svg
                className={isChecking || isDownloading ? "about-spin" : undefined}
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
              <span>{primaryBtnLabel}</span>
            </button>
            <a
              href="https://github.com/FBxiaomo/Momentum/releases"
              target="_blank"
              rel="noopener noreferrer"
              className="about-subtle-link"
            >
              {t("about.previousVersions")}
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <path d="M7 17 17 7M7 7h10v10" />
              </svg>
            </a>
          </div>
        </div>

        {isDownloading && (
          <div
            className="about-progress-bar"
            role="progressbar"
            aria-label={t("about.updateProgress")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={downloadPercent}
          >
            <div className="about-progress-fill" style={{ width: `${downloadPercent}%` }} />
          </div>
        )}
      </div>

      {/* 2. 中间双列 Bento：更新偏好 + 问题反馈与诊断 */}
      {(prefs || prefError || hasDiagnostics) && (
        <div className={`about-grid-2${(!prefs && !prefError) || !hasDiagnostics ? " about-grid-2--single" : ""}`}>
          {(prefs || prefError) && (
            <section className="about-bento-card" aria-label={t("about.updatePrefs")}>
              <div className="about-bento-head">
                <div className="about-bento-title-wrap">
                  <span className="about-bento-icon is-violet" aria-hidden="true">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 3v12" />
                      <path d="m7 10 5 5 5-5" />
                      <path d="M5 21h14" />
                    </svg>
                  </span>
                  <h3 className="about-bento-title">{t("about.updatePrefs")}</h3>
                </div>
                <span className="about-bento-meta">
                  {prefs?.source === "proxy" ? t("about.proxyVerify") : t("about.officialVerify")}
                </span>
              </div>

              <div className="about-bento-body">
                {prefs && (
                  <div className="about-bento-rows">
                    <div className="about-control-row">
                      <div className="about-control-copy">
                        <span className="about-control-label">{t("about.channel")}</span>
                        <span className="about-control-sub">{t("about.channelSub")}</span>
                      </div>
                      <div
                        className="about-segment"
                        data-value={prefs.channel}
                        role="group"
                        aria-label={t("about.channel")}
                      >
                        <span className="about-segment-thumb" aria-hidden="true" />
                        {(["stable", "rc"] as const).map((channel) => (
                          <button
                            key={channel}
                            type="button"
                            className="about-segment-btn"
                            aria-pressed={prefs.channel === channel}
                            disabled={saving || isChecking}
                            onClick={() => {
                              if (channel !== prefs.channel) void change({ channel });
                            }}
                          >
                            {channel === "rc" ? t("about.rc") : t("about.stable")}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="about-control-row">
                      <div className="about-control-copy">
                        <label htmlFor="about-update-source" className="about-control-label">
                          {t("about.source")}
                        </label>
                        <span className="about-control-sub">{t("about.sourceSub")}</span>
                      </div>
                      <div className="about-select-wrap">
                        <Select
                          id="about-update-source"
                          block
                          value={prefs.source}
                          disabled={saving || isChecking}
                          onChange={(value) => void change({ source: value as UpdatePreferences["source"] })}
                          options={[
                            { value: "auto", label: t("about.auto") },
                            { value: "github", label: t("about.github") },
                            { value: "proxy", label: t("about.proxy") },
                          ]}
                        />
                      </div>
                    </div>
                  </div>
                )}

                <div
                  className={`about-hint-box${prefError ? " is-error" : ""}`}
                  role={prefError ? "alert" : undefined}
                  title={updateHintCopy}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 16v-4M12 8h.01" />
                  </svg>
                  <span className="about-hint-text">{updateHintCopy}</span>
                </div>
              </div>
            </section>
          )}

          <DiagnosticSettings />
        </div>
      )}

      {/* 3. 开源与联系三联卡 */}
      <div className="about-links-grid">
        <a
          className="about-link-card"
          href="https://github.com/FBxiaomo/Momentum"
          target="_blank"
          rel="noopener noreferrer"
        >
          <span className="about-link-icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.09-.12-.29-.52-1.47.11-3.06 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.77.11 3.06.74.8 1.19 1.83 1.19 3.09 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.06.78 2.13 0 1.54-.01 2.78-.01 3.16 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
            </svg>
          </span>
          <span className="about-link-copy">
            <span className="about-link-label">{t("about.repository")}</span>
            <span className="about-link-value">FBxiaomo/Momentum</span>
          </span>
          <span className="about-link-action" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M7 17 17 7M7 7h10v10" />
            </svg>
          </span>
        </a>

        <button
          type="button"
          className={`about-link-card${copiedKey === "email" ? " is-copied" : ""}`}
          onClick={() => void handleCopy("email", CONTACT_EMAIL)}
        >
          <span className="about-link-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="5" width="18" height="14" rx="2.5" />
              <path d="m3 7 9 6 9-6" />
            </svg>
          </span>
          <span className="about-link-copy">
            <span className="about-link-label">{t("about.contact")}</span>
            <span className="about-link-value">{CONTACT_EMAIL}</span>
          </span>
          <span className="about-link-action">
            {copiedKey === "email" ? (
              t("about.copied")
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <rect x="9" y="9" width="13" height="13" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
          </span>
        </button>

        <button
          type="button"
          className={`about-link-card${copiedKey === "qq" ? " is-copied" : ""}`}
          onClick={() => void handleCopy("qq", QQ_GROUP)}
        >
          <span className="about-link-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          </span>
          <span className="about-link-copy">
            <span className="about-link-label">{t("about.qqGroup")}</span>
            <span className="about-link-value is-mono">{QQ_GROUP}</span>
          </span>
          <span className="about-link-action">
            {copiedKey === "qq" ? (
              t("about.copied")
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <rect x="9" y="9" width="13" height="13" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
          </span>
        </button>
      </div>

      {/* 4. 底部技术栈与重新引导收尾栏 */}
      <footer className="about-footer">
        <div className="about-tech-stack">
          <span className="about-tech-pill">Electron</span>
          <span className="about-tech-pill">React</span>
          <span className="about-tech-pill">TypeScript</span>
          <span className="about-tech-pill">Pi Agent SDK</span>
          <span className="about-tech-license">GPL-3.0</span>
        </div>

        {!IS_LITE && (
          <button
            type="button"
            className="about-rerun-btn"
            onClick={() => void handleRerunOnboarding()}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
            {t("about.rerunOnboarding")}
          </button>
        )}
      </footer>
    </div>
  );
}
