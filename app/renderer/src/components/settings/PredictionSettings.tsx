import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { predictionModelKey, type PredictionModel } from "@shared/composer-prediction";
import type { ModelReference } from "@shared/native-ai";
import { modelDisplay } from "../../lib/provider-brands";
import { useSettingsStore } from "../../stores/settings-store";
import { Select } from "../Select";
import { useTabStore } from "../../stores/tab-store";
import type { PredictionResult } from "@shared/composer-prediction";
import { Toggle } from "../ui/Toggle";

type Entry = ModelReference & { name: string };

export function PredictionSettings() {
  const { t } = useTranslation();
  const id = useId();
  const { composerPredictions: enabled, composerPredictionModel: choice, apiProviders,
    setComposerPredictions, setComposerPredictionModel } = useSettingsStore();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async (value: boolean | PredictionModel) => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      if (typeof value === "boolean") await setComposerPredictions(value);
      else await setComposerPredictionModel(value);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  const fixed = enabled && choice.mode === "fixed";
  const [catalog, setCatalog] = useState<Entry[] | null>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!fixed) return;
    let active = true;
    setCatalog(undefined);
    void Promise.resolve().then(() => window.electronAPI.agent.nativeAiModels("chat")).then(result => {
      if (active) setCatalog(result.chat);
    }, () => { if (active) setCatalog(null); });
    return () => { active = false; };
  }, [fixed, reload, apiProviders]);
  const options = useMemo(() => (catalog ?? []).map(item => {
    const target = { provider: item.provider, model: item.model };
    const { label, icon } = modelDisplay(apiProviders, { ...target, modelName: item.name });
    return { value: predictionModelKey({ mode: "fixed", target }), label, icon, target };
  }), [catalog, apiProviders]);
  const key = predictionModelKey(choice);
  const selected = options.find(option => option.value === key);
  const missing = fixed && choice.target && catalog && !selected;
  const sessionId = useTabStore(state => {
    const tab = state.tabs.find(tab => tab.id === state.activeTabId);
    return tab?.type === "chat" && !tab.isMlin ? tab.sessionId : undefined;
  });
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<PredictionResult>();
  const pending = useRef<string | undefined>(undefined);
  const testSession = fixed ? undefined : sessionId;
  useEffect(() => {
    setResult(undefined);
    setTesting(false);
    return () => {
      const requestId = pending.current;
      pending.current = undefined;
      if (requestId) void window.electronAPI.cancelPrediction(requestId).catch(() => undefined);
    };
  }, [key, enabled, testSession]);
  const runTest = async () => {
    if (pending.current) return;
    const requestId = crypto.randomUUID();
    pending.current = requestId;
    setResult(undefined);
    setTesting(true);
    try {
      const report = await window.electronAPI.testPrediction({ requestId, sessionId: testSession, modelKey: key });
      if (pending.current === requestId) setResult(report);
    } catch {
      if (pending.current === requestId) setResult({ outcome: "failed", text: "", elapsedMs: 0 });
    } finally {
      if (pending.current === requestId) {
        pending.current = undefined;
        setTesting(false);
      }
    }
  };

  return <>
    <div className="settings-row">
      <div className="settings-row-copy">
        <p className="settings-row-label">{t("settings.composerPredictions")}</p>
        <p className="settings-row-description">{t("settings.composerPredictionsHint")}</p>
        {failed && <p role="alert" className="text-xs text-danger">{t("settings.saveFailed")}</p>}
      </div>
      <Toggle ariaLabel={t("settings.composerPredictions")} checked={enabled} disabled={saving}
        onChange={value => void save(value)} />
    </div>
    {enabled && <div className="settings-row">
      <div className="settings-row-copy">
        <label htmlFor={id} className="settings-row-label">{t("settings.predictionModel")}</label>
        <p className="settings-row-description" id={id + "-hint"}>
          {fixed ? t("settings.predictionFixedHint") : t("settings.predictionSessionHint")}
        </p>
      </div>
      <div className="settings-row-control">
        <Select id={id} aria-describedby={id + "-hint"} block disabled={saving} value={choice.mode}
          options={[{ value: "session", label: t("settings.predictionSession") }, { value: "fixed", label: t("settings.predictionFixed") }]}
          onChange={mode => { if (mode !== choice.mode) void save({ mode: mode === "fixed" ? "fixed" : "session" }); }} />
      </div>
    </div>}
    {fixed && <div className="settings-row">
      <div className="settings-row-copy">
        <label htmlFor={id + "-model"} className="settings-row-label">{t("settings.predictionTarget")}</label>
        <p role="status" className="settings-row-description" id={id + "-status"}>
          {catalog === undefined ? t("settings.predictionLoading")
            : catalog === null ? t("settings.predictionLoadFailed")
            : missing ? t("settings.predictionUnavailable")
            : !options.length ? t("settings.predictionNoModels")
            : !selected ? t("settings.predictionPending") : t("settings.predictionNoFallback")}
        </p>
      </div>
      <div className="settings-row-control" title={selected?.label}>
        <Select id={id + "-model"} aria-describedby={id + "-status"} block disabled={saving || !options.length}
          value={selected?.value ?? ""} options={options}
          placeholder={choice.target ? modelDisplay(apiProviders, choice.target).label : t("ui.ProviderSettings.chooseModel")}
          onChange={value => {
            const item = options.find(option => option.value === value);
            if (item && value !== key) void save({ mode: "fixed", target: item.target });
          }} />
        {catalog === null && <button type="button" className="settings-action mt-1" onClick={() => setReload(current => current + 1)}>
          {t("ui.ErrorBoundary.reload")}
        </button>}
      </div>
    </div>}
    {enabled && <div className="settings-row">
      <div className="settings-row-copy">
        <p className="settings-row-label">{t("settings.predictionTest")}</p>
        <p className="settings-row-description">{t(!fixed && !testSession ? "settings.predictionNeedChat" : "settings.predictionTestHint")}</p>
        <div role="status" className="text-xs mt-1">
          {result && <>
            <p>{result.text || t("settings.predictionResult." + result.outcome)}</p>
            <p className="settings-row-description">
              {result.model && result.model + " · "}{result.elapsedMs} ms
              {result.inputTokens !== undefined && <> · {t("settings.predictionUsage", { input: result.inputTokens, output: result.outputTokens })}</>}
              {result.thinkingTokens !== undefined && <> · {t("settings.predictionThinking", { count: result.thinkingTokens })}</>}
            </p>
          </>}
        </div>
      </div>
      <button type="button" className="settings-action" onClick={() => void runTest()}
        disabled={testing || saving || (fixed ? !selected : !testSession)}>
        {t(testing ? "settings.predictionTesting" : "settings.predictionTestButton")}
      </button>
    </div>}
  </>;
}
