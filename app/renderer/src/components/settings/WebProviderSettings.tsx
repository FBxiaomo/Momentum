import { useEffect, useState } from "react";
import {
  WEB_ACCESS_PROVIDERS, WEB_FETCH_PROVIDERS,
  type WebAccessApi, type WebAccessChange, type WebAccessProvider, type WebAccessSettings, type WebFetchProvider,
} from "@shared/web-access";
import { uiText } from "../../lib/i18n";

const keyLinks: Record<WebAccessProvider, string> = {
  tavily: "https://app.tavily.com/home",
  deepseek: "https://platform.deepseek.com/api_keys",
  baidu: "https://console.bce.baidu.com/qianfan/ais/console/apiKey",
  doubao: "https://console.volcengine.com/search-infinity/api-key",
};

function providerName(provider: WebAccessProvider): string {
  return uiText(`web.provider.${provider}`);
}

export function WebProviderSettings({ api }: { api: WebAccessApi }): JSX.Element {
  const [settings, setSettings] = useState<WebAccessSettings>();
  const [provider, setProvider] = useState<WebAccessProvider>("tavily");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void api.get().then(next => {
      if (!active) return;
      setSettings(next);
      setProvider(next.provider);
      setKey(next.keys[next.provider]);
    }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [api]);

  const save = async (change?: WebAccessChange) => {
    setBusy(true);
    setError(false);
    try {
      const next = change ? await api.update(change) : await api.useDeepSeekKey();
      if (!next) { setError(true); return; }
      setSettings(next);
      if (!change || change.action === "saveKey") setKey(next.keys[provider]);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return <div className="space-y-2">
    {settings && <fieldset className="space-y-2" disabled={busy}>
      <label className="flex items-center justify-between gap-2">
        {uiText("web.searchProvider")}
        <select className="em-input px-2 py-1" value={settings.provider} onChange={event => void save({ action: "select", provider: event.target.value as WebAccessProvider })}>
          {WEB_ACCESS_PROVIDERS.map(id => <option key={id} value={id}>{providerName(id)}</option>)}
        </select>
      </label>
      <label className="flex items-center justify-between gap-2">
        {uiText("web.fetchProvider")}
        <select className="em-input px-2 py-1" value={settings.fetchProvider} onChange={event => void save({ action: "selectFetch", provider: event.target.value as WebFetchProvider })}>
          {WEB_FETCH_PROVIDERS.map(id => <option key={id} value={id}>{id === "off" ? uiText("web.off") : providerName(id)}</option>)}
        </select>
      </label>
      <div className="flex gap-2">
        <select aria-label="API Key" className="em-input px-2 py-1" value={provider} onChange={event => {
          const id = event.target.value as WebAccessProvider;
          setProvider(id);
          setKey(settings.keys[id]);
        }}>
          {WEB_ACCESS_PROVIDERS.map(id => <option key={id} value={id}>{providerName(id)}</option>)}
        </select>
        <input aria-label={providerName(provider) + " API Key"} type="password" autoComplete="off" placeholder="API Key" className="em-input min-w-0 flex-1 px-2 py-1" value={key} onChange={event => setKey(event.target.value)} />
        <button type="button" className="sb-tab" disabled={key.trim() === settings.keys[provider]} onClick={() => void save({ action: "saveKey", provider, key })}>{uiText("common.confirm")}</button>
      </div>
      <div className="flex flex-wrap gap-3">
        <a href={keyLinks[provider]} target="_blank" rel="noreferrer" className="text-accent hover:underline">{uiText("web.getKey")}</a>
        {provider === "deepseek" && <button type="button" className="text-accent hover:underline" onClick={() => void save()}>{uiText("web.importDeepSeek")}</button>}
      </div>
    </fieldset>}
    {error && <p role="alert" className="text-danger">{uiText("web.settingsError")}</p>}
  </div>;
}
