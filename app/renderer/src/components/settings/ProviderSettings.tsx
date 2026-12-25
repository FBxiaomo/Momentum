import { RequestPolicySettings } from "./RequestPolicySettings";
import { requestPolicy, type RequestPolicy } from "@shared/request-policy";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { ProviderUsagePreview } from "./ProviderUsagePreview";
import { uiText, useUiLocale, appText } from "../../lib/i18n";
import { useState, useEffect, useId, useRef, forwardRef, useImperativeHandle } from "react";
import { useSettingsStore } from "../../stores/settings-store";
import { getPreset, normalizeExtraModels } from "@shared/platform-presets";
import type { ApiProvidersData, ProviderConfig, ExtraModelCapability } from "@shared/platform-presets";
import type { ProviderAuthType } from "@shared/provider-auth";
import { Select } from "../Select";
import { ProviderLogo } from "../ui/ProviderLogo";
import { Modal } from "../ui/Modal";
import { BRAND_BY_PI_ID, providerDisplayName, providerIcon, providerSelectOptions } from "../../lib/provider-brands";
import { authModeView } from "../../lib/auth-mode";
import { toast } from "../ui/Toast";
import { confirmDialog } from "../ui/ConfirmDialog";
import "./provider-layout.css";
import { ModelImport } from "./ModelImport";
import { modelDisplayName } from "./model-display-name";
import { ModelManager, type ModelEdits, type OfficialModelInfo } from "./ModelManager";
import { ACCOUNT_LOGIN_HINTS, ProviderAccountAuth, useProviderAuthStatus } from "./ProviderAccountAuth";
import { SelectionIndicator } from "../ui/SelectionIndicator";
import { useDiscardChanges } from "./useDiscardChanges";

export interface ProviderFormHandle {
  /** 校验并保存;成功返回 true(内部已调 onSave),失败(校验不过)返回 false */
  save: () => Promise<boolean>;
}

export interface ProviderFormProps {
  onSave: (cfg: ProviderConfig) => void | Promise<void>;
  onCancel?: () => void;
  initial?: ProviderConfig | null;
  /** 隐藏表单自带的底部保存条(宿主自带操作栏时用,如独立弹窗) */
  bare?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  onImportChange?: (busy: boolean) => void;
}

/** 认证方式分段（只对支持账号登录的供应商渲染） */
const AUTH_MODE_OPTIONS: ReadonlyArray<{ id: ProviderAuthType; label: string }> = [
  { id: "api_key", label: "API Key" },
  { id: "oauth", get label() { return uiText("ui.ProviderSettings.accountLogin"); } },
];

/** SDK api 类型 → 展示文案(未知类型原样显示) */
function apiTypeLabel(api: string): string {
  const map: Record<string, string> = {
    "anthropic-messages": "Anthropic Messages",
    "openai-completions": "OpenAI Completions",
    "openai-responses": "OpenAI Responses",
    "google-generative-ai": "Google Gemini",
    "google-vertex": "Google Vertex",
    "mistral-conversations": "Mistral",
    "openai-codex-responses": "OpenAI Codex",
  };
  return map[api] ?? api;
}

export const ProviderForm = forwardRef<ProviderFormHandle, ProviderFormProps>(
  function ProviderForm({ onSave, onCancel, initial, bare, onDirtyChange, onSavingChange, onImportChange }: ProviderFormProps, ref) {
  useUiLocale();
  const fieldId = useId();
  const [saving, setSaving] = useState(false);
  const pendingSave = useRef(false);
  const markDirty = () => onDirtyChange?.(true);
  const [presetId, setPresetId] = useState<string>(initial?.presetId || "custom");
  const preset = getPreset(presetId);
  const isCustom = presetId === "custom" || initial?.presetId === "custom";

  const [name, setName] = useState(initial?.name || "");
  const nameEdited = useRef(Boolean(initial?.name));
  const [apiKey, setApiKey] = useState(initial?.apiKey || "");
  const [policy, setPolicy] = useState(() => requestPolicy(initial?.requestPolicy));
  const [model, setModel] = useState(initial?.model || "");
  // 认证方式：**只显示该供应商真正支持的那一种**（判据见 lib/auth-mode.ts）。
  // 两种都支持 → 给分段；只支持账号登录（OpenAI Codex）→ 不给分段、直接进登录界面；
  // 只支持 API Key → 整段不出现。
  // 不能拿本地 authType 兜底（曾写 `|| authType === "oauth"`）：认证方式是表单内状态，
  // 切换预设不会重置，从支持账号登录的供应商切到不支持的（如 OpenAI Codex → OpenAI）时
  // 账号登录界面会残留，点登录被后端拒，保存还会把 authType: "oauth" 写进不支持的配置里。
  const { supported: oauthSupported, status: oauthStatus, refresh: refreshOAuthStatus } =
    useProviderAuthStatus(isCustom ? null : presetId);
  const [authType, setAuthType] = useState<ProviderAuthType>(
    !isCustom && initial?.authType === "oauth" ? "oauth" : "api_key",
  );
  // 状态还没回来时按"支持 API Key"处理：不因查询未回而先改判定（查得到才收窄）
  const apiKeySupported = oauthStatus?.supportsApiKey ?? true;
  const { showSegment: showAuthMode, effectiveAuthType } =
    authModeView({ supportsOAuth: oauthSupported, supportsApiKey: apiKeySupported }, authType);
  const usesAccountLogin = oauthSupported && effectiveAuthType === "oauth";
  const accountLoggedIn = oauthStatus?.type === "oauth";
  const providerLabel = getPreset(presetId)?.label ?? oauthStatus?.name ?? presetId;
  // 官方目录模型(含展示名/窗口;null = 未加载,此时沿用配置里缓存的列表)
  const [officialModels, setOfficialModels] = useState<OfficialModelInfo[] | null>(null);
  // SDK 预设的连接信息(官方名/官方 Base URL/接入协议)——内置供应商只读展示
  const [providerInfo, setProviderInfo] = useState<{ name: string; baseUrl?: string; apis: string[] } | null>(null);
  // 连通测试(只探端点,0 token):自定义与内置共用同一入口
  const [testing, setTesting] = useState(false);
  const [probeResult, setProbe] = useState<{ url: string; ok: boolean; detail: string; route?: "direct" | "proxy" } | null>(null);
  // 官方目录外的自添加模型。string = 仅 ID 条目(参数未声明,需在模型管理区补填);
  // 对象 = 带显式参数声明(窗口/输出必填)。自定义供应商的模型清单也存这里。
  const [extraModels, setExtraModels] = useState<Array<string | ExtraModelCapability>>(() => {
    const list = [...(initial?.extraModels ?? [])];
    if (isCustom) {
      // 旧版自定义供应商用 textarea 存模型清单(config.models),并入 extraModels 统一管理
      const known = new Set(normalizeExtraModels(list).map((n) => n.id));
      for (const id of initial?.models ?? []) if (!known.has(id)) list.push(id);
    }
    return list;
  });
  // 官方模型的参数覆盖不再有 UI 写入点(管理区不可编辑官方模型);存量值保存时原样透传
  // 自定义供应商字段
  const [baseUrl, setBaseUrl] = useState<string>(initial?.baseUrl || "");
  const [apiType, setApiType] = useState<string>(initial?.apiType || (initial ? "anthropic-messages" : "openai-completions"));
  const [showKey, setShowKey] = useState(false);
  const editor = useRef<() => ModelEdits | undefined>(null);
  const [editing, setEditing] = useState(false);
  const [found, setFound] = useState<ExtraModelCapability[] | null>(null);
  const [fetching, setFetching] = useState(false);
  const [notice, setNotice] = useState("");
  const [saveError, setSaveError] = useState("");
  const request = useRef(0);
  const keyEdited = useRef(false);
  const autoRequested = useRef(false);
  useEffect(() => { onImportChange?.(fetching || !!found); }, [fetching, found, onImportChange]);
  const invalidate = () => {
    request.current++;
    autoRequested.current = false;
    setFound(null);
    setFetching(false);
    setNotice("");
  };
  // 可选的模型列表(值 = SDK 请求标识):内置供应商 = 官方目录 + 自添加;自定义 = 自添加
  const extraEntries = normalizeExtraModels(extraModels);
  const extraSdkIds = extraEntries.map((n) => n.id);
  const officialIds = officialModels ? officialModels.map((m) => m.id) : (initial?.models ?? []);
  const availableModels = isCustom
    ? Array.from(new Set(extraSdkIds))
    : Array.from(new Set([...officialIds, ...extraSdkIds]));
  const drafts = useRef(new Map<string, {
    name: string; named: boolean; apiKey: string; model: string; authType: ProviderAuthType;
    policy: RequestPolicy; baseUrl: string; apiType: string; extraModels: Array<string | ExtraModelCapability>;
  }>());
  useEffect(() => {
    if (presetId === "custom") return;
    let alive = true;
    void window.electronAPI.agent.getPiModels(presetId).then(list => {
      if (!alive) return;
      const declared = new Set(normalizeExtraModels(initial?.extraModels).map(m => m.id));
      setOfficialModels(list.filter(m => !declared.has(m.id)));
      setModel(previous => previous || list[0]?.id || "");
    }).catch(() => { if (alive) setOfficialModels(null); });
    void window.electronAPI.agent.getPiProviderInfo(presetId).then(info => {
      if (alive) setProviderInfo(info);
    }).catch(() => {});
    return () => { alive = false; };
  }, [presetId, initial]);

  const handlePresetSelect = (id: string) => {
    if (id === presetId) return;
    if (editing) { toast(uiText("ui.catalog.pending")); return; }
    markDirty();
    invalidate();
    setProbe(null);
    drafts.current.set(presetId, { policy, name, named: nameEdited.current, apiKey, model, authType, baseUrl, apiType, extraModels });
    const draft = drafts.current.get(id);
    setPresetId(id);
    setPolicy(requestPolicy(draft?.policy));
    setAuthType(draft?.authType ?? "api_key");
    setApiKey(draft?.apiKey ?? "");
    setShowKey(false);
    setBaseUrl(draft?.baseUrl ?? "");
    setApiType(draft?.apiType ?? "openai-completions");
    setProviderInfo(null);
    setOfficialModels(null);
    setExtraModels(draft?.extraModels ?? []);
    setModel(draft?.model ?? "");
    keyEdited.current = false;
    nameEdited.current = draft?.named ?? false;
    setName(draft?.name ?? (id === "custom" ? "" : BRAND_BY_PI_ID.get(id)?.name ?? getPreset(id)?.label ?? ""));
  };

  /** 测试接口:只做连通(GET base,0 token,无需 Key/模型)——任何 HTTP 状态都算连通 */
  const endpoint = (isCustom ? baseUrl : providerInfo?.baseUrl ?? "").trim();
  const discover = async () => {
    if (fetching || editing || !endpoint) return;
    if (initial && initial.baseUrl?.trim() !== endpoint && apiKey && apiKey === initial.apiKey && !keyEdited.current) {
      setNotice(uiText("ui.catalog.changed"));
      return;
    }
    autoRequested.current = true;
    const token = ++request.current;
    setFetching(true);
    setFound(null);
    setNotice("");
    try {
      const result = await window.electronAPI.settings.discoverModels({ baseUrl: endpoint, apiKey, apiType });
      if (token !== request.current) return;
      if ("error" in result) {
        const errors = {
          url: uiText("ui.catalog.url"), key: uiText("ui.catalog.key"), unsupported: uiText("ui.catalog.unsupported"),
          network: uiText("ui.catalog.network"), large: uiText("ui.catalog.large"),
        };
        setNotice(errors[result.error]);
        return;
      }
      const known = new Set(availableModels);
      const fresh = result.models.filter(item => !known.has(item.id));
      if (fresh.length) setFound(fresh.map(item => ({ ...item, name: modelDisplayName(item.id, item.name) })));
      else setNotice(uiText(result.models.length ? "ui.catalog.known" : "ui.catalog.emptyResult"));
    } catch {
      if (request.current === token) setNotice(uiText("ui.catalog.network"));
    } finally {
      if (request.current === token) setFetching(false);
    }
  };
  const probe = probeResult?.url === endpoint ? probeResult : null;
  const runTest = async () => {
    if (testing) return;
    const url = endpoint;
    if (!url) { toast(isCustom ? uiText("ui.ProviderSettings.enterABaseUrlFirst") : uiText("ui.ProviderSettings.officialEndpointIsStillLoadingTryAgain")); return; }
    setTesting(true);
    setProbe(null);
    try {
      const r = await window.electronAPI.settings.testProvider({ baseUrl: url });
      setProbe({ url, ok: r.reachability.ok, detail: r.reachability.detail, route: r.reachability.route });
    } catch (e) {
      setProbe({ url, ok: false, detail: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };


  const handleSave = async (): Promise<boolean> => {
    if (pendingSave.current) return false;
    if (!name.trim()) { toast(uiText("ui.ProviderSettings.enterAName")); return false; }
    // 账号登录没有本地 key：没登录就存下去，运行时拿不到凭据（表现为发消息无响应）。
    // 状态尚未查到（打开表单后的首次查询还没回来）时不下结论：该配置本就是账号登录，
    // 凭据在 auth.json 里，重复保存不该被拦下。
    if (usesAccountLogin && oauthStatus !== null && !accountLoggedIn) {
      toast(uiText("ui.ProviderSettings.logInToFirst", { v0: providerLabel })); return false;
    }
    // 空 API Key 只在新建时拦：编辑态的凭据可能已在 auth.json，由主进程的事实决定，重复保存不该被拦
    if (!usesAccountLogin && !initial && !apiKey.trim()) { toast(uiText("ui.ProviderSettings.enterAnApiKey")); return false; }
    if (isCustom && !baseUrl.trim() && (!initial || initial.baseUrl)) { toast(uiText("ui.ProviderSettings.customProvidersRequireABaseUrl")); return false; }
    if (fetching) { toast(uiText("ui.catalog.loading")); return false; }
    if (found) { toast(uiText("ui.catalog.finish")); return false; }
    const resolved = editor.current?.() ?? (editing ? undefined : { extraModels, model });
    if (!resolved) return false;
    const savedExtras = resolved.extraModels;
    // 自添加模型必须显式声明参数:数据层不推断,SDK 兜底(128K/16K)与 EM 兜底都可能与实际不符,
    // 1M 窗口的模型会过早触发压缩——从入口拦住比事后排查便宜
    const pending = normalizeExtraModels(savedExtras)
      .find((n) => !n.entry?.contextWindow || !n.entry?.maxTokens);
    if (pending) { toast(uiText("ui.ProviderSettings.modelHasNoParametersSelectItBelow", { v0: pending.id })); return false; }
    // 模型清单 = SDK 请求标识(id):聊天页切换与主进程解析都按它找模型
    const modelList = [...new Set([...(isCustom ? [] : officialIds), ...normalizeExtraModels(savedExtras).map(m => m.id)])];
    if (!modelList.length) { toast(uiText("ui.catalog.choose")); return false; }
    const cfg: ProviderConfig = {
      nativeRevision: initial?.nativeRevision,
      requestPolicy: policy,
      id: initial?.id || (isCustom ? `custom-${Date.now()}` : presetId),
      presetId: isCustom ? "custom" : presetId,
      name: name.trim(),
      // 账号登录必须清空 apiKey：runtime key 的优先级高于 auth.json，留着会让 OAuth 凭据永远用不上
      apiKey: usesAccountLogin ? "" : apiKey.trim(),
      // 存的是**生效档位**而非表单里的旧选择：只支持账号登录的供应商（OpenAI Codex）必须落 "oauth"，
      // 否则运行时按 api_key 取凭据（那里根本没有 key，表现为发消息无响应）
      authType: oauthSupported ? effectiveAuthType : undefined,
      model: modelList.includes(resolved.model) ? resolved.model : modelList[0]!,
      models: modelList,
      extraModels: savedExtras.length > 0 ? savedExtras : undefined,
      modelOverrides: initial?.modelOverrides,
      createdAt: initial?.createdAt || Date.now(),
      baseUrl: isCustom ? baseUrl.trim() || undefined : initial?.baseUrl,
      apiType: isCustom ? (initial && !initial.apiType && apiType === "anthropic-messages" ? undefined : apiType) : initial?.apiType,
    };
    setSaveError("");
    pendingSave.current = true;
    setSaving(true);
    onSavingChange?.(true);
    try { await onSave(cfg); return true; }
    catch (error) { setSaveError(appText(error instanceof Error ? error.message : String(error))); return false; }
    finally {
      pendingSave.current = false;
      setSaving(false);
      onSavingChange?.(false);
    }
  };

  // 暴露 save 给宿主(独立弹窗底部操作栏经 ref 触发)
  useImperativeHandle(ref, () => ({ save: handleSave }));

  const SELF_PROVIDER = { value: "custom", label: uiText("ui.ProviderSettings.customProvider"),
    icon: providerIcon({ presetId: "custom", name: isCustom ? name : "", baseUrl: isCustom ? baseUrl : "" }) };
  const SELF_PROVIDER_OPTIONS = [SELF_PROVIDER, ...providerSelectOptions()];

  return (
    <div className="space-y-4">
      <fieldset disabled={saving} className="provider-form">
      <div className="provider-connect" onChange={markDirty}>
      <h3 className="catalog-heading"><span>01</span>{uiText("ui.catalog.connection")}</h3>
      <div className="provider-identity">
      {/* 平台选择:仅添加时可选;编辑态固定(供应商身份不可改,换平台=删了重建) */}
      <div>
        <label htmlFor={`${fieldId}-platform`} className="text-xs text-text-secondary block mb-1.5">{uiText("ui.ProviderSettings.choosePlatform")}</label>
        <Select
          id={`${fieldId}-platform`}
          block
          className="[&>button]:h-8 [&>button]:text-xs"
          disabled={!!initial}
          placeholder={uiText("ui.ProviderSettings.chooseAProviderOrCustom")}
          value={presetId}
          onChange={handlePresetSelect}
          options={SELF_PROVIDER_OPTIONS}

        />
      </div>

      {/* 名称 */}
      <label className="block">
        <span className="text-xs text-text-secondary block mb-1.5">{uiText("ui.AgentTemplateSettings.name")}</span>
        <input className="em-input em-input-compact w-full h-8 px-2.5 text-text-primary text-xs transition-colors"
          placeholder={isCustom ? uiText("ui.ProviderSettings.customNameExample") : undefined}
          value={name} onChange={(e) => {
            nameEdited.current = Boolean(e.target.value.trim());
            setName(e.target.value);
          }} />
      </label>

      </div>
      {/* 接入信息:Base URL / API 协议 —— 单一模板。自定义=可编辑;内置=SDK 预设只读。
          测试按钮在值右端(两页一致);下方为结果区与「验证密钥」可选项 */}
      <div>
        <label htmlFor={`${fieldId}-endpoint`} className="text-xs text-text-secondary block mb-1.5 em-required">Base URL</label>
        <div className="flex items-center gap-1.5">
          {isCustom ? (
            <input
              id={`${fieldId}-endpoint`}
              className="em-input em-input-compact flex-1 min-w-0 h-8 px-2.5 text-xs text-text-primary"
              
              placeholder="https://api.example.com/v1"
              value={baseUrl}
              onChange={(e) => { invalidate(); keyEdited.current = false; setBaseUrl(e.target.value); }}
            />
          ) : (
            <input
              id={`${fieldId}-endpoint`}
              readOnly
              className="em-input em-input-compact flex-1 min-w-0 h-8 px-2.5 text-xs text-text-primary"
              title={providerInfo?.baseUrl ? uiText("ui.ProviderSettings.sdkPresetReadOnly", { v0: providerInfo.baseUrl }) : undefined}
              value={providerInfo?.baseUrl ?? (providerInfo ? "—" : uiText("ui.EditorPanel.loading"))}
            />
          )}
          <button
            type="button"
            onClick={() => void runTest()}
            disabled={testing || (isCustom ? !baseUrl.trim() : !providerInfo?.baseUrl)}
            className="settings-action"
          >{uiText(testing ? "ui.ProviderSettings.testing" : probe && !probe.ok ? "settings.retryConnection" : "ui.PluginsTab.testConnection")}</button>
        </div>
        {probe?.detail && (
          <p role={probe.ok ? "status" : "alert"} className={`text-xs mt-1.5 break-words ${probe.ok ? "text-success" : "text-danger"}`}>
            {probe.ok ? uiText("ui.ProviderSettings.connected", { v0: appText(probe.detail) }) : uiText("ui.ProviderSettings.connectionFailed", { v0: appText(probe.detail) })}
            {probe.route && " · " + uiText(probe.route === "proxy" ? "ui.ProviderSettings.routeProxy" : "ui.ProviderSettings.routeDirect")}
          </p>
        )}
      </div>
      <div>
        <label htmlFor={`${fieldId}-protocol`} className="text-xs text-text-secondary block mb-1.5">{uiText("ui.ProviderSettings.apiProtocol")}</label>
        {isCustom ? (
          <Select
            id={`${fieldId}-protocol`}
            block
            className="[&>button]:h-8 [&>button]:text-xs"
            value={apiType}
            onChange={value => { markDirty(); invalidate(); setApiType(value); }}
            options={[
              { value: "anthropic-messages", label: "Anthropic Messages" },
              { value: "openai-completions", label: "OpenAI Completions" },
              { value: "openai-responses", label: "OpenAI Responses" },
            ]}
          />
        ) : (
          <input
            id={`${fieldId}-protocol`}
            readOnly
            className="em-input em-input-compact w-full h-8 px-2.5 text-xs text-text-secondary"
            value={providerInfo ? (providerInfo.apis.length > 0 ? providerInfo.apis.map(apiTypeLabel).join(" · ") : "—") : uiText("ui.EditorPanel.loading")}
          />
        )}
      </div>
      {/* 认证方式分段：只在该供应商**两种接入方式都支持**时出现，其余整段不存在 */}
      {showAuthMode && (
        <div>
          <label className="text-xs text-text-secondary block mb-1.5">{uiText("ui.ProviderSettings.authentication")}</label>
          <div className="settings-segments" role="group" aria-label={uiText("ui.ProviderSettings.authentication")}>
            <SelectionIndicator value={effectiveAuthType} className="settings-segment-indicator" />
            {AUTH_MODE_OPTIONS.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={effectiveAuthType === m.id}
                onClick={() => { markDirty(); setAuthType(m.id); }}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {usesAccountLogin ? (
        <ProviderAccountAuth
          providerId={presetId}
          providerLabel={providerLabel}
          hint={ACCOUNT_LOGIN_HINTS[presetId]}
          status={oauthStatus}
          onChanged={refreshOAuthStatus}
        />
      ) : (
        /* API Key */
        <div>
          <label htmlFor={`${fieldId}-key`} className="text-xs text-text-secondary block mb-1.5">API Key</label>
          <div className="relative">
            <input id={`${fieldId}-key`} type={showKey ? "text" : "password"}
              className="em-input em-input-compact w-full h-8 px-2.5 pr-9 text-text-primary text-xs transition-colors"
              placeholder={preset?.keyPlaceholder || "sk-..."} value={apiKey}
              onChange={(e) => { invalidate(); keyEdited.current = true; setApiKey(e.target.value); }}
              onKeyDown={e => { if (isCustom && e.key === "Enter") { e.preventDefault(); void discover(); } }}
              onBlur={e => {
                if (isCustom && keyEdited.current && !autoRequested.current && apiKey.trim() && endpoint && !e.relatedTarget?.closest("button:not([aria-label])") && !found) void discover();
              }} />
            <button type="button" aria-label={uiText(showKey ? "settings.hideApiKey" : "settings.showApiKey")} className="absolute right-1 top-1/2 -translate-y-1/2 grid size-7 place-items-center rounded text-text-secondary hover:bg-surface-hover hover:text-text-primary"
              onClick={() => setShowKey(!showKey)}>
              {showKey ? (
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
              ) : (
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              )}
            </button>
          </div>
        </div>
      )}

      {isCustom && <p className="catalog-note">{uiText("ui.catalog.auto")}</p>}
      <RequestPolicySettings key={presetId} value={policy} onChange={next => { markDirty(); setPolicy(next); }} />
      </div>
      <div className="provider-catalog" aria-busy={fetching}>
        <div className="catalog-title">
          <h3 className="catalog-heading"><span>02</span>{uiText("ui.catalog.models")} · {availableModels.length}</h3>
          {isCustom && !found && !editing && <button type="button" className="settings-action settings-action--compact" data-tone="accent"
            disabled={fetching || !endpoint} onClick={() => void discover()}>{uiText(fetching ? "ui.catalog.loading" : "ui.catalog.fetch")}</button>}
        </div>
        {notice && <p role="status" className="catalog-note">{notice}</p>}
        {found ? <>
          <p className="catalog-note">{uiText("ui.catalog.review")} · {found.length}　{uiText("ui.catalog.spec")}</p>
          <ModelImport models={found} onCancel={() => setFound(null)} onAdd={items => {
            markDirty();
            setExtraModels(prev => [...prev, ...items]);
            setModel(prev => prev || items[0]?.id || "");
            setFound(null);
          }} />
        </> : <ModelManager
        key={presetId}
        resolveRef={editor}
        onDirty={markDirty}
        onEditing={value => { if (value) invalidate(); setEditing(value); }}
        fallbackIds={initial?.models ?? []}
        isCustom={isCustom}
        officialModels={officialModels}
        defaultModel={model}
        extraModels={extraModels}
        providerId={initial?.id ?? presetId}
        onDefaultModelChange={setModel}
        onChange={(next) => { markDirty(); setExtraModels(next.extraModels); }}
      />}
      </div>
      </fieldset>

      {/* 保存/取消条(仅非 bare 宿主,如 Onboarding 内联场景):sticky 底部始终可见。
          **例外保留底色**:本栏 sticky 在滚动区之内,去底色会让内容从栏下露出;
          独立弹窗(ProviderFormDialog)的头/尾栏在滚动区之外,不设色块分区。
          横向不再写负边距/内边距:本表单根节点自身不带 padding,内缩量应由宿主给
          (引导页把它包在 `bg-surface-alt … p-4` 的卡片里)。原先的 `-mx-6 px-6` 是按
          「宿主有 px-6」写的,但在引导页那个无内边距的 540px 列里会把整条撑出两侧各 24px,
          看起来就像"保存按钮单独躺在一个色块里"。底色与本表单所在卡片同色,滚动时仍盖得住。 */}
      {saveError && <p role="alert" className="settings-operation-error">{saveError}</p>}
      {!bare && (
        <div className="sticky bottom-0 pt-2 pb-1 flex justify-end gap-2 bg-surface-alt">
          {onCancel && (
            <button type="button" onClick={onCancel} disabled={saving} className="settings-action" data-tone="quiet">{uiText("ui.ProviderSettings.cancelSetup")}</button>
          )}
          <button type="button" onClick={handleSave} disabled={saving || fetching || !!found} className="settings-action btn-accent">
            {uiText(saving ? "settings.saving" : "ui.ProviderSettings.saveProvider")}</button>
        </div>
      )}
    </div>
  );
  },
);

// ── 供应商表单独立弹窗 ────────────────────────────────────────────

/** 添加/编辑供应商的独立弹窗。视觉遵循设计语言：
 *  头/尾与内容同为面板面(不设色块分区、不做分隔横线),靠留白分隔;头 py-1.5 / 尾 py-1
 *  收紧(仅比按钮高一点);点遮罩 / Esc / ✕ / 取消 关闭。
 *  Portal 到 body:设置弹窗面板带 transform(scale)会劫持 fixed 包含块;
 *  Esc 用捕获阶段 + stopImmediatePropagation——下层设置弹窗的 Esc( bubble 监听)
 *  不会同时触发,避免一次按键关两层。 */
export function ProviderFormDialog({ initial, onSave, onClose }: {
  initial?: ProviderConfig | null;
  onSave: (cfg: ProviderConfig) => void | Promise<void>;
  onClose: () => void;
}): JSX.Element {
  useUiLocale();
  const saveRef = useRef<ProviderFormHandle>(null);
  const titleId = useId();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const confirmDiscard = useDiscardChanges(dirty);
  const requestClose = async () => {
    if (!saving && await confirmDiscard()) onClose();
  };

  return (
    <Modal overlayClassName="bg-black/40 p-4" overlayClose={false} onClose={() => void requestClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="settings-form-modal bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl flex flex-col overflow-hidden provider-dialog max-w-full"
        style={{ height: "min(590px, calc(100vh - 40px))" }}>
        <header className="flex items-center gap-2 px-4 py-2 shrink-0">
          <h2 id={titleId} className="text-sm font-semibold text-text-primary truncate flex-1 min-w-0">
            {initial ? uiText("ui.ProviderSettings.editProvider", { v0: ` · ${providerDisplayName(initial)}` }) : uiText("ui.ProviderSettings.addProvider")}
          </h2>
          <DialogCloseButton disabled={saving} onClick={() => void requestClose()} />
        </header>
        <div className="settings-body flex-1 min-h-0 overflow-y-auto px-5 py-3">
          <ProviderForm ref={saveRef} bare initial={initial} onSave={onSave} onDirtyChange={setDirty} onSavingChange={setSaving} onImportChange={setImporting} />
        </div>
        <footer className="settings-footer">
          {dirty && <span role="status" className="mr-auto text-xs text-text-secondary">{uiText("settings.unsaved.title")}</span>}
          <button type="button" disabled={saving} onClick={() => void requestClose()}
            className="settings-action" data-tone="quiet">{uiText("common.cancel")}</button>
          <button type="button" disabled={saving || importing} onClick={() => void saveRef.current?.save()}
            className="settings-action btn-accent">{uiText(saving ? "settings.saving" : "ui.ProviderSettings.saveProvider")}</button>
        </footer>
      </section>
    </Modal>
  );
}

// ── Provider 列表管理器 ──────────────────────────────────────────

/**
 * 「添加供应商」时该不该按重复拦下：**判据是"这里已经有一份用户配置"**，不是"configs 里有这条"。
 *
 * 分两种既有条目：
 * 1. `createdAt > 0` —— 用户在 EM 里真正保存过（偏好记录就是那时写的）→ 重复，引导去编辑。
 * 2. `createdAt === 0` —— 没有偏好记录。两种来源会产生这种条目：
 *    · 账号登录（OAuth）刚把凭据写进 auth.json，主进程投影顺手把它列了进来（`native-config.ts` 的
 *      `createdAt: pref.createdAt ?? 0`）。那说明"能登录"而不是"已配置"，**必须放行**，
 *      否则这类供应商永远存不下来（用户实测：授权完点保存报"该供应商已存在"）。
 *    · 从 pi 配置导入的供应商——导入只写 models.json，不写偏好记录，`createdAt` 同样是 0。
 *      这种条目**带着连接信息或自添加模型**，放行会走 add 形态的 upsert：`saveProviders` 对
 *      `baseUrl`/`apiType` 与 models 的回写都是「cfg 为空则删」，等于把原有配置抹掉。
 *      所以只要它带了这些字段就仍然拦下，让用户去「编辑」改。
 */
export function isDuplicateProvider(existing: ProviderConfig | undefined): boolean {
  if (!existing) return false;
  if (existing.createdAt) return true;
  if (existing.baseUrl || existing.apiType) return true;
  return (existing.extraModels?.length ?? 0) > 0;
}

/** 保存/删除供应商要走的两件事（抽成参数以便直接测"拦/放"，见 __providers-tab.test.ts） */
export interface ProviderSaveDeps {
  /** 读主进程当前配置（以它为基底合并：渲染态可能是慢一步的快照） */
  readSaved: () => Promise<ApiProvidersData | undefined>;
  /** 落盘并重取（= store 的 setApiProviders，返回 false 表示失败） */
  persist: (data: ApiProvidersData) => Promise<boolean>;
}

/**
 * 保存一个供应商。`mode="add"` 时先判重（判据见 isDuplicateProvider），命中即抛给界面提示。
 *
 * 抽成独立函数的原因：这段是"用户点了保存之后到底存不存"的全部分支，只有把它从组件里拿出来
 * 才能直接断言拦/放（组件内联的那个版本只能靠手点）。
 */
export async function saveProviderConfig(
  mode: "add" | "edit",
  cfg: ProviderConfig,
  deps: ProviderSaveDeps,
): Promise<boolean> {
  const saved = await deps.readSaved();
  if (mode === "add" && isDuplicateProvider(saved?.configs?.[cfg.id])) {
    throw new Error(uiText("ui.ProviderSettings.thisProviderAlreadyExistsEditItsExisting"));
  }
  return deps.persist({
    ...saved,
    current: saved?.current ?? cfg.id,
    configs: { ...(saved?.configs ?? {}), [cfg.id]: cfg },
  });
}

export function ProvidersManager() {
  useUiLocale();
  const { apiProviders, setApiProviders, loadFromElectron } = useSettingsStore();
  // null = 未打开;{ mode: "add" } = 新增;{ mode: "edit", cfg } = 编辑
  const [dialog, setDialog] = useState<{ mode: "add" } | { mode: "edit"; cfg: ProviderConfig } | null>(null);
  const configs = Object.values(apiProviders?.configs ?? {});
  const defaultId = useId();
  const [search, setSearch] = useState("");
  const [switching, setSwitching] = useState(false);
  const visible = configs.length <= 5 ? configs : configs.filter(c => [providerDisplayName(c), ...c.models, ...normalizeExtraModels(c.extraModels).map(m => m.name)].some(v => v.toLowerCase().includes(search.trim().toLowerCase())));

  // 关弹窗一律重取一次配置：账号登录（OAuth）会在**弹窗开着的时候**就往 auth.json 写凭据，
  // 主进程的投影随之把该供应商列进来 —— 列表用的 store 快照还是旧的，不重取就要等下次
  // 打开设置才看得见（用户实测的「保存完不刷新，得重开设置」）。
  const closeDialog = () => {
    setDialog(null);
    void loadFromElectron();
  };

  const handleSave = async (cfg: ProviderConfig) => {
    // setApiProviders 成功时内部已经重取过配置，这里不必再经 closeDialog 拉一遍
    const ok = await saveProviderConfig(dialog?.mode ?? "edit", cfg, {
      readSaved: async () => (await window.electronAPI.settings.get()).apiProviders,
      persist: setApiProviders,
    });
    if (ok) setDialog(null);
  };

  const handleDelete = async (id: string) => {
    const ok = await confirmDialog({
      title: uiText("ui.ProviderSettings.deleteProvider"),
      message: uiText("ui.ProviderSettings.deleteAndItsApiKeyAndModel", { v0: apiProviders?.configs[id] ? providerDisplayName(apiProviders.configs[id]) : "" }),
      confirmText: uiText("ui.AgentTemplateSettings.delete"),
      danger: true,
    });
    if (!ok) return;
    const next = { ...(apiProviders?.configs ?? {}) };
    delete next[id];
    const current: string | null = apiProviders?.current === id ? (Object.values(next).find(c => c.models.length)?.id ?? null) : (apiProviders?.current ?? null);
    await setApiProviders({ ...apiProviders!, current, configs: next });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-text-secondary">{uiText("ui.ProviderSettings.apiProviders")}</h3>
        <button onClick={() => setDialog({ mode: "add" })}
          className="settings-action" data-tone="accent">
          {uiText("ui.ProviderSettings.addProvider2")}</button>
      </div>
      {configs.length > 0 && <div className="provider-default">
        <div><label className="font-semibold" htmlFor={defaultId}>{uiText("ui.catalog.defaultProvider")}</label><p>{uiText("ui.catalog.defaultHint")}</p></div>
        <Select block disabled={switching} value={apiProviders?.current ?? ""} id={defaultId}
          placeholder={uiText(apiProviders?.current ? "pi.unavailable" : "pi.notConfigured")}
          options={configs.filter(c => c.models.length).map(c => ({ value: c.id, label: providerDisplayName(c), icon: providerIcon(c) }))}
          onChange={async id => {
            if (!apiProviders || id === apiProviders.current || switching) return;
            setSwitching(true);
            try { await setApiProviders({ ...apiProviders, current: id }); } finally { setSwitching(false); }
          }} />
      </div>}
      {configs.length > 5 && <input type="search" className="em-input em-input-compact w-full" value={search}
        onChange={e => setSearch(e.target.value)} placeholder={uiText("ui.catalog.search")} aria-label={uiText("ui.catalog.search")} />}
      {configs.length > 0 && !visible.length && <p className="catalog-note">{uiText("ui.ChatInput.noMatches")}</p>}
      {configs.length === 0 ? (
        <p className="text-xs text-text-secondary">{uiText("ui.ProviderSettings.noProvidersUseTheButtonAboveTo")}</p>
      ) : (
        visible.map((cfg) => {
          const isActive = apiProviders?.current === cfg.id;
          return (
            <div key={cfg.id} className="provider-card">
              {/* 品牌图标 */}
              <span className="provider-avatar"><ProviderLogo icon={providerIcon(cfg)} /></span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text-primary truncate">{providerDisplayName(cfg)}</span>
                  {isActive && <span className="text-[length:var(--text-3xs)] px-1.5 py-0.5 rounded-full bg-accent text-text-inverse shrink-0">{uiText("ui.catalog.badge")}</span>}
                </div>
                <div className="text-[length:var(--text-11)] text-text-secondary mt-0.5 truncate">
                  {uiText("counts.modelsAvailable", { count: cfg.models.length })} · {normalizeExtraModels(cfg.extraModels).find(m => m.id === cfg.model)?.name ?? cfg.model}
                </div>
                <ProviderUsagePreview config={cfg} />
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button onClick={() => setDialog({ mode: "edit", cfg })}
                  className="settings-action settings-action--compact">{uiText("menu.edit")}</button>
                <button onClick={() => handleDelete(cfg.id)}
                  className="settings-action" data-tone="danger">{uiText("ui.AgentTemplateSettings.delete")}</button>
              </div>
            </div>
          );
        })
      )}
      {/* 添加/编辑供应商:独立弹窗(悬浮于设置弹窗之上) */}
      {dialog && (
        <ProviderFormDialog
          initial={dialog.mode === "edit" ? dialog.cfg : null}
          onSave={handleSave}
          onClose={closeDialog}
        />
      )}
    </div>
  );
}
