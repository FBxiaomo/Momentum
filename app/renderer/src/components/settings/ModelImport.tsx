import { useState } from "react";
import type { ExtraModelCapability } from "@shared/platform-presets";
import { uiText } from "../../lib/i18n";
import { ProviderNumberField } from "./ProviderNumberField";
import { Checkbox } from "../ui/Checkbox";

export function ModelImport({ models, onAdd, onCancel }: {
  models: ExtraModelCapability[];
  onAdd: (models: ExtraModelCapability[]) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const [ids, setIds] = useState(new Set<string>());
  const [context, setContext] = useState("");
  const [output, setOutput] = useState("");
  const filtered = models.filter(m => (m.name + " " + m.id).toLowerCase().includes(query.trim().toLowerCase()));
  const count = filtered.filter(m => ids.has(m.id)).length;
  const chosen = models.filter(m => ids.has(m.id));
  const needContext = chosen.some(m => !m.contextWindow);
  const needOutput = chosen.some(m => !m.maxTokens);
  const valid = (value: string) => Number.isSafeInteger(Number(value)) && Number(value) > 0;
  const ready = chosen.length && (!needContext || valid(context)) && (!needOutput || valid(output));
  function toggle(items: ExtraModelCapability[], checked: boolean) {
    const next = new Set(ids);
    for (const item of items) {
      if (checked) next.add(item.id); else next.delete(item.id);
    }
    setIds(next);
  }

  return <div className="catalog-import">
    <input type="search" className="em-input em-input-compact" value={query} onChange={e => setQuery(e.target.value)}
      aria-label={uiText("ui.ChatInput.filterModels")} placeholder={uiText("ui.ChatInput.filterModels")} />
    <div className="catalog-line">
      <Checkbox checked={count ? count === filtered.length || null : false} disabled={!filtered.length}
        ariaLabel={uiText("ui.catalog.all")} onChange={value => toggle(filtered, value)} />
      <span>{uiText("ui.catalog.all")} · {filtered.length}</span>
    </div>
    <div className="catalog-list">
      {filtered.map(item => <div className="catalog-line" key={item.id}>
        <Checkbox checked={ids.has(item.id)} ariaLabel={item.name} onChange={value => toggle([item], value)} />
        <button type="button" className="catalog-name" title={item.id} onClick={() => toggle([item], !ids.has(item.id))}>
          <strong>{item.name}</strong>{item.name !== item.id && <small>{item.id}</small>}
        </button>
        <small>{item.contextWindow && item.maxTokens ? item.contextWindow + " / " + item.maxTokens : uiText("ui.catalog.missing")}</small>
      </div>)}
      {!filtered.length && <p className="catalog-note">{uiText("ui.ChatInput.noMatches")}</p>}
    </div>
    {(needContext || needOutput) && <>
      <p className="catalog-note">{uiText("ui.catalog.fill")}</p>
      <div className="catalog-limits">
        {needContext && <ProviderNumberField label={uiText("ui.ModelManager.contextWindow")} value={context} onChange={setContext} />}
        {needOutput && <ProviderNumberField label={uiText("ui.ModelManager.maximumOutput")} value={output} onChange={setOutput} />}
      </div>
    </>}
    <div className="catalog-actions">
      <button type="button" className="settings-action" onClick={onCancel}>{uiText("common.cancel")}</button>
      <button type="button" disabled={!ready} className="settings-action btn-accent" onClick={() => onAdd(chosen.map(item => ({
        ...item, contextWindow: item.contextWindow ?? Number(context), maxTokens: item.maxTokens ?? Number(output),
      })))}>{uiText("ui.catalog.import")} · {chosen.length}</button>
    </div>
  </div>;
}
