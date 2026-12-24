import { useEffect, useState } from "react";
import type { ModelReference, NativeAiSettings as Configuration } from "@shared/native-ai";
import { Select } from "../Select";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { modelDisplay } from "../../lib/provider-brands";

type Choice = ModelReference & { name: string };
const encode = (value?: ModelReference) => value ? JSON.stringify(value) : "";

export function NativeAiSettings({ onSavingChange, onDirtyChange }: {
  onSavingChange?: (saving: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
} = {}): JSX.Element {
  useUiLocale();
  const providers = useSettingsStore(state => state.apiProviders);
  const [models, setModels] = useState<Choice[]>([]);
  const [image, setImage] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => Promise.all([window.electronAPI.settings.get(), window.electronAPI.agent.nativeAiModels()])).then(([settings, catalog]) => {
      if (!active) return;
      setModels(catalog.image);
      setImage(encode(settings.nativeAi?.imageModel));
      setLoaded(true);
    }).catch(reason => { if (active) setError(String(reason instanceof Error ? reason.message : reason)); });
    return () => { active = false; };
  }, []);
  const choices = (items: Choice[], value: string) => {
    const result = [{ value: "", label: uiText("pi.notConfigured") },
      ...items.map(item => {
        const { label, icon } = modelDisplay(providers, { ...item, modelName: item.name });
        return { value: encode({ provider: item.provider, model: item.model }), label, icon };
      })];
    if (value && !result.some(item => item.value === value)) result.push({ value, label: uiText("pi.unavailable") });
    return result;
  };
  const save = async () => {
    setSaving(true); setError(""); setSaved(false);
    onSavingChange?.(true);
    try {
      const config: Configuration = image ? { imageModel: JSON.parse(image) as ModelReference } : {};
      await window.electronAPI.settings.set("nativeAi", config);
      await useSettingsStore.getState().loadFromElectron();
      setSaved(true);
      onDirtyChange?.(false);
    } catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { setSaving(false); onSavingChange?.(false); }
  };
  return (
    <section>
      <h3 className="text-sm font-medium text-text-secondary mb-2">{uiText("pi.nativeAi")}</h3>
      <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3 space-y-3">
        <label className="flex flex-col gap-2 text-xs text-text-secondary">
          <span>{uiText("pi.imageModel")}</span>
          <Select block value={image} disabled={!loaded || saving} options={choices(models, image)} onChange={v => { setImage(v); setSaved(false); onDirtyChange?.(true); }} />
        </label>
        <p className="text-[length:var(--text-2xs)] text-text-muted">{uiText("pi.imageHint")}</p>
        <button type="button" className="settings-action btn-accent" disabled={!loaded || saving} onClick={() => { void save(); }}>{uiText(saving ? "pi.saving" : "pi.save")}</button>
        {saved && <p role="status" className="text-xs text-success">{uiText("pi.saved")}</p>}
        {error && <p role="alert" className="text-xs text-danger">{
          error === "Image model is unavailable" ? uiText("pi.unavailable")
            : error.includes("nativeAiModels") ? uiText("pi.restartRequired") : error
        }</p>}
      </div>
    </section>
  );
}
