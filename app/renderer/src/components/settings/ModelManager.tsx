import { thinkingLevelLabel } from "../../lib/thinking-options";
import { modelDisplayName } from "./model-display-name";
import { uiText, useUiLocale } from "../../lib/i18n";
/** 官方目录与自定义模型共用搜索和默认选择。仅自定义模型可编辑参数。 */

import { useEffect, useImperativeHandle, useState, type Ref } from "react";
import { normalizeExtraModels } from "@shared/platform-presets";
import type { ExtraModelCapability } from "@shared/platform-presets";
import { THINKING_ORDER, type ThinkingLevelValue } from "@shared/thinking-levels";
import { Select, type SelectOption } from "../Select";
import { Checkbox } from "../ui/Checkbox";
import { toast } from "../ui/Toast";

/** 官方目录模型（agent:getPiModels 返回值） */
export interface OfficialModelInfo {
  id: string;
  name: string;
  contextWindow: number;
}

/** 上下文窗口预设（自添加模型必填） */
const CTX_PRESETS: SelectOption[] = [
  { value: "1000000", label: "1M" },
  { value: "131072", label: "128K" },
  { value: "200000", label: "200K" },
  { value: "262144", label: "256K" },
  { value: "400000", label: "400K" },
  { value: "custom", get label() { return uiText("ui.ProjectFormTypes.custom"); } },
];

/** 最大输出预设 */
const MAX_OUT_PRESETS: SelectOption[] = [
  { value: "8192", label: "8K" },
  { value: "16384", label: "16K" },
  { value: "32768", label: "32K" },
  { value: "65536", label: "64K" },
  { value: "131072", label: "128K" },
  { value: "custom", get label() { return uiText("ui.ProjectFormTypes.custom"); } },
];

/** 可多选的思考档位（off 是「关闭思考」，不属于档位本身） */
const LEVELS = THINKING_ORDER.filter((l) => l !== "off");

/** token 数 → 预设下拉选中项（未命中预设则走「自定义」） */
function presetOf(value: number, presets: SelectOption[]): { sel: string; custom: string } {
  const hit = presets.find((p) => p.value === String(value));
  return hit ? { sel: hit.value, custom: "" } : { sel: "custom", custom: String(value) };
}

/** 下拉 + 自定义输入 → token 数；空 / 无效 → undefined（调用方按必填拦截） */
function resolveTokens(selected: string, custom: string): number | undefined {
  if (!selected) return undefined;
  const value = Number(selected === "custom" ? custom : selected);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** 勾选的档位 → thinkingLevelMap（未勾选写 null = 该档不可用；已勾选沿用原有标识，缺省用档位名） */
function buildLevelMap(
  selected: string[],
  prev?: Partial<Record<ThinkingLevelValue, string | null>>,
): Partial<Record<ThinkingLevelValue, string | null>> {
  const map: Partial<Record<ThinkingLevelValue, string | null>> = {};
  for (const level of LEVELS) {
    map[level] = selected.includes(level) ? (prev?.[level] ?? level) : null;
  }
  return map;
}

/** 列表行（渲染用，由 extraModels 聚合，全部为自添加模型） */
interface ModelRow {
  /** 请求标识（发给供应商，SDK Model.id） */
  id: string;
  /** 界面显示名 */
  name: string;
  entry?: ExtraModelCapability;
  /** 存量 string 条目（参数未声明，需补填） */
  legacy?: boolean;
  /** 原始条目引用（写回 extraModels 时定位替换/删除） */
  raw: string | ExtraModelCapability;
}

/** 编辑表单草稿（仅自添加模型，无「跟随官方」语义，全部布尔） */
interface Draft {
  /** 被编辑行的原请求标识 */
  editingId: string;
  /** 请求标识 */
  id: string;
  /** 界面显示名 */
  name: string;
  vision: boolean;
  reasoning: boolean;
  ctx: string;
  ctxCustom: string;
  maxOut: string;
  maxOutCustom: string;
  levels: string[];
  levelsTouched: boolean;
}

export type ModelEdits = { extraModels: Array<string | ExtraModelCapability>; model: string };
export interface ModelManagerProps {
  resolveRef: Ref<() => ModelEdits | undefined>;
  onEditing: (editing: boolean) => void;
  onDirty: () => void;
  fallbackIds: string[];
  isCustom: boolean;
  /** 官方目录（内置供应商）；null = 尚未加载。用于添加时重名拦截 */
  officialModels: OfficialModelInfo[] | null;
  /** 供应商的默认模型 ID。 */
  defaultModel: string;
  extraModels: Array<string | ExtraModelCapability>;
  providerId: string;
  onDefaultModelChange: (sdkId: string) => void;
  onChange: (next: { extraModels: Array<string | ExtraModelCapability> }) => void;
}

export function ModelManager({
  isCustom, officialModels, defaultModel, extraModels, providerId, resolveRef, onEditing, onDirty, fallbackIds,
  onDefaultModelChange, onChange,
}: ModelManagerProps): JSX.Element {
  useUiLocale();
  const [filter, setFilter] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [original, setOriginal] = useState<Draft | null>(null);

  const officialById = new Map((officialModels ?? []).map((m) => [m.id, m]));
  // 当前草稿的模型 id：能力按它读取（id 是输入框内容，用户改 id 就要重读）
  const draftId = draft?.id.trim() ?? "";
  /** 读取到的「模型本身支持的档位」（intrinsic）；不含 off。id 用于丢弃过期结果 */
  const [supported, setSupported] = useState<{ id: string; levels: string[] } | null>(null);
  useEffect(() => {
    if (!draftId) { setSupported(null); return; }
    let alive = true;
    // 防抖：id 逐字输入时不连发 IPC
    const timer = setTimeout(() => {
      // intrinsic = 不带用户声明的模型能力：运行时模型的档位表含已保存的勾选，读回来会自指
      void window.electronAPI.agent.getModelThinkingSupport(draftId, providerId, true).then(levels => {
        if (!alive) return;
        if (!levels) { setSupported(null); return; }
        const allowed = levels.filter(level => level !== "off");
        setSupported({ id: draftId, levels });
        setDraft(prev => {
          if (!prev || prev.id.trim() !== draftId) return prev;
          // 没手动改过 → 默认勾选全部支持的档位；改过 → 只剔除模型不支持的（不凭空改用户选择）
          const next = prev.levelsTouched ? prev.levels.filter(level => allowed.includes(level)) : allowed;
          return next.length === prev.levels.length && next.every(level => prev.levels.includes(level))
            ? prev
            : { ...prev, levels: next };
        });
      }).catch(() => { if (alive) setSupported(null); });
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [draftId, providerId]);

  const rows: ModelRow[] = normalizeExtraModels(extraModels).map((n) => ({
    id: n.id, name: n.name, entry: n.entry, raw: n.raw, legacy: !n.entry,
  }));

  /** 从列表行构建编辑草稿 */
  const draftOf = (row: ModelRow): Draft => {
    const entry = row.entry;
    const ctx = entry?.contextWindow !== undefined ? presetOf(entry.contextWindow, CTX_PRESETS) : { sel: "", custom: "" };
    const maxOut = entry?.maxTokens !== undefined ? presetOf(entry.maxTokens, MAX_OUT_PRESETS) : { sel: "", custom: "" };
    return {
      editingId: row.id, id: row.id, name: row.name,
      vision: entry?.input?.includes("image") ?? false,
      reasoning: entry?.reasoning ?? true,
      ctx: ctx.sel, ctxCustom: ctx.custom, maxOut: maxOut.sel, maxOutCustom: maxOut.custom,
      // 未声明档位时 SDK 默认全档可用（标识即档位名），按此回填
      levels: entry?.thinkingLevelMap
        ? Object.entries(entry.thinkingLevelMap).filter(([, v]) => v !== null).map(([k]) => k)
        : [...LEVELS],
      levelsTouched: !!entry?.thinkingLevelMap,
    };
  };

  const selectRow = (row: ModelRow) => {
    onEditing(true);
    const next = draftOf(row);
    setOriginal(next);
    setDraft(next);
  };
  const closeEdit = () => { onEditing(false); setDraft(null); };
  const resolveDraft = (): ModelEdits | undefined => {
    if (!draft || (draft.editingId && original && draft.id === original.id && draft.name === original.name
        && draft.ctx === original.ctx && draft.ctxCustom === original.ctxCustom && draft.maxOut === original.maxOut
        && draft.maxOutCustom === original.maxOutCustom && draft.reasoning === original.reasoning && draft.vision === original.vision
        && (!draft.levelsTouched || draft.levels === original.levels))) return { extraModels, model: defaultModel };
    const id = draft.id.trim();
    const name = draft.name.trim() || modelDisplayName(id);
    if (!id) { toast(uiText("ui.ModelManager.enterAModelId")); return; }
    const ctx = resolveTokens(draft.ctx, draft.ctxCustom);
    const maxOut = resolveTokens(draft.maxOut, draft.maxOutCustom);
    if (!ctx) { toast(uiText("ui.ModelManager.enterTheContextWindowSize")); return; }
    if (!maxOut) { toast(uiText("ui.ModelManager.enterTheMaximumOutputSize")); return; }
    if (rows.some((r) => r.id === id && r.id !== draft.editingId)) {
      toast(uiText("ui.ModelManager.modelIdAlreadyExists", { v0: id }));
      return;
    }
    // 请求标识撞官方目录 id 一律拒绝:官方模型参数以 SDK 为准,官方 API 才是该 id 的真相源,
    // 不留「换个请求 id 就能自定义参数」的绕行——改官方参数应等 SDK 更新。
    if (!isCustom && officialById.has(id)) {
      toast(uiText("ui.ModelManager.isAnOfficialModelNoNeedTo", { v0: id }));
      return;
    }
    const editingRow = rows.find((r) => r.id === draft.editingId);
    const entry: ExtraModelCapability = {
      id,
      name,
      contextWindow: ctx,
      maxTokens: maxOut,
      input: draft.vision === true ? ["text", "image"] : ["text"],
      reasoning: draft.reasoning === true,
    };
    const prevEntry = editingRow?.entry;
    if (draft.levelsTouched || prevEntry?.thinkingLevelMap) {
      entry.thinkingLevelMap = buildLevelMap(draft.levels, prevEntry?.thinkingLevelMap);
    }
    return {
      extraModels: editingRow
        ? extraModels.map(e => e === editingRow.raw ? entry : e)
        : [...extraModels, entry],
      model: !defaultModel || defaultModel === draft.editingId ? id : defaultModel,
    };
  };

  useImperativeHandle(resolveRef, () => resolveDraft);
  const saveDraft = () => {
    const next = resolveDraft();
    if (!next) return;
    onChange(next);
    onDefaultModelChange(next.model);
    setFilter("");
    closeEdit();
  };

  const deleteModel = () => {
    if (!draft) return;
    const removeRaws = new Set(rows.filter((r) => r.id === draft.editingId).map((r) => r.raw));
    if (removeRaws.size === 0) { closeEdit(); return; }
    onChange({ extraModels: extraModels.filter((e) => !removeRaws.has(e)) });
    const row = rows.find((r) => r.id === draft.editingId);
    if (row && defaultModel === row.id) onDefaultModelChange(choices.find(item => item.id !== row.id)?.id ?? "");
    closeEdit();
  };

  const reasoningOff = draft ? draft.reasoning === false : false;
  // 已读取到能力时：模型不支持的档位置灰不可点（否则会保存出无效映射）
  const supportedLevels = supported && supported.id === draftId ? supported.levels : null;

  const official = isCustom ? [] : officialModels ?? fallbackIds.map(id => ({ id, name: modelDisplayName(id), contextWindow: 0 }));
  const customIds = new Set(rows.map(row => row.id));
  const choices = [
    ...rows.map(row => ({ id: row.id, name: row.name, row, contextWindow: row.entry?.contextWindow })),
    ...official.filter(item => !customIds.has(item.id)).map(item => ({ ...item, row: undefined })),
  ];
  const visible = choices.filter(item => (item.name + " " + item.id).toLowerCase().includes(filter.trim().toLowerCase()));
  const current = choices.find(item => item.id === defaultModel);
  return (
    <div className="catalog-manager">
      {!draft && <>
        {current && <div className="catalog-default"><span>{uiText("ui.ProviderSettings.defaultModel")}</span>
          <strong className="truncate" title={current.id}>{current.name}</strong></div>}
        <div className="catalog-actions">
          {choices.length > 0 && <input type="search" className="em-input em-input-compact flex-1 min-w-0"
            value={filter} placeholder={uiText("ui.ChatInput.filterModels")} aria-label={uiText("ui.ChatInput.filterModels")}
            onChange={e => setFilter(e.target.value)} />}
          <button className="settings-action" type="button"
            onClick={() => selectRow({ id: "", name: "", raw: "", legacy: false })}>＋ {uiText("ui.catalog.manual")}</button>
        </div>
        {choices.length === 0 ? <div className="catalog-empty">
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
            <path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5" />
          </svg>
          <strong>{uiText("ui.ProviderSettings.noModelsAvailable")}</strong>
          <p>{uiText("ui.catalog.empty")}</p>
        </div> : <div className="catalog-list">
          {visible.map(item => <div className="catalog-line" key={item.id} data-selected={item.id === defaultModel}>
            <button type="button" className="catalog-name" aria-pressed={item.id === defaultModel}
              title={uiText("ui.catalog.makeDefault") + " · " + item.id}
              onClick={() => { onDirty(); onDefaultModelChange(item.id); }}>
              <strong>{item.name}</strong>
              {item.name !== item.id && <small>{item.id}</small>}
            </button>
            <small>{item.contextWindow ? Math.round(item.contextWindow / 1000) + "K" : uiText("ui.catalog.missing")}</small>
            {item.row && <button type="button" className="settings-action settings-action--compact" data-tone="quiet"
              onClick={() => selectRow(item.row!)}>{uiText("menu.edit")}</button>}
          </div>)}
          {!visible.length && <p className="catalog-note">{uiText("ui.ChatInput.noMatches")}</p>}
        </div>}
        {choices.length > 0 && <p className="catalog-note">{uiText("ui.catalog.makeDefault")}</p>}
      </>}

      {/* 参数编辑表单：唯一编辑入口（保存 / 取消 / 删除） */}
      {draft && (
        <div className="catalog-editor" onChange={onDirty} onClickCapture={event => { if ((event.target as Element).closest('[role="checkbox"], label.cursor-pointer')) onDirty(); }}>
          <strong>{uiText(draft.editingId ? "ui.ModelManager.editModel" : "ui.catalog.manual")}</strong>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[length:var(--text-2xs)] text-text-secondary block mb-1 em-required">{uiText("ui.ModelManager.modelId")}</label>
              <input
                className="em-input em-input-compact w-full h-8 px-2.5 text-xs text-text-primary"
                placeholder={uiText("ui.ModelManager.eGDeepseekV4Flash")}
                value={draft.id}
                onChange={(e) => setDraft({ ...draft, id: e.target.value })}
              />
              <p className="text-[length:var(--text-2xs)] text-text-muted mt-1">{uiText("ui.ModelManager.identifierSentToTheProvider")}</p>
            </div>
            <div>
              <label className="text-[length:var(--text-2xs)] text-text-secondary block mb-1">{uiText("ui.ModelManager.modelName")}</label>
              <input
                className="em-input em-input-compact w-full h-8 px-2.5 text-xs text-text-primary"
                placeholder={modelDisplayName(draftId) || uiText("ui.catalog.optional")}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[length:var(--text-2xs)] text-text-secondary block mb-1 em-required">{uiText("ui.ModelManager.contextWindow")}</label>
              {/* 下拉按内容宽度(不撑满),选「自定义」时输入框占用右侧空出的位置 */}
              <div className="flex items-center gap-1.5">
                <Select
                  className="shrink-0 [&>button]:h-8 [&>button]:text-xs"
                  placeholder={uiText("ui.ModelManager.choose")}
                  value={draft.ctx}
                  onChange={(v: string) => { onDirty(); setDraft({ ...draft, ctx: v }); }}
                  options={CTX_PRESETS}
                />
                {draft.ctx === "custom" && (
                  <input
                    className="em-input em-input-compact flex-1 min-w-0 h-8 px-2 text-xs text-text-primary"
                    placeholder={uiText("ui.ModelManager.contextWindowExample")}
                    value={draft.ctxCustom}
                    onChange={(e) => setDraft({ ...draft, ctxCustom: e.target.value })}
                  />
                )}
              </div>
            </div>
            <div>
              <label className="text-[length:var(--text-2xs)] text-text-secondary block mb-1 em-required">{uiText("ui.ModelManager.maximumOutput")}</label>
              <div className="flex items-center gap-1.5">
                <Select
                  className="shrink-0 [&>button]:h-8 [&>button]:text-xs"
                  placeholder={uiText("ui.ModelManager.choose")}
                  value={draft.maxOut}
                  onChange={(v: string) => { onDirty(); setDraft({ ...draft, maxOut: v }); }}
                  options={MAX_OUT_PRESETS}
                />
                {draft.maxOut === "custom" && (
                  <input
                    className="em-input em-input-compact flex-1 min-w-0 h-8 px-2 text-xs text-text-primary"
                    placeholder={uiText("ui.ModelManager.outputLimitExample")}
                    value={draft.maxOutCustom}
                    onChange={(e) => setDraft({ ...draft, maxOutCustom: e.target.value })}
                  />
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-1.5 text-[length:var(--text-2xs)] text-text-secondary cursor-pointer"
              onClick={() => setDraft({ ...draft, vision: !draft.vision })}>
              <Checkbox
                checked={draft.vision}
                onChange={(next) => setDraft({ ...draft, vision: next })}
              />
              {uiText("ui.ModelManager.imageInput")}</label>
            <label className="flex items-center gap-1.5 text-[length:var(--text-2xs)] text-text-secondary cursor-pointer"
              onClick={() => setDraft({ ...draft, reasoning: !draft.reasoning })}>
              <Checkbox
                checked={draft.reasoning}
                onChange={(next) => setDraft({ ...draft, reasoning: next })}
              />
              {uiText("ui.ModelManager.reasoningModel")}</label>
          </div>

          <div>
            <label className="text-[length:var(--text-2xs)] text-text-secondary block mb-1">{uiText("ui.ModelManager.thinkingLevels")}</label>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              {LEVELS.map((level) => {
                const locked = reasoningOff || (supportedLevels !== null && !supportedLevels.includes(level));
                const toggle = () => {
                  if (locked) return;
                  const next = !draft.levels.includes(level);
                  setDraft({
                    ...draft,
                    levelsTouched: true,
                    levels: next
                      ? [...draft.levels, level]
                      : draft.levels.filter((l) => l !== level),
                  });
                };
                return (
                  <label
                    key={level}
                    className={`flex items-center gap-1.5 text-[length:var(--text-2xs)] ${locked ? "text-text-muted cursor-not-allowed" : "text-text-secondary cursor-pointer"}`}
                    onClick={toggle}
                  >
                    <Checkbox
                      checked={draft.levels.includes(level)}
                      disabled={locked}
                      onChange={() => toggle()}
                    />
                    {thinkingLevelLabel(level)}
                  </label>
                );
              })}
            </div>
            <p className="text-[length:var(--text-2xs)] text-text-muted mt-1">
              {reasoningOff ? uiText("ui.ModelManager.reasoningDisabledThinkingLevelsDoNotApply") : uiText("ui.ModelManager.levelIdentifiersVaryByProviderInvalidValues")}
            </p>
          </div>

          <div className="flex items-center justify-between">
            <button
              type="button"
              className="settings-action" data-tone="danger"
              style={{ visibility: draft.editingId ? "visible" : "hidden" }} onClick={deleteModel}
            >{uiText("ui.AgentTemplateSettings.delete")}</button>
            <div className="flex gap-2">
              <button
                type="button"
                className="settings-action" data-tone="quiet"
                onClick={closeEdit}
              >{uiText("common.cancel")}</button>
              <button
                type="button"
                className="settings-action" data-tone="accent"
                onClick={saveDraft}
              >{uiText("ui.catalog.apply")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
