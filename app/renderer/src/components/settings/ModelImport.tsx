import { useState } from "react";
import type { ExtraModelCapability } from "@shared/platform-presets";
import { uiText } from "../../lib/i18n";
import { Checkbox } from "../ui/Checkbox";

/** 未识别到参数时的默认值：上下文取 128K 档，最大输出取设置中的最大档（128K）并以上下文封顶；添加后可在模型管理中调整。 */
const DEFAULT_CONTEXT_WINDOW = 131072;
const DEFAULT_MAX_OUTPUT = 131072;

export function ModelImport({ models, onAdd, onCancel }: {
  models: ExtraModelCapability[];
  onAdd: (models: ExtraModelCapability[]) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const [ids, setIds] = useState(new Set<string>());
  const filtered = models.filter(m => (m.name + " " + m.id).toLowerCase().includes(query.trim().toLowerCase()));
  const count = filtered.filter(m => ids.has(m.id)).length;
  const chosen = models.filter(m => ids.has(m.id));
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
      <button type="button" disabled={!filtered.length} className="flex-1 py-1 text-left"
        onClick={() => toggle(filtered, count !== filtered.length)}>{uiText("ui.catalog.all")} · {filtered.length}</button>
    </div>
    <div className="catalog-list">
      {filtered.map(item => {
        const limits = [item.contextWindow, item.maxTokens].filter((value): value is number => value !== undefined);
        return <div className="catalog-line" key={item.id}>
          <Checkbox checked={ids.has(item.id)} ariaLabel={item.name} onChange={value => toggle([item], value)} />
          <button type="button" className="catalog-name" title={item.id + " · " + item.name} onClick={() => toggle([item], !ids.has(item.id))}>
            <strong>{item.id}</strong>{item.name !== item.id && <small>{item.name}</small>}
          </button>
          {limits.length > 0 && <small>{limits.join(" / ")}</small>}
        </div>;
      })}
      {!filtered.length && <p className="catalog-note">{uiText("ui.ChatInput.noMatches")}</p>}
    </div>
    <div className="catalog-actions">
      <button type="button" className="settings-action" onClick={onCancel}>{uiText("common.cancel")}</button>
      <button type="button" disabled={!chosen.length} className="settings-action btn-accent" onClick={() => onAdd(chosen.map(item => {
        const contextWindow = item.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
        return { ...item, contextWindow, maxTokens: item.maxTokens ?? Math.min(DEFAULT_MAX_OUTPUT, contextWindow) };
      }))}>{uiText("ui.catalog.import")} · {chosen.length}</button>
    </div>
  </div>;
}
