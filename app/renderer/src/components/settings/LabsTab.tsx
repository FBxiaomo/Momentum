import { uiText, useUiLocale } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { Toggle } from "../ui/Toggle";

/** 实验室：集中放置实验性的外观与交互开关。 */
export function LabsTab(): JSX.Element {
  useUiLocale();
  const labsNewUi = useSettingsStore((state) => state.labsNewUi);
  const setLabsNewUi = useSettingsStore((state) => state.setLabsNewUi);

  return (
    <div className="space-y-5">
      <section>
        <div className="settings-row">
          <div className="settings-row-copy">
            <h3 className="settings-row-label">{uiText("ui.LabsTab.newPages")}</h3>
            <p className="settings-row-description">{uiText("ui.LabsTab.newPagesHint")}</p>
          </div>
          <div className="settings-row-control">
            <Toggle checked={labsNewUi} ariaLabel={uiText("ui.LabsTab.newPages")} onChange={setLabsNewUi} />
          </div>
        </div>
      </section>
      <p className="text-xs text-text-secondary">{uiText("ui.LabsTab.experimentalNote")}</p>
    </div>
  );
}
