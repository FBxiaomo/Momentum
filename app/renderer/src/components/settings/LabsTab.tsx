import { useMemo, useRef, useState } from "react";
import {
  DEFAULT_SEASONAL_MOMENTS,
  SEASONAL_CATEGORIES,
  formatLocalDateKey,
  type SeasonalCategory,
  type SeasonalRichness,
} from "@shared/seasonal-moments";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useMlinLauncherLayout } from "../../stores/mlin-launcher-layout";
import { useSettingsStore } from "../../stores/settings-store";
import { resolveActiveScene } from "../mlin/seasonal/calendar/resolver";
import { SeasonalPickerModal } from "../mlin/seasonal/preview/SeasonalPickerModal";
import { SeasonalPreviewModal } from "../mlin/seasonal/preview/SeasonalPreviewModal";
import { SelectionIndicator } from "../ui/SelectionIndicator";
import { SettingsGroup } from "./SettingsGroup";
import { Toggle } from "../ui/Toggle";

const RICHNESS_OPTIONS: readonly SeasonalRichness[] = ["minimal", "standard", "rich"];

/** 实验室：分为「功能尝鲜」与「趣味彩蛋」两组，彼此独立。 */
export function LabsTab(): JSX.Element {
  useUiLocale();
  const labsNewUi = useSettingsStore((state) => state.labsNewUi);
  const setLabsNewUi = useSettingsStore((state) => state.setLabsNewUi);
  const seasonal = useSettingsStore((state) => state.labsSeasonalMoments ?? DEFAULT_SEASONAL_MOMENTS);
  const updateSeasonal = useSettingsStore((state) => state.updateLabsSeasonalMoments);
  const launcher = useMlinLauncherLayout();

  const [previewOpen, setPreviewOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const previewBtnRef = useRef<HTMLButtonElement>(null);
  const pickerBtnRef = useRef<HTMLButtonElement>(null);

  const locale = typeof navigator !== "undefined" ? navigator.language : undefined;
  const resolved = useMemo(
    () => resolveActiveScene({ now: new Date(), settings: seasonal, locale }),
    [seasonal, locale],
  );
  const autoResolved = useMemo(
    () => resolveActiveScene({ now: new Date(), settings: { ...seasonal, mode: "auto", pinnedSceneId: null }, locale }),
    [seasonal, locale],
  );

  const closePreview = () => {
    setPreviewOpen(false);
    previewBtnRef.current?.focus({ preventScroll: true });
  };

  const closePicker = () => {
    setPickerOpen(false);
    pickerBtnRef.current?.focus({ preventScroll: true });
  };

  const toggleEnabled = (enabled: boolean) => {
    void updateSeasonal((cur) => ({
      ...cur,
      enabled,
      firstEnabledDate: enabled && !cur.firstEnabledDate ? formatLocalDateKey(new Date()) : cur.firstEnabledDate,
    }));
  };

  const toggleCategory = (cat: SeasonalCategory, checked: boolean) => {
    void updateSeasonal((cur) => ({
      ...cur,
      categories: { ...cur.categories, [cat]: checked },
    }));
  };

  const applySceneFromPreview = (sceneId: string) => {
    void updateSeasonal((cur) => ({
      ...cur,
      enabled: true,
      mode: "pinned",
      pinnedSceneId: sceneId,
      firstEnabledDate: cur.firstEnabledDate ?? formatLocalDateKey(new Date()),
    }));
    closePreview();
  };

  const canShowDocked = !launcher.hidden && launcher.docked;
  const currentStatusText = canShowDocked
    ? `${uiText(`seasonal.scene.${resolved.scene.id}.name`)} · ${uiText(`seasonal.group.${resolved.matchedGroup}`)}`
    : uiText("ui.LabsTab.seasonalNeedsDock");

  return (
    <div className="settings-groups">
      <SettingsGroup title={uiText("ui.LabsTab.groupEarlyAccess")}>
        <div className="settings-row">
          <div className="settings-row-copy">
            <h4 className="settings-row-label">{uiText("ui.LabsTab.newPages")}</h4>
            <p className="settings-row-description">{uiText("ui.LabsTab.newPagesHint")}</p>
          </div>
          <Toggle checked={labsNewUi} ariaLabel={uiText("ui.LabsTab.newPages")} onChange={setLabsNewUi} />
        </div>
      </SettingsGroup>
      <SettingsGroup title={uiText("ui.LabsTab.groupEasterEggs")}>
        <div className="settings-row">
          <div className="settings-row-copy">
            <h4 className="settings-row-label">{uiText("ui.LabsTab.seasonalTitle")}</h4>
            <p className="settings-row-description">{uiText("ui.LabsTab.seasonalHint")}</p>
          </div>
          <Toggle
            checked={seasonal.enabled}
            ariaLabel={uiText("ui.LabsTab.seasonalTitle")}
            onChange={toggleEnabled}
          />
        </div>

        <div className="settings-group-detail">
          <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <p className="min-w-0 flex-1 text-xs text-text-secondary">
              {seasonal.enabled
                ? `${uiText("ui.LabsTab.seasonalCurrent")}: ${currentStatusText}`
                : uiText("ui.LabsTab.seasonalOffHint")}
            </p>
            <button
              ref={previewBtnRef}
              type="button"
              className="settings-action settings-action--compact shrink-0"
              onClick={() => setPreviewOpen(true)}
            >
              {uiText("ui.LabsTab.seasonalPreviewAll")}
            </button>
          </div>

          {seasonal.enabled && (
            <div className="divide-y divide-border border-t border-border">
              <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-text-primary">{uiText("ui.LabsTab.seasonalMode")}</div>
                  <p className="mt-0.5 text-[11px] text-text-secondary">
                    {seasonal.mode === "pinned" && seasonal.pinnedSceneId
                      ? uiText(`seasonal.scene.${seasonal.pinnedSceneId}.name`)
                      : uiText("ui.LabsTab.seasonalModeAuto")}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {seasonal.mode === "pinned" && (
                    <button
                      type="button"
                      className="settings-action settings-action--compact"
                      data-tone="quiet"
                      onClick={() => void updateSeasonal((cur) => ({ ...cur, mode: "auto", pinnedSceneId: null }))}
                    >
                      {uiText("ui.LabsTab.seasonalResetAuto")}
                    </button>
                  )}
                  <button
                    ref={pickerBtnRef}
                    type="button"
                    className="settings-action settings-action--compact"
                    onClick={() => setPickerOpen(true)}
                  >
                    {uiText("ui.LabsTab.seasonalPickScene")}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="text-xs font-medium text-text-primary">{uiText("ui.LabsTab.seasonalRichness")}</div>
                <div
                  className="settings-segments settings-segments--compact"
                  role="group"
                  aria-label={uiText("ui.LabsTab.seasonalRichness")}
                >
                  <SelectionIndicator value={seasonal.richness} className="settings-segment-indicator" />
                  {RICHNESS_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      aria-pressed={seasonal.richness === opt}
                      onClick={() => void updateSeasonal((cur) => ({ ...cur, richness: opt }))}
                    >
                      {uiText(`ui.LabsTab.seasonalRichness.${opt}`)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5 py-3">
                <div>
                  <div className="text-xs font-medium text-text-primary">{uiText("ui.LabsTab.seasonalCategories")}</div>
                  <p className="mt-0.5 text-[11px] text-text-secondary">{uiText("ui.LabsTab.seasonalCategoriesHint")}</p>
                </div>
                <div className="settings-category-grid">
                  {SEASONAL_CATEGORIES.map((cat) => (
                    <label
                      key={cat}
                      className="settings-category-option"
                    >
                      <span>{uiText(`seasonal.group.${cat}`)}</span>
                      <Toggle
                        checked={seasonal.categories[cat]}
                        ariaLabel={uiText(`seasonal.group.${cat}`)}
                        onChange={(checked) => toggleCategory(cat, checked)}
                      />
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="text-xs font-medium text-text-primary">{uiText("ui.LabsTab.seasonalReducedMotion")}</div>
                <div
                  className="settings-segments settings-segments--compact"
                  role="group"
                  aria-label={uiText("ui.LabsTab.seasonalReducedMotion")}
                >
                  <SelectionIndicator value={seasonal.reducedMotion} className="settings-segment-indicator" />
                  {(["system", "reduce"] as const).map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      aria-pressed={seasonal.reducedMotion === opt}
                      onClick={() => void updateSeasonal((cur) => ({ ...cur, reducedMotion: opt }))}
                    >
                      {uiText(`ui.LabsTab.seasonalReducedMotion.${opt}`)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </SettingsGroup>

      <p className="text-xs text-text-secondary">{uiText("ui.LabsTab.experimentalNote")}</p>

      <SeasonalPickerModal
        open={pickerOpen}
        mode={seasonal.mode}
        pinnedSceneId={seasonal.pinnedSceneId}
        autoSceneId={autoResolved.scene.id}
        onClose={closePicker}
        onSelectAuto={() => void updateSeasonal((cur) => ({ ...cur, mode: "auto", pinnedSceneId: null }))}
        onSelectScene={(sceneId) =>
          void updateSeasonal((cur) => ({ ...cur, mode: "pinned", pinnedSceneId: sceneId }))
        }
      />

      <SeasonalPreviewModal
        open={previewOpen}
        initialSceneId={seasonal.mode === "pinned" && seasonal.pinnedSceneId ? seasonal.pinnedSceneId : resolved.scene.id}
        richness={seasonal.richness}
        reducedMotion={seasonal.reducedMotion}
        onClose={closePreview}
        onApplyScene={applySceneFromPreview}
      />
    </div>
  );
}
