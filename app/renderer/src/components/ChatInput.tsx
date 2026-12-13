import { VoiceInputButton } from "./VoiceInputButton";
import { appendVoiceTranscript } from "../lib/voice-capture";
import { uiText, useUiLocale } from "../lib/i18n";
import { memo, useRef, useState, useCallback, useMemo, useEffect, useLayoutEffect, useId } from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
import { navigateMenu } from "./ui/menu";
import { useSettingsStore } from "../stores/settings-store";
import { thinkingLevelLabel, thinkingLevelOptions } from "../lib/thinking-options";
import { useStatusStore } from "../stores/status-store";
import { useDelegationStore } from "../stores/delegation-store";
import { useThemeStore } from "../stores/theme-store";
import { Tooltip } from "./ui/Tooltip";
import { PlanUsageButton } from "./PlanUsageButton";
import { TodoButton } from "./TodoButton";
import { ComposerPopover } from "./ui/ComposerPopover";
import { AgentBar } from "./AgentBar";
import { ShellBar } from "./ShellBar";
import { ActivityGlow } from "./ActivityGlow";
import { ThinkingIcon } from "./ThinkingIcon";
import { ProviderModelMenu, useProviderLabels, type ChooseModel } from "./ProviderModelMenu";
import { formatTokenWindow } from "../lib/token-format";
import { useComposerDraft } from "../lib/use-composer-draft";
import { QueuedChatMessages } from "./QueuedChatMessages";
import { toast } from "./ui/Toast";
import { BlurMorphText } from "./ui/BlurMorphText";
import { ThinkingEffortSlider } from "./ui/ThinkingEffortSlider";
import type { ChatQueueAction, ChatQueueDraft, ChatQueueItem } from "@shared/chat-message-queue";

interface AttachItem { name: string; path: string; dataUrl?: string; kind: "image" | "doc"; }

interface ChatInputProps {
  projectPath: string;
  draftKey: string;
  newConversationDraftKey: string;
  active?: boolean;
  showUserTodo?: boolean;
  busy: boolean;
  hasMessages?: boolean;
  attaches: AttachItem[];
  setAttaches: (a: AttachItem[] | ((prev: AttachItem[]) => AttachItem[])) => void;
  onSend: (text: string, onAccepted: () => void) => Promise<void>;
  onQueue?: ChatInputProps["onSend"];
  queueItems?: ChatQueueItem[];
  onQueueAction?: (id: string, action: ChatQueueAction) => Promise<ChatQueueDraft | boolean>;
  onStop: () => void;
  onPaste: (e: React.ClipboardEvent) => void;
  imgInputRef: React.RefObject<HTMLInputElement | null>;
  docInputRef: React.RefObject<HTMLInputElement | null>;
  onImgChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onDocChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  /** 点击附件缩略图查看原图(ImageViewer 挂载在页面层，状态在 viewer-store) */
  onPreviewImage?: (src: string, name: string, source?: HTMLElement) => void;
  permissionMode: PermissionMode;
  onPermissionModeChange: (v: PermissionMode) => void;
  chatModel: string;
  providerId?: string;
  onModelChange: ChooseModel;
  thinkingLevel: string;
  /** 被模型能力裁剪后实际生效的等级（与所选不同时非空，用于向用户说明） */
  thinkingCapped?: string | null;
  /** 当前模型支持的思考等级（只展示这些档位；为空表示未知，展示全部） */
  thinkingLevels?: string[] | null;
  onThinkingLevelChange: (v: string) => void;
}

/** 权限四档（主进程 PermissionMode 在渲染层的副本；档位定义见 permission/execution-context.ts） */
export type PermissionMode = "readonly" | "standard" | "auto-review" | "full";

/** 档位文案：下拉菜单展示每档边界，避免用户把“标准”与“完全访问”混为一谈。 */
const PERMISSION_LABEL: Record<PermissionMode, { text: string; tip: string; description: string }> = {
  readonly: {
    get text() { return uiText("ui.ChatInput.readOnly"); },
    get tip() { return uiText("ui.ChatInput.readOnlyInspectOrdinaryProjectContentExcluding"); },
    get description() { return uiText("ui.ChatInput.readProjectContentWithoutCommandsChangesOr"); },
  },
  standard: {
    get text() { return uiText("ui.ChatInput.standard"); },
    get tip() { return uiText(window.electronAPI?.platform === "win32" ? "permission.windowsStandardExecution" : "ui.ChatInput.standardRunInTheOsSandboxWrites"); },
    get description() { return uiText(window.electronAPI?.platform === "win32" ? "permission.windowsStandardExecution" : "ui.ChatInput.recommendedDevelopInsideTheOsSandbox"); },
  },
  full: {
    get text() { return uiText("ui.ChatInput.fullAccess"); },
    get tip() { return uiText("ui.ChatInput.fullAccessNoSandboxOrWorkspaceRestriction"); },
    get description() { return uiText("ui.ChatInput.noSandboxOrWorkspaceRestrictionForOrdinary"); },
  },
  "auto-review": {
    get text() { return uiText("ui.ChatInput.autoReview"); },
    get tip() { return uiText("ui.ChatInput.autoReviewTip"); },
    get description() { return uiText("ui.ChatInput.autoReviewDescription"); },
  },
};

// 菜单按“放宽顺序”排列：只读 → 标准 → 自动审查 → 完全访问。
const PERMISSION_MODES: PermissionMode[] = ["readonly", "standard", "auto-review", "full"];

function PermissionShieldIcon({ mode, className }: { mode: PermissionMode; className?: string }): JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      {mode === "full" ? (
        <><path d="M12 8v4" /><path d="M12 16h.01" /></>
      ) : mode === "readonly" ? (
        <><rect x="9" y="11" width="6" height="5" rx="1" /><path d="M10.5 11V9.5a1.5 1.5 0 0 1 3 0V11" /></>
      ) : mode === "auto-review" ? (
        <g data-permission-glyph="auto-review" strokeWidth="1.75">
          <circle cx="11.3" cy="10.9" r="2.65" />
          <path d="m13.2 12.8 2.65 2.65" />
        </g>
      ) : (
        <path d="m9 12 2 2 4-4" />
      )}
    </svg>
  );
}

/** 输入栏权限选择器：与模型、附件菜单共用浮层定位。 */
function PermissionModePicker({ value, onChange }: { value: PermissionMode; onChange: (mode: PermissionMode) => void }): JSX.Element {
  useUiLocale();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [open]);

  const current = PERMISSION_LABEL[value];
  const color = value === "full" ? "text-[var(--color-permission-on)]" : "text-text-secondary";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(current => !current)}
        aria-controls={open ? panelId : undefined}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={`permission-mode-trigger ${color}`}
        aria-label={uiText("ui.ChatInput.permissionMode", { v0: current.text })}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <PermissionShieldIcon mode={value} />
        <span className="permission-mode-trigger-label">{current.text}</span>
      </button>
      {open && (
        <ComposerPopover
          anchor={triggerRef}
          panel={panelRef}
          align="center"
          role="menu"
          id={panelId}
          aria-label={uiText("ui.ChatInput.choosePermissionMode")}
          className="permission-mode-menu"
          onDismiss={reason => { setOpen(false); if (reason === "escape") triggerRef.current?.focus(); }}
          onKeyDown={event => {
            if (event.key === "Tab") {
              setOpen(false);
              triggerRef.current?.focus();
              return;
            }
            navigateMenu(event);
          }}
        >
          {PERMISSION_MODES.map(mode => {
            const item = PERMISSION_LABEL[mode];
            const selected = mode === value;
            return (
              <button
                key={mode}
                tabIndex={-1}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                className={`md-menu-item permission-mode-option ${mode === "full" ? "is-full" : ""}`}
                onClick={() => { onChange(mode); setOpen(false); triggerRef.current?.focus(); }}
              >
                <span className={`permission-mode-option-icon ${mode === "full" ? "text-[var(--color-permission-on)]" : "text-text-secondary"}`}><PermissionShieldIcon mode={mode} /></span>
                <span className="min-w-0 flex-1 text-left">
                  <span className="permission-mode-option-title">{item.text}</span>
                  <span className="permission-mode-option-description">{item.description}</span>
                </span>
                {selected && <svg className="shrink-0 text-accent" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-label={uiText("ui.ChatInput.selected")}><path d="m5 12 4 4L19 6" /></svg>}
              </button>
            );
          })}

        </ComposerPopover>
      )}
    </>
  );
}

// 档位值与顺序共用；显示名称由当前界面语言解析。

interface ModelThinkingPickerProps {
  active: boolean;
  chatModel: string;
  providerId?: string;
  modelLabels: Record<string, string>;
  onModelChange: ChooseModel;
  thinkingLevel: string;
  thinkingCapped?: string | null;
  thinkingLevels?: string[] | null;
  onThinkingLevelChange: (v: string) => void;
}

/** 输入栏「模型 + 思考强度」整合选择器：单按钮呈现当前模型与思考档位，单弹层集中切换。 */
function ModelThinkingPicker({
  active,
  chatModel,
  providerId,
  modelLabels,
  onModelChange,
  thinkingLevel,
  thinkingCapped,
  thinkingLevels,
  onThinkingLevelChange,
}: ModelThinkingPickerProps): JSX.Element {
  useUiLocale();
  const [expanded, setExpanded] = useState(false);
  const open = active && expanded;
  useEffect(() => { if (!active) setExpanded(false); }, [active]);
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const currentModelLabel = chatModel ? modelLabels[chatModel] ?? chatModel : uiText("ui.ChatInput.noModelsAvailable");
  const thinkingOptions = useMemo(() => thinkingLevelOptions(thinkingLevels), [thinkingLevels]);
  const currentThinkingLabel = thinkingLevelLabel(thinkingLevel);
  const thinkingEnabled = thinkingLevel !== "off";

  const summaryText = `${uiText("settings.providers")}: ${currentModelLabel} · ${uiText("ui.ChatInput.thinkingLevel")}: ${currentThinkingLabel}`;

  return (
    <div className="shrink-0 max-w-full min-w-0">
      <button
        ref={triggerRef}
        type="button"
        className="model-thinking-trigger"
        disabled={!active}
        aria-label={summaryText}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setExpanded((v) => !v)}
      >
        <BlurMorphText text={currentModelLabel} className="model-thinking-model" />
        <span className="model-thinking-sep" aria-hidden="true" />
        <span className={`model-thinking-badge ${thinkingEnabled ? "is-active" : ""}`}>
          <BlurMorphText text={currentThinkingLabel} />
        </span>
      </button>
      {open && (
        <ComposerPopover
          anchor={triggerRef}
          panel={panelRef}
          align="end"
          id={panelId}
          aria-label={`${uiText("settings.providers")} / ${uiText("ui.ChatInput.thinkingLevel")}`}
          className="model-thinking-popover"
          onDismiss={(reason) => {
            setExpanded(false);
            if (reason === "escape") triggerRef.current?.focus();
          }}
        >
          <ProviderModelMenu providerId={providerId} modelLabels={modelLabels} chatModel={chatModel} onModelChange={onModelChange} onReselect={() => {
            setExpanded(false);
            triggerRef.current?.focus();
          }}>
            <div className="model-thinking-section model-thinking-section--thinking">
              <div className="model-thinking-section-head">
                <ThinkingIcon className="w-3 h-3 shrink-0 opacity-75" />
                <span>{uiText("ui.ChatInput.thinkingLevel")}</span>
                {thinkingCapped && thinkingCapped !== thinkingLevel && (
                  <span className="model-thinking-capped">{thinkingLevelLabel(thinkingCapped)}</span>
                )}
              </div>
              <ThinkingEffortSlider
                compact
                options={thinkingOptions}
                value={thinkingLevel}
                onChange={onThinkingLevelChange}
                ariaLabel={uiText("ui.ChatInput.thinkingLevel")}
              />
            </div>
          </ProviderModelMenu>
        </ComposerPopover>
      )}
    </div>
  );
}

interface AttachPreviewProps {
  attaches: AttachItem[];
  setAttaches: (a: AttachItem[] | ((prev: AttachItem[]) => AttachItem[])) => void;
  /** 点击图片缩略图查看原图(自实现 ImageViewer,非系统预览);不传则缩略图不可点 */
  onPreview?: (src: string, name: string, source?: HTMLElement) => void;
}

function AttachPreview_({ attaches, setAttaches, onPreview }: AttachPreviewProps): JSX.Element {
  const removeAttach = useCallback((idx: number, e: React.MouseEvent) => {
    e.stopPropagation(); // ✕ 在缩略图点击层之上,阻止冒泡误触查看原图
    setAttaches((prev) => prev.filter((_, i) => i !== idx));
  }, [setAttaches]);
  return (
    <div className="flex flex-wrap items-end gap-1.5">
      {attaches.map((a, i) => a.kind === "image" && a.dataUrl ? (
        // 图片附件:固定 64×64 容器,图片 object-contain 按最长边 64 居中显示(横图限宽/竖图限高,
        // 纵横比保持),删除按钮贴容器右上角;点击缩略图(✕ 除外)查看原图
        <div
          key={i}
          className="relative shrink-0 w-16 h-16 rounded-[var(--radius-lg)] bg-surface-alt overflow-hidden"
        >
          {onPreview ? (
            <button type="button" className="md-transform-origin absolute inset-0 cursor-zoom-in"
              onClick={event => onPreview(a.dataUrl!, a.name, event.currentTarget)}>
              <img src={a.dataUrl} className="w-full h-full object-contain" alt={a.name} />
            </button>
          ) : <img src={a.dataUrl} className="w-full h-full object-contain" alt={a.name} />}
          <button
            type="button"
            className="absolute top-0 right-0 z-[2] w-5 h-5 rounded-tr-[var(--radius-lg)] bg-surface-alt/95 text-text-secondary hover:text-danger transition-colors flex items-center justify-center text-[length:var(--text-11)] leading-none"
            onClick={(e) => removeAttach(i, e)}
          >✕</button>
        </div>
      ) : (
        // 文档附件:与图片同款 64×64 容器,仅显示文档名(单行截断居中,无图标)
        <div key={i} className="relative shrink-0 w-16 h-16 rounded-[var(--radius-lg)] bg-surface-alt overflow-hidden flex items-center justify-center px-1">
          <span className="truncate w-full text-center text-[length:var(--text-11)] text-text-primary leading-tight">{a.name}</span>
          <button
            type="button"
            className="absolute top-0 right-0 w-5 h-5 rounded-tr-[var(--radius-lg)] bg-surface-alt/95 text-text-secondary hover:text-danger transition-colors flex items-center justify-center text-[length:var(--text-11)] leading-none"
            onClick={(e) => removeAttach(i, e)}
          >✕</button>
        </div>
      ))}
    </div>
  );
}
export const AttachPreview = memo(AttachPreview_);

/** 使用率环的悬浮文案：始终带上当前模型的实际窗口，改参数后一眼能看出是否生效 */
function ctxTip(pct: number | null, windowTokens: number | null): string {
  if (windowTokens === null) return pct === null ? uiText("ui.ChatInput.contextUsage") : uiText("ui.ChatInput.contextUsage2", { v0: Math.round(pct) });
  return pct === null
    ? uiText("ui.ChatInput.contextWindow", { v0: formatTokenWindow(windowTokens) })
    : uiText("ui.ChatInput.contextWindowUsed", { v0: formatTokenWindow(windowTokens), v1: Math.round(pct) });
}

export const ChatInput = memo(function ChatInput({
  projectPath, draftKey, newConversationDraftKey, active = true, showUserTodo = true, busy, hasMessages = false, attaches, setAttaches, onSend, onQueue, queueItems, onQueueAction, onStop, onPaste,
  imgInputRef, docInputRef, onImgChange, onDocChange, onPreviewImage,
  permissionMode, onPermissionModeChange, chatModel, providerId, onModelChange,
  thinkingLevel, thinkingCapped, thinkingLevels, onThinkingLevelChange,
  sessionId, onStatsClick,
}: ChatInputProps & { sessionId: string; onStatsClick: () => void }): JSX.Element {
  useUiLocale();
  const [input, setInput, captureForSend] = useComposerDraft(draftKey, newConversationDraftKey);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const optimization = useRef<string | undefined>(undefined);
  const [optimizing, setOptimizing] = useState(false);
  const [optimizationError, setOptimizationError] = useState(false);
  useEffect(() => {
    setOptimizing(false);
    setOptimizationError(false);
    return () => {
      const id = optimization.current;
      optimization.current = undefined;
      if (id) void window.electronAPI.cancelPromptOptimization(id).catch(() => {});
    };
  }, [draftKey, active]);

  const optimizeDraft = async () => {
    if (optimization.current || !input.trim()) return;
    const requestId = crypto.randomUUID();
    const original = input;
    optimization.current = requestId;
    setOptimizing(true);
    setOptimizationError(false);
    try {
      const result = await window.electronAPI.optimizePrompt({ requestId, prompt: original, model: chatModel, provider: providerId, thinkingLevel: thinkingLevel ?? "off" });
      if (optimization.current === requestId && result) setInput(current => current === original ? result : current);
    } catch {
      if (optimization.current === requestId) setOptimizationError(true);
    } finally {
      if (optimization.current === requestId) {
        optimization.current = undefined;
        setOptimizing(false);
      }
    }
  };
  const uiFontScale = useSettingsStore((s) => s.uiFontScale);

  // 输入框自适应行高（默认 1 行紧凑起步，随内容/折行/缩放平滑增高至上限后再内部滚动）
  const hasInlineAttaches = !busy && attaches.length > 0;
  const syncTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const maxHeight = 240;
    el.style.height = "auto";
    const measured = el.scrollHeight;
    const nextHeight = Math.min(measured, maxHeight);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = measured > maxHeight ? "auto" : "hidden";
  }, []);

  useIsomorphicLayoutEffect(() => {
    syncTextareaHeight();
  }, [input, uiFontScale, hasInlineAttaches, syncTextareaHeight]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastWidth = el.clientWidth;
    const ro = new ResizeObserver(() => {
      // 仅在宽度变化（窗口缩放、侧栏折叠导致折行重排）时重算高度，避免高度变化自我触发
      if (el.clientWidth !== lastWidth) {
        lastWidth = el.clientWidth;
        syncTextareaHeight();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncTextareaHeight]);
  // 上下文窗口是模型静态属性(无需会话/网络):打开页面或切模型时主动查一次并填上,
  // 这样即使没有会话、也没有 usage 广播,圆环 hover 也能显示窗口
  useEffect(() => {
    if (!chatModel || !sessionId) return;
    let alive = true;
    window.electronAPI?.agent?.getModelInfo?.(chatModel, providerId)
      .then((info) => {
        if (alive && info?.contextWindow) {
          useStatusStore.getState().setCtxPct(sessionId, undefined, info.contextWindow);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [chatModel, sessionId, providerId]);
  // 附件菜单（回形针按钮弹出：图片/文档二选一）
  const [attachExpanded, setAttachMenuOpen] = useState(false);
  const attachMenuOpen = active && attachExpanded;
  useEffect(() => { if (!active) setAttachMenuOpen(false); }, [active]);
  const attachMenuId = useId();
  const attachTrigger = useRef<HTMLButtonElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (attachMenuOpen) attachMenuRef.current?.querySelector("button")?.focus();
  }, [attachMenuOpen]);
  // 自添加模型用名称展示(值 = 请求标识),官方模型显示目录 name
  const modelLabels = useProviderLabels(providerId);
  const indicatorOrder = useDelegationStore((s) => s.order);
  const ctxPct = useStatusStore((s) => s.bySession[sessionId]?.ctxPct ?? null);
  const ctxWindow = useStatusStore((s) => s.bySession[sessionId]?.ctxWindow ?? null);
  const compacting = useStatusStore((s) => s.bySession[sessionId]?.compacting ?? false);
  const inputDisabled = compacting;
  // 渐变箭头图标 defs id：ChatInput 理论上可能多实例同时挂载，用 useId 避免重复 id
  const sendArrowGradientId = useId();
  // 忙碌且无输入 → 同一按钮形变为停止态（点击中止）；有输入 → 保持发送态（插话发送，Enter 默认排队）
  const showStopState = !inputDisabled && busy && !input.trim() && attaches.length === 0;
  const instructionPlaceholder = busy
    ? uiText("ui.ChatInput.placeholderBusy")
    : hasMessages
      ? uiText("ui.ChatInput.placeholderFollowup")
      : uiText("ui.ChatInput.instructionPlaceholder");
  // 状态指示光效配置
  const glowEffect = useSettingsStore((s) => s.glowEffect);
  const glowColorMode = useSettingsStore((s) => s.glowColorMode);
  const glowColorLight = useSettingsStore((s) => s.glowColorLight);
  const glowColorDark = useSettingsStore((s) => s.glowColorDark);
  const glowGroupsLight = useSettingsStore((s) => s.glowGroupsLight);
  const glowGroupsDark = useSettingsStore((s) => s.glowGroupsDark);
  const activeGlowGroupLight = useSettingsStore((s) => s.activeGlowGroupLight);
  const activeGlowGroupDark = useSettingsStore((s) => s.activeGlowGroupDark);
  // 流光环绕动画活跃:回合进行 ∪ 子 Agent 运行 ∪ 后台 shell 运行(替代状态栏常驻符号动画)
  const agentActive = useDelegationStore((s) => s.agentTasks.some((t) => !t.sessionId || t.sessionId === sessionId));
  const shellActive = useDelegationStore((s) => s.shellTasks.some((t) => !t.sessionId || t.sessionId === sessionId));
  const glowActive = active && (busy || agentActive || shellActive);
  // 按主题取亮/暗配置;单色模式用单色填满,多色模式用启用组的色彩组合
  const isDark = useThemeStore((s) => s.effective) === "dark";
  const glowColors = useMemo(() => {
    if (glowColorMode === "solid") {
      const single = isDark ? glowColorDark : glowColorLight;
      return [single || "#7e5bef"];
    }
    const groups = isDark ? glowGroupsDark : glowGroupsLight;
    const activeId = isDark ? activeGlowGroupDark : activeGlowGroupLight;
    const active = groups.find((g) => g.id === activeId);
    const colors = active?.colors && active.colors.length > 0 ? active.colors : ["#7e5bef"];
    return colors;
  }, [glowColorMode, isDark, glowColorLight, glowColorDark, glowGroupsLight, glowGroupsDark, activeGlowGroupLight, activeGlowGroupDark]);


  // 输入历史导航
  const HISTORY_KEY = "momentum_input_history";
  const inputHistoryRef = useRef<string[]>(
    (() => { try { const v = localStorage.getItem(HISTORY_KEY); return v ? JSON.parse(v) : []; } catch { return []; } })()
  );
  const historyPosRef = useRef(-1);
  const savedInputRef = useRef("");
  const pendingSubmit = useRef(false);
  const pendingQueueActions = useRef(new Set<string>());

  useIsomorphicLayoutEffect(() => {
    historyPosRef.current = -1;
    savedInputRef.current = "";
  }, [draftKey]);

  const submit = useCallback((recordHistory: boolean, queue = false) => {
    if (inputDisabled || pendingSubmit.current) return;
    const { text, clear } = captureForSend();
    const msg = text.trim();
    if (!msg && attaches.length === 0) return;

    pendingSubmit.current = true;
    let accepted = false;
    const send = queue && onQueue ? onQueue : onSend;
    void send(text, () => {
      accepted = true;
      pendingSubmit.current = false;
      clear();
      if (recordHistory && msg) {
        const hist = inputHistoryRef.current;
        if (msg !== hist[0]) { hist.unshift(msg); if (hist.length > 100) hist.pop(); }
        try { localStorage.setItem(HISTORY_KEY, JSON.stringify(hist)); } catch { /* 输入历史不可用 */ }
        historyPosRef.current = -1;
      }
    }).catch(error => console.error("[chat] 输入消息未提交", error)).finally(() => {
      if (!accepted) pendingSubmit.current = false;
    });
    textareaRef.current?.focus();
  }, [inputDisabled, captureForSend, attaches.length, onSend, onQueue]);

  const actOnQueue = useCallback(async (id: string, action: ChatQueueAction) => {
    if (!onQueueAction || pendingQueueActions.current.has(id)) return;
    pendingQueueActions.current.add(id);
    try {
      const result = await onQueueAction(id, action);
      if (action === "edit" && typeof result === "object") {
        setInput(current => [current, result.text].filter(Boolean).join("\n\n"));
        setAttaches(current => [...current, ...result.attaches.filter(file => !current.some(item => item.path === file.path))]);
        textareaRef.current?.focus({ preventScroll: true });
      }
    } catch {
      toast(uiText("ui.ChatInput.queueActionFailed"));
    } finally {
      pendingQueueActions.current.delete(id);
    }
  }, [onQueueAction, setInput, setAttaches]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // ↑↓ 历史导航
    if (e.key === "ArrowUp" && !e.shiftKey) {
      e.preventDefault();
      const hist = inputHistoryRef.current;
      if (hist.length === 0) return;
      if (historyPosRef.current === -1) savedInputRef.current = input;
      const next = historyPosRef.current + 1;
      if (next < hist.length) {
        historyPosRef.current = next;
        setInput(hist[next]!);
      }
    } else if (e.key === "ArrowDown" && !e.shiftKey) {
      e.preventDefault();
      const prev = historyPosRef.current - 1;
      if (prev >= 0) {
        historyPosRef.current = prev;
        setInput(inputHistoryRef.current[prev]!);
      } else if (prev === -1) {
        historyPosRef.current = -1;
        setInput(savedInputRef.current);
      }
    } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      // 忙碌时按 Enter 默认加入待发队列；需要立即插话发送时手动点击发送按钮
      submit(true, busy && Boolean(onQueue));
    }
  }, [input, setInput, submit, busy, onQueue]);

  return (
    <div className="input-card">
      {queueItems && queueItems.length > 0 && <QueuedChatMessages items={queueItems} onAction={actOnQueue} />}
      {/* 状态指示光效(活跃=bussy||agentActive||shellActive):三预设全 canvas 绘制,组件挂载即动画;
          参数固定(粗细/速度/拖尾为组件内部常量,仅颜色可改) */}
      {glowActive && glowEffect !== "off" && <ActivityGlow preset={glowEffect} colors={glowColors} />}
      {/* Compact 蒙版 */}
      {compacting && (
        <div className="absolute inset-0 z-float rounded-[var(--radius-lg)] bg-surface/70 backdrop-blur-[2px] flex items-center justify-center">
          <div className="flex items-center gap-2">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-4 h-4 text-accent animate-spin"><circle cx="8" cy="8" r="6" strokeOpacity="0.3"/><path d="M8 2a6 6 0 015.5 3.5" strokeLinecap="round"/></svg>
            <span className="text-sm text-text-secondary font-medium">{uiText("ui.ChatInput.compactingContextPleaseWait")}</span>
          </div>
        </div>
      )}
      {/* 上半：输入框 */}
      <div className="input-top">
        {hasInlineAttaches && (
          <div className="input-top-attaches">
            <AttachPreview attaches={attaches} setAttaches={setAttaches} onPreview={onPreviewImage} />
          </div>
        )}
        <div className="chat-input-field">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={onPaste}
            placeholder={compacting ? undefined : instructionPlaceholder}
            rows={1}
            disabled={inputDisabled}
            className="chat-input"
          />
          {!input && !compacting && (
            <div className="chat-input-placeholder" aria-hidden="true">{instructionPlaceholder}</div>
          )}
        </div>
      </div>
      {/* 下半：工具栏 */}
      <div className="input-bar">
        <input ref={imgInputRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/bmp,image/svg+xml" multiple className="hidden" onChange={onImgChange} />
        <input ref={docInputRef} type="file" multiple className="hidden" onChange={onDocChange} accept=".pdf,.doc,.docx,.md,.txt,.csv,.xls,.xlsx,.ts,.tsx,.js,.jsx,.py,.java,.json,.yaml,.yml,.toml,.html,.css,.sh,.env,.cfg" />
        <div className="shrink-0">
          <button
            ref={attachTrigger}
            type="button"
            data-composer-action="attach"
            className="inp-icon-btn"
            disabled={!active}
            aria-label={uiText("ui.ChatInput.attachments")}
            aria-haspopup="dialog"
            aria-expanded={attachMenuOpen}
            aria-controls={attachMenuOpen ? attachMenuId : undefined}
            onClick={() => setAttachMenuOpen((v) => !v)}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14" /></svg>
          </button>
          {attachMenuOpen && (
            <ComposerPopover anchor={attachTrigger} panel={attachMenuRef} id={attachMenuId} aria-label={uiText("ui.ChatInput.attachments")}
              onDismiss={reason => { setAttachMenuOpen(false); if (reason === "escape") attachTrigger.current?.focus(); }} className="w-max min-w-28 p-1.5"
              onKeyDown={event => {
                if (event.key === "Tab") {
                  attachTrigger.current?.focus();
                  setAttachMenuOpen(false);
                  return;
                }
                navigateMenu(event);
              }}>
              <button
                type="button"
                className="md-menu-item whitespace-nowrap"
                onClick={() => { setAttachMenuOpen(false); attachTrigger.current?.focus(); imgInputRef.current?.click(); }}
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><circle cx="5" cy="6" r="1.2"/><path d="M1.5 11l3.5-3.5 2.5 2.5 3-4 4 5"/></svg>
                <span>{uiText("ui.ChatInput.image")}</span>
              </button>
              <button
                type="button"
                className="md-menu-item whitespace-nowrap"
                onClick={() => { setAttachMenuOpen(false); attachTrigger.current?.focus(); docInputRef.current?.click(); }}
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M3 2h7l4 4v9a1 1 0 01-1 1H3a1 1 0 01-1-1V3a1 1 0 011-1z"/><path d="M10 2v4h4M6 9h4M6 12h4"/></svg>
                <span>{uiText("ui.ChatInput.document")}</span>
              </button>
            </ComposerPopover>
          )}
        </div>
        {/* 用户待办：想法与计划清单（.momentum/todos.json）——与 Mint 执行追踪(session-todos)是两套 */}
        {showUserTodo && <TodoButton projectPath={projectPath} active={active} />}
        <VoiceInputButton active={active} owner={draftKey} onText={text => setInput(current => appendVoiceTranscript(current, text))} />
        {active && <Tooltip tip={uiText(optimizing ? "prompt.optimizing" : "prompt.optimize")} className="shrink-0">
          <button type="button" data-composer-action="optimize" className="inp-icon-btn"
            disabled={!input.trim() || optimizing}
            aria-label={uiText(optimizing ? "prompt.optimizing" : "prompt.optimize")}
            aria-busy={optimizing} onClick={() => void optimizeDraft()}>
            {optimizing ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className="motion-safe:animate-spin" aria-hidden="true" focusable="false"><path d="M20 12a8 8 0 1 1-8-8" /></svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="m4 18 11-11 3 3L7 21H4v-3Z" /><path d="m12.5 9.5 3 3M19 2v5m-2.5-2.5h5M6 5v4M4 7h4" />
              </svg>
            )}
          </button>
        </Tooltip>}
        {optimizationError && <span role="status" className="text-xs text-danger">{uiText("prompt.failed")}</span>}
        <PermissionModePicker value={permissionMode} onChange={onPermissionModeChange} />
        {/* 后台指示器胶囊:agent/shell 按出现顺序排列,谁先出现谁靠左;按会话过滤(委派是主会话发起的) */}
        {/* ml-[7px]:补偿左侧 TodoButton 角标 badge 的向右溢出(5px+ring 2px)——胶囊与角标视觉间距对齐其他按钮的 8px */}
        {/* gap-3:胶囊之间(agent/shell 并排)间距 12px,对称生效与排列顺序无关 */}
        <div className="flex items-center gap-3 shrink-0 ml-[7px]">
          {indicatorOrder.map((k) => (k === "agent" ? <AgentBar key="agent" sessionId={sessionId} /> : <ShellBar key="shell" sessionId={sessionId} />))}
        </div>
        <span className="inp-gap" />
        <PlanUsageButton />
        {/* 模型与思考强度整合选择器：收束为一个紧凑胶囊按钮与单弹层 */}
        <ModelThinkingPicker
          active={active}
          chatModel={chatModel}
          providerId={providerId}
          modelLabels={modelLabels}
          onModelChange={onModelChange}
          thinkingLevel={thinkingLevel}
          thinkingCapped={thinkingCapped}
          thinkingLevels={thinkingLevels}
          onThinkingLevelChange={onThinkingLevelChange}
        />
        {/* 上下文使用率环:点击打开统计;百分比 hover 悬浮显示(圈内不常驻数字,悬浮向上与缓存命中率一致) */}
        <Tooltip tip={ctxTip(ctxPct, ctxWindow)} className="shrink-0">
          <button type="button" className="ctx-ring" onClick={onStatsClick} aria-label={ctxTip(ctxPct, ctxWindow)} aria-haspopup="dialog">
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
              <circle className="ctx-ring-track" cx="10" cy="10" r="8"/>
              <circle className="ctx-ring-fill" cx="10" cy="10" r="8"
                strokeDasharray="50.27" strokeDashoffset={ctxPct === null ? 50.27 : 50.27 * (1 - ctxPct / 100)}/>
            </svg>
          </button>
        </Tooltip>
        <button
          type="button"
          className={`send-btn${showStopState ? " is-stop" : ""}`}
          aria-label={showStopState ? uiText("ui.AgentBar.stop") : busy ? uiText("ui.ChatInput.sendNow") : uiText("ui.AskUserCard.send")}
          title={showStopState ? uiText("ui.AgentBar.stop") : busy ? uiText("ui.ChatInput.sendNow") : uiText("ui.AskUserCard.send")}
          disabled={inputDisabled || (!showStopState && !input.trim() && attaches.length === 0)}
          onClick={() => (showStopState ? onStop() : submit(true, false))}
        >
          {/* 发送/停止真形变：箭头与方块写成等顶点（9 点）同结构 path，CSS d 属性连续插值；
              渐变层与白色层共享同一形变几何，透明度交叉实现平滑变色（样式见 .send-morph） */}
          <span className="send-btn-icon" aria-hidden="true">
            <svg width="15" height="17" viewBox="0 0 30 34" fill="none">
              <defs>
                <linearGradient id={sendArrowGradientId} x1="0" y1="32" x2="29" y2="1" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#7E5BEF" />
                  <stop offset="50%" stopColor="#B05AB5" />
                  <stop offset="100%" stopColor="#DF5A74" />
                </linearGradient>
              </defs>
              <path className="send-morph send-morph-grad" fill={`url(#${sendArrowGradientId})`} />
              <path className="send-morph send-morph-solid" fill="currentColor" />
            </svg>
          </span>
        </button>
      </div>
    </div>
  );
});
