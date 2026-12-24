import { uiText, useUiLocale } from "../../lib/i18n";
import { launcherSize, setLauncherSize, useMlinLauncherLayout } from "../../stores/mlin-launcher-layout";
import { Modal } from "../ui/Modal";
import { PartnerPicker } from "./cats/PartnerPicker";
import "./cats/cat-stage.css";

/** 悬浮形象的专属设置：只换形象与调尺寸，不含 Mlin 对话/助理配置。 */
export function MlinAppearanceModal({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element | null {
  useUiLocale();
  const { size } = useMlinLauncherLayout();
  if (!open) return null;
  return (
    <Modal onClose={onClose} overlayClassName="bg-black/35 p-4">
      <section role="dialog" aria-modal="true" aria-label={uiText("ui.Mlin.petSettings")} className="mlin-cat-picker">
        <button type="button" className="mlin-picker-close" aria-label={uiText("common.close")} onClick={onClose}>×</button>
        <PartnerPicker />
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
      </section>
    </Modal>
  );
}
