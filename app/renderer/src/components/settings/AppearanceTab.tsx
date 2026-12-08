import { uiText, useUiLocale } from "../../lib/i18n";
import { useState } from "react";
import { useSettingsStore } from "../../stores/settings-store";
import { useThemeStore } from "../../stores/theme-store";
import { GlowGroupManager } from "./GlowGroupManager";
import { ColorPickerField } from "../ColorPicker";
import { SelectionIndicator } from "../ui/SelectionIndicator";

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
  const uiFontScale = useSettingsStore((s) => s.uiFontScale);
  const setUiFontScale = useSettingsStore((s) => s.setUiFontScale);
  // 输入卡片光效配置
  const glowEffect = useSettingsStore((s) => s.glowEffect);
  const setGlowEffect = useSettingsStore((s) => s.setGlowEffect);
  const glowColorMode = useSettingsStore((s) => s.glowColorMode);
  const setGlowColorMode = useSettingsStore((s) => s.setGlowColorMode);
  const glowColorLight = useSettingsStore((s) => s.glowColorLight);
  const setGlowColorLight = useSettingsStore((s) => s.setGlowColorLight);
  const glowColorDark = useSettingsStore((s) => s.glowColorDark);
  const setGlowColorDark = useSettingsStore((s) => s.setGlowColorDark);
  const glowGroupsLight = useSettingsStore((s) => s.glowGroupsLight);
  const setGlowGroupsLight = useSettingsStore((s) => s.setGlowGroupsLight);
  const glowGroupsDark = useSettingsStore((s) => s.glowGroupsDark);
  const setGlowGroupsDark = useSettingsStore((s) => s.setGlowGroupsDark);
  const activeGlowGroupLight = useSettingsStore((s) => s.activeGlowGroupLight);
  const setActiveGlowGroupLight = useSettingsStore((s) => s.setActiveGlowGroupLight);
  const activeGlowGroupDark = useSettingsStore((s) => s.activeGlowGroupDark);
  const setActiveGlowGroupDark = useSettingsStore((s) => s.setActiveGlowGroupDark);
  // Mint 状态文本配置(独立于光效色)
  const statusTextStyle = useSettingsStore((s) => s.statusTextStyle);
  const setStatusTextStyle = useSettingsStore((s) => s.setStatusTextStyle);
  const statusColorLight = useSettingsStore((s) => s.statusColorLight);
  const setStatusColorLight = useSettingsStore((s) => s.setStatusColorLight);
  const statusColorDark = useSettingsStore((s) => s.statusColorDark);
  const setStatusColorDark = useSettingsStore((s) => s.setStatusColorDark);
  const statusTextGroupsLight = useSettingsStore((s) => s.statusTextGroupsLight);
  const setStatusTextGroupsLight = useSettingsStore((s) => s.setStatusTextGroupsLight);
  const statusTextGroupsDark = useSettingsStore((s) => s.statusTextGroupsDark);
  const setStatusTextGroupsDark = useSettingsStore((s) => s.setStatusTextGroupsDark);
  const activeStatusGroupLight = useSettingsStore((s) => s.activeStatusGroupLight);
  const setActiveStatusGroupLight = useSettingsStore((s) => s.setActiveStatusGroupLight);
  const activeStatusGroupDark = useSettingsStore((s) => s.activeStatusGroupDark);
  const setActiveStatusGroupDark = useSettingsStore((s) => s.setActiveStatusGroupDark);

  // 亮/暗编辑模式切换(两套独立配置):打开设置时按当前主题自动选中对应模式
  const isDark = useThemeStore((s) => s.effective) === "dark";
  const [editMode, setEditMode] = useState<"light" | "dark">(isDark ? "dark" : "light");

  // 当前编辑模式的颜色值/setter
  const glowGroups = editMode === "light" ? glowGroupsLight : glowGroupsDark;
  const setGlowGroups = editMode === "light" ? setGlowGroupsLight : setGlowGroupsDark;
  const activeGlowGroup = editMode === "light" ? activeGlowGroupLight : activeGlowGroupDark;
  const setActiveGlowGroup = editMode === "light" ? setActiveGlowGroupLight : setActiveGlowGroupDark;
  const glowColor = editMode === "light" ? glowColorLight : glowColorDark;
  const setGlowColor = editMode === "light" ? setGlowColorLight : setGlowColorDark;
  const statusGroups = editMode === "light" ? statusTextGroupsLight : statusTextGroupsDark;
  const setStatusGroups = editMode === "light" ? setStatusTextGroupsLight : setStatusTextGroupsDark;
  const activeStatusGroup = editMode === "light" ? activeStatusGroupLight : activeStatusGroupDark;
  const setActiveStatusGroup = editMode === "light" ? setActiveStatusGroupLight : setActiveStatusGroupDark;
  const statusColor = editMode === "light" ? statusColorLight : statusColorDark;
  const setStatusColor = editMode === "light" ? setStatusColorLight : setStatusColorDark;

  const GLOW_PRESETS: Array<{ id: import("../../../../shared/glow-effect").GlowEffect; label: string; desc: string }> = [
    { id: "orbit", label: uiText("ui.AppearanceTab.orbit"), desc: uiText("ui.AppearanceTab.rotatingLightAroundTheBorder") },
    { id: "slide", label: uiText("ui.AppearanceTab.topSlide"), desc: uiText("ui.AppearanceTab.lightSlidingAcrossTheTopBorder") },
    { id: "breathe", label: uiText("ui.AppearanceTab.breathe"), desc: uiText("ui.AppearanceTab.glowRadiatingOutward") },
    { id: "dual-orbit", label: uiText("ui.AppearanceTab.dual-orbit"), desc: uiText("ui.AppearanceTab.dual-orbitDesc") },
    { id: "aurora", label: uiText("ui.AppearanceTab.aurora"), desc: uiText("ui.AppearanceTab.auroraDesc") },
    { id: "pulse-wave", label: uiText("ui.AppearanceTab.pulse-wave"), desc: uiText("ui.AppearanceTab.pulse-waveDesc") },
    { id: "corners", label: uiText("ui.AppearanceTab.corners"), desc: uiText("ui.AppearanceTab.cornersDesc") },
    { id: "off", label: uiText("common.close"), desc: uiText("ui.AppearanceTab.noLightingEffect") },
  ];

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
            <label htmlFor="settings-reading-font" className="settings-row-label">{uiText("ui.AppearanceTab.readingFont")}</label>
            <p className="settings-row-description">{uiText("ui.AppearanceTab.scaleChatTextCodeBlocksTheEditor")}</p>
          </div>
          <div className="settings-row-control flex items-center gap-3">
            <input id="settings-reading-font" type="range" min="0.9" max="1.3" step="0.05" value={chatFontScale}
              onChange={event => setChatFontScale(Number(event.target.value))} className="min-w-0 flex-1 accent-accent" />
            <output htmlFor="settings-reading-font" className="w-12 text-right text-xs tabular-nums">{Math.round(chatFontScale * 100)}%</output>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor="settings-interface-font" className="settings-row-label">{uiText("ui.AppearanceTab.interfaceFont")}</label>
            <p className="settings-row-description">{uiText("ui.AppearanceTab.scaleFileListsSidebarsButtonsAndDialogs")}</p>
          </div>
          <div className="settings-row-control flex items-center gap-3">
            <input id="settings-interface-font" type="range" min="0.9" max="1.3" step="0.05" value={uiFontScale}
              onChange={event => setUiFontScale(Number(event.target.value))} className="min-w-0 flex-1 accent-accent" />
            <output htmlFor="settings-interface-font" className="w-12 text-right text-xs tabular-nums">{Math.round(uiFontScale * 100)}%</output>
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
      <details className="settings-lighting">
        <summary>{uiText("ui.AppearanceTab.statusLighting")}</summary>
        <div className="pt-4 space-y-4">
          {/* 亮/暗编辑模式切换 */}
          <div className="settings-segments" role="group" aria-label={uiText("ui.AppearanceTab.statusLighting")}>
            <SelectionIndicator value={editMode} className="settings-segment-indicator" />
            {(["light", "dark"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setEditMode(m)}
                aria-pressed={editMode === m}
              >
                {m === "light" ? uiText("ui.AppearanceTab.light") : uiText("ui.AppearanceTab.dark")}
              </button>
            ))}
          </div>

          {/* 输入卡片光效预设 */}
          <div>
            <span className="text-xs text-text-primary block mb-2">{uiText("ui.AppearanceTab.inputCardEffect")}</span>
            <div className="settings-lighting-grid gap-2">
              {GLOW_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={glowEffect === p.id}
                  onClick={() => setGlowEffect(p.id)}
                  className={`text-left px-3 py-2 rounded-[var(--radius-lg)] transition-all ${
                    glowEffect === p.id
                      ? "bg-[var(--preset-active)] text-text-primary"
                      : "bg-[var(--preset-idle)] hover:shadow-[inset_0_0_0_999px_var(--preset-hover)] text-text-secondary"
                  }`}
                >
                  <span className="text-xs font-medium block">{p.label}</span>
                  <span className="text-[length:var(--text-2xs)] text-text-muted">{p.desc}</span>
                </button>
              ))}
            </div>
          </div>

          {/* 颜色设置:输入卡片光效色与状态文本色两组配置并排(原分散在两处,右侧留白大) */}
          <div>
            <span className="text-xs text-text-primary block mb-2">{uiText("ui.AppearanceTab.colorSettings")}</span>
            <div className="settings-lighting-grid gap-4">
              {/* 输入卡片光效颜色:单色/多色模式切换(当前编辑模式);参数固定(粗细/速度/拖尾为组件常量) */}
              <div className="space-y-2">
                <span className="text-[length:var(--text-2xs)] text-text-secondary block">{uiText("ui.AppearanceTab.inputCardEffectColors")}</span>
                {glowEffect === "off" ? (
                  <p className="text-[length:var(--text-2xs)] text-text-muted">{uiText("ui.AppearanceTab.lightingDisabled")}</p>
                ) : (
                  <>
                    <div className="settings-segments settings-segments--compact" role="group" aria-label={uiText("ui.AppearanceTab.inputCardEffectColors")}>
                      <SelectionIndicator value={glowColorMode} className="settings-segment-indicator" />
                      {(["solid", "multi"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={glowColorMode === m}
                          onClick={() => setGlowColorMode(m)}
                        >
                          {m === "solid" ? uiText("ui.AppearanceTab.singleColor") : uiText("ui.AppearanceTab.multipleColors")}
                        </button>
                      ))}
                    </div>
                    {/* 不用 label 包裹:label 的关联触发会让点击文字/空白区域也打开取色器(触发区域大于视觉按钮) */}
                    {glowColorMode === "solid" ? (
                      <div className="flex items-center">
                        <ColorPickerField value={glowColor} onChange={setGlowColor} />
                      </div>
                    ) : (
                      <GlowGroupManager groups={glowGroups} activeId={activeGlowGroup} onChangeGroups={setGlowGroups} onChangeActive={setActiveGlowGroup} />
                    )}
                  </>
                )}
              </div>

              {/* 状态文本颜色:单色/流光模式切换 */}
              <div className="space-y-2">
                <span className="text-[length:var(--text-2xs)] text-text-secondary block">{uiText("ui.AppearanceTab.statusTextColor")}</span>
                <div className="settings-segments settings-segments--compact" role="group" aria-label={uiText("ui.AppearanceTab.statusTextColor")}>
                  <SelectionIndicator value={statusTextStyle} className="settings-segment-indicator" />
                  {(["solid", "shimmer"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={statusTextStyle === s}
                      onClick={() => setStatusTextStyle(s)}
                    >
                      {s === "solid" ? uiText("ui.AppearanceTab.singleColor") : uiText("ui.AppearanceTab.shimmer")}
                    </button>
                  ))}
                </div>
                {/* 单色 = 取色器;流光 = 分组管理(内置「默认」不可删 + 自定义 ≤4) */}
                {statusTextStyle === "solid" ? (
                  <div className="flex items-center">
                    <ColorPickerField value={statusColor} onChange={setStatusColor} />
                  </div>
                ) : (
                  <GlowGroupManager groups={statusGroups} activeId={activeStatusGroup} onChangeGroups={setStatusGroups} onChangeActive={setActiveStatusGroup} />
                )}
              </div>
            </div>
          </div>
        </div>
      </details>
    </div>
  );
}
