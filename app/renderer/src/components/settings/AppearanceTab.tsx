import { uiText, useUiLocale } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { useThemeStore } from "../../stores/theme-store";
import { Toggle } from "../ui/Toggle";
import { DiscreteSlider } from "../ui/ThinkingEffortSlider";
import { SelectionIndicator } from "../ui/SelectionIndicator";

const fontStops = Array.from({ length: 9 }, (_, index) => {
  const percent = 90 + index * 5;
  return { value: String(percent), label: percent + "%" };
});

function FontScaleSlider({ id, label, value, onChange }: {
  id: string; label: string; value: number; onChange: (value: number) => void;
}) {
  // 兼容旧版的非整档字号，仅将手柄定位到最近刻度，用户操作前不改原设置。
  const percent = Math.max(90, Math.min(130, Math.round(value * 20) * 5));
  return <DiscreteSlider id={id} ariaLabel={label} options={fontStops} numericValues
    value={String(percent)} onChange={next => onChange(Number(next) / 100)} />;
}

/** 外观设置涵盖主题、阅读布局与状态光效。 */
export function AppearanceTab(): JSX.Element {
  useUiLocale();
  const themeMode = useThemeStore(state => state.mode);
  const setThemeMode = useThemeStore(state => state.setMode);
  const chatFontScale = useSettingsStore((s) => s.chatFontScale);
  const setChatFontScale = useSettingsStore((s) => s.setChatFontScale);
  // 对话区宽度模式
  const chatWidth = useSettingsStore((s) => s.chatWidth);
  const setChatWidth = useSettingsStore((s) => s.setChatWidth);
  const performanceMode = useSettingsStore((s) => s.performanceMode);
  const performanceProfile = useSettingsStore((s) => s.performanceProfile);
  const setPerformanceMode = useSettingsStore((s) => s.setPerformanceMode);
  const uiFontScale = useSettingsStore((s) => s.uiFontScale);
  const setUiFontScale = useSettingsStore((s) => s.setUiFontScale);
  // 输入卡片光效配置
  const glowEffect = useSettingsStore((s) => s.glowEffect);
  const setGlowEffect = useSettingsStore((s) => s.setGlowEffect);
  const statusTextStyle = useSettingsStore((s) => s.statusTextStyle);
  const setStatusTextStyle = useSettingsStore((s) => s.setStatusTextStyle);

  return (
    <div className="space-y-5">
      <section>
        <div className="settings-row">
          <h3 id="settings-theme" className="settings-row-copy settings-row-label">{uiText("settings.theme")}</h3>
          <div className="settings-row-control">
            <div className="settings-segments" role="group" aria-labelledby="settings-theme">
              <SelectionIndicator value={themeMode} className="settings-segment-indicator" />
              {(["auto", "light", "dark"] as const).map(mode => (
                <button key={mode} type="button" aria-pressed={themeMode === mode} onClick={() => setThemeMode(mode)}>
                  {uiText(mode === "auto" ? "settings.followSystem" : mode === "light" ? "ui.AppearanceTab.light" : "ui.AppearanceTab.dark")}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-copy">
            <h3 className="settings-row-label">{uiText("ui.AppearanceTab.readingFont")}</h3>
            <p className="settings-row-description">{uiText("ui.AppearanceTab.scaleChatTextCodeBlocksTheEditor")}</p>
          </div>
          <div className="settings-row-control flex items-center gap-3">
            <FontScaleSlider id="settings-reading-font" label={uiText("ui.AppearanceTab.readingFont")} value={chatFontScale} onChange={setChatFontScale} />
            <output htmlFor="settings-reading-font" className="w-12 shrink-0 text-right text-xs tabular-nums">{Math.round(chatFontScale * 100)}%</output>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-copy">
            <h3 className="settings-row-label">{uiText("ui.AppearanceTab.interfaceFont")}</h3>
            <p className="settings-row-description">{uiText("ui.AppearanceTab.scaleFileListsSidebarsButtonsAndDialogs")}</p>
          </div>
          <div className="settings-row-control flex items-center gap-3">
            <FontScaleSlider id="settings-interface-font" label={uiText("ui.AppearanceTab.interfaceFont")} value={uiFontScale} onChange={setUiFontScale} />
            <output htmlFor="settings-interface-font" className="w-12 shrink-0 text-right text-xs tabular-nums">{Math.round(uiFontScale * 100)}%</output>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-copy">
            <h3 id="settings-chat-width" className="settings-row-label">{uiText("ui.AppearanceTab.chatWidth")}</h3>
            <p className="settings-row-description">{uiText("ui.AppearanceTab.chatWidthHint")}</p>
          </div>
          <div className="settings-row-control">
            <div className="settings-segments" role="group" aria-labelledby="settings-chat-width">
              <SelectionIndicator value={chatWidth} className="settings-segment-indicator" />
              {(["compact", "wide"] as const).map(mode => (
                <button key={mode} type="button" aria-pressed={chatWidth === mode} onClick={() => setChatWidth(mode)}>
                  {uiText(mode === "compact" ? "ui.AppearanceTab.chatWidthCompact" : "ui.AppearanceTab.chatWidthWide")}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
      <figure className="rounded-[var(--radius-lg)] bg-surface-alt px-4 py-3">
        <figcaption className="text-xs font-medium text-text-secondary">{uiText("settings.readingPreview")}</figcaption>
        <p className="settings-reading-example" data-width={chatWidth} style={{ fontSize: `${chatFontScale * 0.9}rem` }}>
          {uiText("settings.readingExample")}
        </p>
      </figure>
      <section>
        <div className="settings-row">
          <div className="settings-row-copy">
            <h3 className="settings-row-label">{uiText("ui.AppearanceTab.inputCardEffect")}</h3>
            <p className="settings-row-description">{uiText("ui.AppearanceTab.inputCardEffectHint")}</p>
          </div>
          <div className="settings-row-control">
            <Toggle checked={glowEffect !== "off"} ariaLabel={uiText("ui.AppearanceTab.inputCardEffect")}
              onChange={enabled => setGlowEffect(enabled ? "subtle" : "off")} />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-copy">
            <h3 id="settings-status-text" className="settings-row-label">{uiText("ui.AppearanceTab.statusTextColor")}</h3>
            <p className="settings-row-description">{uiText("ui.AppearanceTab.neutralStatusTextHint")}</p>
          </div>
          <div className="settings-row-control">
            <div className="settings-segments" role="group" aria-labelledby="settings-status-text">
              <SelectionIndicator value={statusTextStyle} className="settings-segment-indicator" />
              {(["solid", "shimmer"] as const).map(style => (
                <button key={style} type="button" aria-pressed={statusTextStyle === style} onClick={() => setStatusTextStyle(style)}>
                  {style === "solid" ? uiText("ui.AppearanceTab.staticStatusText") : uiText("ui.AppearanceTab.shimmer")}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-copy">
            <h3 id="settings-performance-mode" className="settings-row-label">{uiText("ui.AppearanceTab.performanceMode")}</h3>
            <p className="settings-row-description">
              {uiText("ui.AppearanceTab.performanceModeHint", {
                v0: (performanceProfile.totalMemoryMiB / 1024).toFixed(1),
                v1: uiText(`ui.AppearanceTab.perfTier.${performanceProfile.tier}`),
              })}
            </p>
          </div>
          <div className="settings-row-control">
            <div className="settings-segments" role="group" aria-labelledby="settings-performance-mode">
              <SelectionIndicator value={performanceMode} className="settings-segment-indicator" />
              {(["auto", "lite", "balanced", "full"] as const).map(mode => (
                <button key={mode} type="button" aria-pressed={performanceMode === mode} onClick={() => setPerformanceMode(mode)}>
                  {uiText(`ui.AppearanceTab.perfMode.${mode}`)}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
