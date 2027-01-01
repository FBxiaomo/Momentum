import { uiText, useUiLocale } from "../../lib/i18n";
import { launcherSize, setLauncherSize, useMlinLauncherLayout } from "../../stores/mlin-launcher-layout";
import { PartnerDialog } from "./cats/PartnerPicker";
import "./cats/cat-stage.css";

/** 悬浮形象的专属设置：只换形象与调尺寸，不含 Mlin 对话/助理配置。 */
export function MlinAppearanceModal({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element | null {
  useUiLocale();
  const { size } = useMlinLauncherLayout();
  return (
    <PartnerDialog open={open} onClose={onClose} title={uiText("ui.Mlin.petSettings")}>
      <div className="mlin-pet-size-row">
        <label htmlFor="mlin-pet-size">{uiText("ui.Mlin.petSizeLabel")}</label>
        <input
          id="mlin-pet-size"
          type="range"
          min={launcherSize.min}
          max={launcherSize.max}
          step={launcherSize.step}
          value={size}
          onChange={event => setLauncherSize(Number(event.target.value))}
        />
        <span>{size}</span>
      </div>
    </PartnerDialog>
  );
}
