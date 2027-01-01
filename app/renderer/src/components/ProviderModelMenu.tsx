import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { uiText, useUiLocale } from "../lib/i18n";
import { motionAllowed, motionTiming } from "../lib/material-motion";
import { providerDisplayName, providerIcon } from "../lib/provider-brands";
import { ProviderMark } from "./ui/ProviderLogo";
import { extraModelLabels, officialModelLabels, useSettingsStore } from "../stores/settings-store";
import { isCompositionKey, navigateMenu } from "./ui/menu";

export type ChooseModel = (model: string, provider?: string, label?: string, previousLabel?: string) => void | Promise<void>;

function Arrow({ direction }: { direction: "back" | "next" | "down" }) {
  return <svg className="shrink-0" width="15" height="15" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={direction === "back" ? "m15 6-6 6 6 6" : direction === "next" ? "m9 6 6 6-6 6" : "m6 9 6 6 6-6"} />
  </svg>;
}

/** 全局目录仅对应默认厂商，独立会话使用自己的官方名称和自定义别名。 */
export function useProviderLabels(id?: string) {
  const data = useSettingsStore(s => s.apiProviders);
  const defaults = useSettingsStore(s => s.modelLabels);
  const config = id && id !== data?.current ? data?.configs[id] : undefined;
  const [catalog, setCatalog] = useState<{ id: string; labels: Record<string, string> }>();
  useEffect(() => {
    if (!config) return;
    let alive = true;
    void officialModelLabels(config).then(labels => {
      if (alive) setCatalog({ id: config.id, labels });
    });
    return () => { alive = false; };
  }, [config]);
  if (!id || id === data?.current) return defaults;
  return { ...(catalog?.id === id ? catalog.labels : {}), ...extraModelLabels(config) };
}

/** 浏览供应商只改弹层内的状态。选定模型后才由会话执行切换。 */
export function ProviderModelMenu({ chatModel, providerId, modelLabels, onModelChange, onReselect, children }: {
  chatModel: string;
  providerId?: string;
  modelLabels?: Record<string, string>;
  onModelChange: ChooseModel;
  onReselect: () => void;
  children: ReactNode;
}) {
  useUiLocale();
  const data = useSettingsStore(s => s.apiProviders);
  const available = useSettingsStore(s => s.availableModels);
  const [preview, setPreview] = useState<string>();
  const [directory, setDirectory] = useState(false);
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  const size = useRef<{ height: number; transition?: Animation }>(undefined);
  const providers = Object.values(data?.configs ?? {});
  const current = providerId ?? data?.current ?? undefined;
  const provider = (preview && data?.configs[preview]) || (current && data?.configs[current]) || providers[0];
  const providerName = provider && providerDisplayName(provider);
  const browsing = !!provider && provider.id !== current;
  const models = provider?.models ?? available;
  const previewLabels = useProviderLabels(browsing || !modelLabels ? provider?.id : undefined);
  const names = browsing || !modelLabels ? previewLabels : modelLabels;
  const title = uiText("ui.ChatInput.providers");
  const search = uiText(directory ? "ui.ChatInput.filterProviders" : "ui.ChatInput.filterModels");
  const filter = query.trim().toLowerCase();
  const matches = (name: string, id: string) => !filter || name.toLowerCase().includes(filter) || id.toLowerCase().includes(filter);
  const rows = directory ? providers.filter(p => matches(providerDisplayName(p), p.id)) : [];
  const options = directory ? [] : models.filter(id => matches(names[id] ?? id, id));

  // 目录切换仅过渡外框高度。筛选复用同一个滚动区，输入每个字不再重播入场。
  useLayoutEffect(() => {
    const popup = section.current?.closest<HTMLElement>(".model-thinking-popover");
    if (!popup || popup.inert) return;
    const previous = size.current;
    const from = previous?.transition?.playState === "running" ? popup.offsetHeight : previous?.height;
    previous?.transition?.cancel();
    const height = popup.offsetHeight;
    size.current = { height };
    if (from && from !== height && motionAllowed(popup)) {
      size.current.transition = popup.animate([{ height: `${from}px` }, { height: `${height}px` }], motionTiming(popup).spatialTrack);
    }
  }, [directory, provider?.id]);
  useLayoutEffect(() => () => size.current?.transition?.cancel(), []);

  useLayoutEffect(() => {
    const panel = section.current;
    if (!panel || pending || panel.closest("[inert]")) return;
    const target = panel.querySelector<HTMLElement>('[aria-selected="true"], [aria-current="true"]')
      ?? panel.querySelector<HTMLElement>(".model-thinking-list button") ?? panel.querySelector("button");
    target?.focus({ preventScroll: true });
    const list = panel.querySelector<HTMLElement>(".model-thinking-list");
    if (list && target && list.contains(target)) {
      list.scrollTop = Math.max(0, target.offsetTop + target.offsetHeight - list.clientHeight);
    }
  }, [directory, provider?.id, pending]);

  function showDirectory(show: boolean) {
    setQuery("");
    setDirectory(show);
  }

  async function select(id: string) {
    if (pending) return;
    if (!browsing && id === chatModel) return onReselect();
    setPending(true);
    try {
      await onModelChange(id, provider?.id, names[id] ?? id);
      setQuery("");
    } finally {
      setPending(false);
    }
  }

  return <>
    <div ref={section} className="model-thinking-section" aria-busy={pending} onKeyDown={event => {
      if (event.key === "Escape" && !isCompositionKey(event.nativeEvent) && (query || directory || browsing)) {
        event.preventDefault();
        event.stopPropagation();
        if (query) setQuery("");
        else if (directory) showDirectory(false);
        else setPreview(undefined);
      }
    }}>
      {provider && <button type="button" className="md-menu-item provider-switch" aria-disabled={pending || undefined}
        aria-label={directory ? uiText("common.back") : title + " · " + providerName}
        title={directory ? uiText("common.back") : providerName}
        onClick={() => { if (!pending) showDirectory(!directory); }}>
        {directory ? <Arrow direction="back" /> : <ProviderMark icon={providerIcon(provider)} />}
        <span className="truncate flex-1">{directory ? title : providerName}</span>
        <span className="provider-count">{directory ? providers.length : models.length}</span>
        {!directory && <Arrow direction="down" />}
      </button>}
      {(directory ? providers.length : models.length) > 7 && <input type="search" className="provider-search"
        placeholder={search} aria-label={search} value={query} readOnly={pending}
        onChange={event => { if (!pending) setQuery(event.target.value); }} onKeyDown={event => {
          if (isCompositionKey(event.nativeEvent) || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
          event.preventDefault();
          const buttons = section.current?.querySelectorAll<HTMLButtonElement>(".model-thinking-list button");
          buttons?.[event.key === "ArrowDown" ? 0 : buttons.length - 1]?.focus();
        }} />}
      <div className="model-thinking-list"
        role={directory ? "group" : "listbox"} onKeyDown={navigateMenu} aria-label={directory ? title : uiText("settings.providers")}>
        {rows.map(p => <button key={p.id} type="button" className="md-menu-item provider-row" title={providerDisplayName(p)}
          aria-current={p.id === provider?.id} aria-disabled={pending || undefined}
          onClick={() => { if (pending) return; setPreview(p.id); showDirectory(false); }}>
          <ProviderMark icon={providerIcon(p)} />
          <span className="truncate flex-1">{providerDisplayName(p)}</span>
          {p.id === current && <span className="provider-current">{uiText("ui.ProviderSettings.current")}</span>}
          <span className="provider-count">{p.models.length}</span>
          <Arrow direction="next" />
        </button>)}
        {options.map(id => {
          const selected = !browsing && id === chatModel;
          return <button key={id} type="button" role="option" aria-selected={selected} aria-disabled={pending || undefined}
            title={names[id] ?? id} className="md-menu-item model-thinking-option" onClick={() => void select(id)}>
            <span className="truncate">{names[id] ?? id}</span>
            {selected && <svg className="shrink-0 text-accent" width="14" height="14" viewBox="0 0 24 24"
              fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
              aria-label={uiText("ui.ChatInput.selected")}><path d="m5 12 4 4L19 6" /></svg>}
          </button>;
        })}
        {!rows.length && !options.length && <div className="model-thinking-empty" role="status">
          {uiText(filter ? "ui.ChatInput.noMatches" : "ui.ChatInput.noModelsAvailable")}
        </div>}
      </div>
    </div>
    {!directory && (browsing
      ? models.length > 0 && <div className="provider-hint">{uiText("ui.ChatInput.providerHint")}</div>
      : children)}
  </>;
}
