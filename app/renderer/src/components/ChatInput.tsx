import { RoundedIcon } from "./ui/RoundedIcon";
import { ComposerSendButton, PermissionModePicker, type PermissionMode } from "./ComposerControls";
export type { PermissionMode } from "./ComposerControls";
import { VoiceInputButton } from "./VoiceInputButton";
import { useVoiceTranscript } from "../lib/use-voice-transcript";
import { useUiPatchBlocker } from "../lib/ui-patch-state";
import { uiText, useUiLocale } from "../lib/i18n";
import { memo, useRef, useState, useCallback, useMemo, useEffect, useLayoutEffect, useId, useImperativeHandle, type Ref } from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
import { navigateMenu } from "./ui/menu";
import { thinkingLevelLabel, thinkingLevelOptions } from "../lib/thinking-options";
import { useStatusStore } from "../stores/status-store";
import { useDelegationStore } from "../stores/delegation-store";
import { Tooltip } from "./ui/Tooltip";
import { PlanUsageButton } from "./PlanUsageButton";
import { TodoButton } from "./TodoButton";
import { ComposerPopover } from "./ui/ComposerPopover";
import { AgentBar } from "./AgentBar";
import { ShellBar } from "./ShellBar";
import { ThinkingIcon } from "./ThinkingIcon";
import { ProviderModelMenu, useProviderLabels, type ChooseModel } from "./ProviderModelMenu";
import { formatTokenWindow } from "../lib/token-format";
import { logPredictionUi, useComposerPrediction, type PredictionCache } from "../lib/use-composer-prediction";
import { useComposerDraft } from "../lib/use-composer-draft";
import { BlurMorphText } from "./ui/BlurMorphText";
import { ThinkingEffortSlider } from "./ui/ThinkingEffortSlider";
import type { ChatQueueDraft } from "@shared/chat-message-queue";
import { providerDisplayName } from "../lib/provider-brands";
import { useSettingsStore } from "../stores/settings-store";
import { ContextUsageIndicator } from "./ContextUsageIndicator";
import { motionAllowed, motionTiming } from "../lib/material-motion";
import { usePrefersReducedMotion } from "../lib/use-prefers-reduced-motion";
import "./composer-layout.css";

interface AttachItem { name: string; path: string; dataUrl?: string; kind: "image" | "doc"; }

interface ChatInputProps {
  predictionId?: string;
  predictionCache?: PredictionCache;
  projectPath: string;
  draftKey: string;
  newConversationDraftKey: string;
  onDraftPresenceChange?: (present: boolean) => void;
  active?: boolean;
  showUserTodo?: boolean;
  showPermissionPicker?: boolean;
  showBackgroundTasks?: boolean;
  captureTodo?: Ref<(text: string) => void>;
  phase: "idle" | "running" | "interrupted" | "resuming";
  waiting?: boolean;
  hasMessages?: boolean;
  attaches: AttachItem[];
  setAttaches: (a: AttachItem[] | ((prev: AttachItem[]) => AttachItem[])) => void;
  onSend: (text: string, onAccepted: () => void) => Promise<void>;
  restoreQueuedDraft?: Ref<(draft: ChatQueueDraft) => void>;
  onStop: () => void;
  onContinue?: () => void;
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


// 档位值与顺序共用；显示名称由当前界面语言解析。

interface ModelThinkingPickerProps {
  active: boolean;
  focusDraft?: () => void;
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
  focusDraft,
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
      <ComposerPopover
          open={open}
          anchor={triggerRef}
          panel={panelRef}
          align="end"
          observeAnchor={false}
          id={panelId}
          aria-label={`${uiText("settings.providers")} / ${uiText("ui.ChatInput.thinkingLevel")}`}
          className="model-thinking-popover"
          onDismiss={(reason) => {
            setExpanded(false);
            if (reason === "escape") triggerRef.current?.focus();
          }}
        >
          {() => <ProviderModelMenu providerId={providerId} modelLabels={modelLabels} chatModel={chatModel}
            onModelChange={(model, provider, label) => {
              const change = onModelChange(
                model,
                provider,
                providerModelLabel(provider, modelLabels, label ?? model),
                chatModel ? providerModelLabel(providerId, modelLabels, chatModel) : undefined,
              );
              // ChatPanel waits for the switch on send. Return focus before the next keystroke.
              if (focusDraft) {
                setExpanded(false);
                focusDraft();
              }
              return change;
            }}
            onReselect={() => {
              setExpanded(false);
              if (focusDraft) focusDraft();
              else triggerRef.current?.focus();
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
          </ProviderModelMenu>}
      </ComposerPopover>
    </div>
  );
}

interface AttachPreviewProps {
  attaches: AttachItem[];
  setAttaches: (a: AttachItem[] | ((prev: AttachItem[]) => AttachItem[])) => void;
  input: React.RefObject<HTMLTextAreaElement | null>;
  /** 点击图片缩略图查看原图(自实现 ImageViewer,非系统预览);不传则缩略图不可点 */
  onPreview?: (src: string, name: string, source?: HTMLElement) => void;
}

const AttachPreview = memo(function AttachPreview({ attaches, setAttaches, input, onPreview }: AttachPreviewProps): JSX.Element {
  const list = useRef<HTMLDivElement>(null);
  const before = useRef(new Map<HTMLElement, DOMRect>());
  const removeAttach = useCallback((item: AttachItem, e: React.MouseEvent) => {
    e.stopPropagation(); // ✕ 在缩略图点击层之上,阻止冒泡误触查看原图
    if (document.activeElement === e.currentTarget) input.current?.focus({ preventScroll: true });
    if (list.current && motionAllowed(list.current)) {
      for (const node of list.current.querySelectorAll<HTMLElement>(".composer-attachment")) {
        before.current.set(node, node.getBoundingClientRect());
      }
    }
    setAttaches(prev => prev.filter(file => file !== item));
  }, [setAttaches, input]);

  useIsomorphicLayoutEffect(() => {
    const positions = before.current;
    if (!positions.size) return;
    before.current = new Map();
    if (!list.current || !motionAllowed(list.current)) return;
    // 连续删除时从缩略图当前绘制的位置接续，先批量完成测量再启动动画。
    for (const node of positions.keys()) for (const animation of node.getAnimations()) {
      if (animation.id === "attachment-shift") animation.cancel();
    }
    const moves = [...positions].filter(([node]) => node.isConnected).map(([node, from]) => {
      const to = node.getBoundingClientRect();
      return { node, x: from.left - to.left, y: from.top - to.top };
    });
    const timing = motionTiming(list.current).spatialTrack;
    for (const { node, x, y } of moves) {
      if (Math.abs(x) + Math.abs(y) < 1) continue;
      node.animate([{ translate: `${x}px ${y}px` }, { translate: "0 0" }], { ...timing, id: "attachment-shift" });
    }
  }, [attaches]);

  return (
    <div ref={list} className="flex flex-wrap items-end gap-1.5">
      {attaches.map(a => a.kind === "image" && a.dataUrl ? (
        // 图片附件:固定 64×64 容器,图片 object-contain 按最长边 64 居中显示(横图限宽/竖图限高,
        // 纵横比保持),删除按钮贴容器右上角;点击缩略图(✕ 除外)查看原图
        <div
          key={a.path}
          className="composer-attachment relative shrink-0 w-16 h-16 rounded-[var(--radius-lg)] bg-surface-alt overflow-hidden"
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
            onMouseDown={event => event.preventDefault()} onClick={e => removeAttach(a, e)}
          >✕</button>
        </div>
      ) : (
        // 文档附件:与图片同款 64×64 容器,仅显示文档名(单行截断居中,无图标)
        <div key={a.path} className="composer-attachment relative shrink-0 w-16 h-16 rounded-[var(--radius-lg)] bg-surface-alt overflow-hidden flex items-center justify-center px-1">
          <span className="truncate w-full text-center text-[length:var(--text-11)] text-text-primary leading-tight">{a.name}</span>
          <button
            type="button"
            className="absolute top-0 right-0 w-5 h-5 rounded-tr-[var(--radius-lg)] bg-surface-alt/95 text-text-secondary hover:text-danger transition-colors flex items-center justify-center text-[length:var(--text-11)] leading-none"
            onMouseDown={event => event.preventDefault()} onClick={e => removeAttach(a, e)}
          >✕</button>
        </div>
      ))}
    </div>
  );
});

// 浏览器负责排版和原生光标滚动。只在内容实际增减行时调整外框，不在每次按键后重置 textarea。
function useComposerLayout(active: boolean, owner: string, input: React.RefObject<HTMLTextAreaElement | null>) {
  const files = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();
  const lite = useSettingsStore(state => state.performanceProfile.tier === "lite");
  useIsomorphicLayoutEffect(() => {
    const area = input.current;
    const text = area?.parentElement;
    const strip = files.current;
    if (!active || reduced || lite || !area || !text || !strip || typeof ResizeObserver === "undefined") return;
    // 侧栏折叠/展开会逐帧改变宽度；高度未变时跳过样式与属性写入，避免无意义的布局与过渡重排。
    let lastTextHeight = -1;
    let lastStripHeight = -1;
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const shell = entry.target.parentElement;
        const height = entry.borderBoxSize[0]?.blockSize;
        if (!shell || height === undefined) continue;
        if (entry.target === text) {
          if (height === lastTextHeight) continue;
          lastTextHeight = height;
          // 在尺寸改变的这一帧选择锚点。末尾续写时保住新行，编辑开头则不裁掉光标；
          // 过渡途中点击菜单失焦，也不在两种对齐方式间跳动。
          const stickTail = document.activeElement === area
            && area.value.length > 0 && area.selectionEnd === area.value.length;
          if (shell.hasAttribute("data-tail") !== stickTail) shell.toggleAttribute("data-tail", stickTail);
        } else {
          if (height === lastStripHeight) continue;
          lastStripHeight = height;
        }
        shell.style.setProperty("--composer-height", `${height}px`);
      }
    });
    observer.observe(strip, { box: "border-box" });
    observer.observe(text, { box: "border-box" });
    return () => {
      observer.disconnect();
      strip.parentElement?.style.removeProperty("--composer-height");
      text.parentElement?.style.removeProperty("--composer-height");
      text.parentElement?.removeAttribute("data-tail");
    };
  }, [active, owner, reduced, lite, input]);
  return files;
}

/** 使用率环的悬浮文案：始终带上当前模型的实际窗口，改参数后一眼能看出是否生效 */
function ctxTip(pct: number | null, windowTokens: number | null): string {
  if (windowTokens === null) return pct === null ? uiText("ui.ChatInput.contextUsage") : uiText("ui.ChatInput.contextUsage2", { v0: Math.round(pct) });
  return pct === null
    ? uiText("ui.ChatInput.contextWindow", { v0: formatTokenWindow(windowTokens) })
    : uiText("ui.ChatInput.contextWindowUsed", { v0: formatTokenWindow(windowTokens), v1: Math.round(pct) });
}

function providerModelLabel(providerId: string | undefined, labels: Record<string, string>, model: string): string {
  const name = labels[model] ?? model;
  const provider = providerId && useSettingsStore.getState().apiProviders?.configs[providerId];
  return provider ? `${name} (${providerDisplayName(provider)})` : name;
}

/** 仅在实验开启且完整性能模式下跟踪输入卡片内的局部反光。 */
function useComposerLight(active: boolean) {
  const card = useRef<HTMLDivElement>(null);
  const enabled = useSettingsStore(s => s.labsNewUi && s.performanceProfile.tier === "full");
  useEffect(() => {
    const node = card.current;
    if (!node || !enabled || !active) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0, x = 0, y = 0;
    const update = () => {
      frame = 0;
      const bounds = node.getBoundingClientRect();
      node.style.setProperty("--frost-point", `${Math.round(x - bounds.left)}px ${Math.round(y - bounds.top)}px`);
      if (!node.hasAttribute("data-frost-lit")) node.dataset.frostLit = "";
    };
    const track = (event: PointerEvent) => {
      if (!event.isPrimary || reduced.matches) return;
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = requestAnimationFrame(update);
    };
    const clear = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      delete node.dataset.frostLit;
    };
    const release = (event: PointerEvent) => { if (event.pointerType === "touch") clear(); };
    node.addEventListener("pointermove", track);
    node.addEventListener("pointerdown", track);
    node.addEventListener("pointerleave", clear);
    node.addEventListener("pointercancel", clear);
    node.addEventListener("pointerup", release);
    window.addEventListener("blur", clear);
    reduced.addEventListener("change", clear);
    return () => {
      clear();
      node.style.removeProperty("--frost-point");
      node.removeEventListener("pointermove", track);
      node.removeEventListener("pointerdown", track);
      node.removeEventListener("pointerleave", clear);
      node.removeEventListener("pointercancel", clear);
      node.removeEventListener("pointerup", release);
      window.removeEventListener("blur", clear);
      reduced.removeEventListener("change", clear);
    };
  }, [active, enabled]);
  return card;
}

export const ChatInput = memo(function ChatInput({
  predictionId, predictionCache, projectPath, draftKey, newConversationDraftKey, active = true, showUserTodo = true, showPermissionPicker = true, showBackgroundTasks = true, captureTodo, phase, waiting = false, hasMessages = false, attaches, setAttaches, onSend, restoreQueuedDraft, onStop, onContinue, onPaste,
  imgInputRef, docInputRef, onImgChange, onDocChange, onPreviewImage,
  permissionMode, onPermissionModeChange, chatModel, providerId, onModelChange,
  thinkingLevel, thinkingCapped, thinkingLevels, onThinkingLevelChange,
  sessionId, onStatsClick, onDraftPresenceChange,
}: ChatInputProps & { sessionId: string; onStatsClick: () => void }): JSX.Element {
  useUiLocale();
  const cardRef = useComposerLight(active);
  const busy = phase === "running" || phase === "resuming";
  const [input, setInput, captureForSend, draftReady] = useComposerDraft(draftKey, newConversationDraftKey);
  const hasDraft = input.length > 0;
  useIsomorphicLayoutEffect(() => { onDraftPresenceChange?.(hasDraft); }, [hasDraft, onDraftPresenceChange]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const voiceField = useRef<HTMLDivElement>(null);
  const voiceGap = useRef<HTMLSpanElement>(null);
  useImperativeHandle(restoreQueuedDraft, () => (draft: ChatQueueDraft) => {
    setInput(current => [current, draft.text].filter(Boolean).join("\n\n"));
    setAttaches(current => [...current, ...draft.attaches.filter(file => !current.some(item => item.path === file.path))]);
    textareaRef.current?.focus({ preventScroll: true });
  }, [setInput, setAttaches]);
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

  const [composing, setComposing] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  useUiPatchBlocker(!draftReady || composing || voiceBusy || optimizing || attachMenuOpen);
  const { text: prediction, dismiss, predictionLayer } = useComposerPrediction(predictionId, sessionId,
    JSON.stringify([draftKey, providerId, chatModel]), phase !== "idle" || waiting || compacting
      || hasDraft || attaches.length > 0 || attachMenuOpen || optimizing || composing, active, draftReady, predictionCache);
  // 录音及转写期间隐藏预测及其 Tab 入口，取消后仍可继续使用。
  const suggestion = voiceBusy ? "" : prediction;
  const fileStrip = useComposerLayout(active && draftReady && !voiceBusy, draftKey, textareaRef);
  const prepareTranscript = useVoiceTranscript(textareaRef, input, draftKey, active);
  const acceptSuggestion = useCallback(() => {
    if (!suggestion || textareaRef.current?.value !== "") return;
    logPredictionUi(sessionId, "accepted");
    dismiss();
    setInput(current => current || suggestion);
    textareaRef.current.focus({ preventScroll: true });
  }, [suggestion, dismiss, setInput, sessionId]);

  const running = active && busy && !waiting && !compacting;
  // 忙碌且无输入时显示停止按钮。有消息待发时，点击与回车共用发送入口。
  const showStopState = busy && !input.trim() && attaches.length === 0;
  const showContinue = phase === "interrupted" && !!onContinue && !input.trim() && attaches.length === 0;
  const instructionPlaceholder = busy
    ? uiText("ui.ChatInput.placeholderBusy")
    : hasMessages
      ? uiText("ui.ChatInput.placeholderFollowup")
      : uiText("ui.ChatInput.instructionPlaceholder");
  // 输入历史导航
  const inputHistoryRef = useRef<string[] | undefined>(undefined);
  const inputHistory = useCallback(() => {
    if (!inputHistoryRef.current) {
      try {
        const parsed: unknown = JSON.parse(localStorage.getItem("momentum_input_history") ?? "[]");
        inputHistoryRef.current = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 100) : [];
      } catch { inputHistoryRef.current = []; }
    }
    return inputHistoryRef.current;
  }, []);
  const historyPosRef = useRef(-1);
  const savedInputRef = useRef("");
  const pendingSubmit = useRef(false);

  const insertTodo = useCallback((text: string) => {
    historyPosRef.current = -1;
    setInput(current => [current, text].filter(Boolean).join("\n\n"));
    textareaRef.current?.focus({ preventScroll: true });
  }, [setInput]);

  useIsomorphicLayoutEffect(() => {
    historyPosRef.current = -1;
    savedInputRef.current = "";
  }, [draftKey]);

  const submit = useCallback(() => {
    if (pendingSubmit.current) return;
    const { text, clear } = captureForSend();
    const msg = text.trim();
    if (!msg && attaches.length === 0) return;

    pendingSubmit.current = true;
    let accepted = false;
    void onSend(text, () => {
      accepted = true;
      pendingSubmit.current = false;
      clear();
      if (msg) {
        const hist = inputHistory();
        if (msg !== hist[0]) { hist.unshift(msg); if (hist.length > 100) hist.pop(); }
        try { localStorage.setItem("momentum_input_history", JSON.stringify(hist)); } catch { /* 输入历史不可用 */ }
        historyPosRef.current = -1;
      }
    }).catch(error => console.error("[chat] 输入消息未提交", error)).finally(() => {
      if (!accepted) pendingSubmit.current = false;
    });
    textareaRef.current?.focus({ preventScroll: true });
  }, [captureForSend, attaches.length, onSend, inputHistory]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (composing || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || (e.ctrlKey && e.altKey)) return;
    if (suggestion && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey
      && (e.key === "Tab" || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Tab") acceptSuggestion();
      else { logPredictionUi(sessionId, "dismissed"); dismiss(); }
      return;
    }
    // 选区、换行和自动折行时保留原生光标移动，不用历史记录替换编辑中的全文。
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const area = textareaRef.current;
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || !area || area.selectionStart !== area.selectionEnd) return;
      if (historyPosRef.current === -1 && input
        && (input.includes("\n") || area.scrollHeight > Math.ceil(parseFloat(getComputedStyle(area).minHeight)))) return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      const hist = inputHistory();
      if (hist.length === 0) return;
      if (historyPosRef.current === -1) savedInputRef.current = input;
      const next = historyPosRef.current + 1;
      if (next < hist.length) {
        historyPosRef.current = next;
        setInput(hist[next]!);
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const prev = historyPosRef.current - 1;
      if (prev >= 0) {
        historyPosRef.current = prev;
        setInput(inputHistory()[prev]!);
      } else if (prev === -1) {
        historyPosRef.current = -1;
        setInput(savedInputRef.current);
      }
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }, [input, setInput, submit, inputHistory, composing, suggestion, acceptSuggestion, dismiss, sessionId]);

  return (
    <div ref={cardRef} className="input-card" data-turn-phase={phase}>
      {/* 上半：输入框 */}
      <div className="composer-files">
        <div ref={fileStrip}>
          {attaches.length > 0 && (
            <div className="input-top-attaches">
              <AttachPreview attaches={attaches} setAttaches={setAttaches} input={textareaRef} onPreview={onPreviewImage} />
            </div>
          )}
        </div>
      </div>
      <div className="input-top">
        <div className="chat-input-field" ref={voiceField}>
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => { historyPosRef.current = -1; setInput(e.target.value); }}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => { setComposing(true); dismiss(); }}
            onCompositionEnd={() => setComposing(false)}
            onBlur={() => setComposing(false)}
            onPaste={event => { dismiss(); onPaste(event); }}
            placeholder={suggestion || instructionPlaceholder}
            rows={1}
            className="chat-input"
          />
          {suggestion ? (
            <div ref={predictionLayer} className="chat-input-placeholder chat-prediction">
              <span aria-hidden="true">{suggestion}</span>
              <button type="button" aria-label={uiText("ui.ChatInput.acceptPrediction")}
                onMouseDown={event => event.preventDefault()} onClick={acceptSuggestion}>Tab</button>
            </div>
          ) : !input && (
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
            <RoundedIcon name="add" size={17} />
          </button>
          <ComposerPopover open={attachMenuOpen} anchor={attachTrigger} panel={attachMenuRef} id={attachMenuId} aria-label={uiText("ui.ChatInput.attachments")}
              onDismiss={reason => { setAttachMenuOpen(false); if (reason === "escape") attachTrigger.current?.focus(); }} className="w-max min-w-28 p-1.5"
              onKeyDown={event => {
                if (event.key === "Tab") {
                  attachTrigger.current?.focus();
                  setAttachMenuOpen(false);
                  return;
                }
                navigateMenu(event);
              }}>
            {() => <>
              <button
                type="button"
                className="md-menu-item whitespace-nowrap"
                onClick={() => { setAttachMenuOpen(false); attachTrigger.current?.focus(); imgInputRef.current?.click(); }}
              >
                <RoundedIcon name="image" />
                <span>{uiText("ui.ChatInput.image")}</span>
              </button>
              <button
                type="button"
                className="md-menu-item whitespace-nowrap"
                onClick={() => { setAttachMenuOpen(false); attachTrigger.current?.focus(); docInputRef.current?.click(); }}
              >
                <RoundedIcon name="document" />
                <span>{uiText("ui.ChatInput.document")}</span>
              </button>
            </>}
          </ComposerPopover>
        </div>
        {showUserTodo && <TodoButton projectPath={projectPath} active={active} captureTodo={captureTodo}
          onInsert={insertTodo} draftReady={draftReady} />}
        {active && <Tooltip tip={uiText(optimizing ? "prompt.optimizing" : "prompt.optimize")} className="shrink-0">
          <button type="button" data-composer-action="optimize" className="inp-icon-btn"
            disabled={!input.trim() || optimizing}
            aria-label={uiText(optimizing ? "prompt.optimizing" : "prompt.optimize")}
            aria-busy={optimizing} onClick={() => void optimizeDraft()}>
            {optimizing ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className="motion-safe:animate-spin" aria-hidden="true" focusable="false"><path d="M20 12a8 8 0 1 1-8-8" /></svg>
            ) : (
              <RoundedIcon name="wand" size={17} />
            )}
          </button>
        </Tooltip>}
        {optimizationError && <span role="status" className="text-xs text-danger">{uiText("prompt.failed")}</span>}
        {showPermissionPicker && <PermissionModePicker value={permissionMode} onChange={onPermissionModeChange} disabled={!active} />}
        {/* 后台指示器胶囊:agent/shell 按出现顺序排列,谁先出现谁靠左;按会话过滤(委派是主会话发起的) */}
        {/* ml-[7px]:补偿左侧 TodoButton 角标 badge 的向右溢出(5px+ring 2px)——胶囊与角标视觉间距对齐其他按钮的 8px */}
        {/* gap-3:胶囊之间(agent/shell 并排)间距 12px,对称生效与排列顺序无关 */}
        {showBackgroundTasks && <div className="composer-background-tasks flex items-center gap-3 shrink-0 ml-[7px]">
          {indicatorOrder.map((k) => (k === "agent" ? active && <AgentBar key="agent" sessionId={sessionId} /> : <ShellBar key="shell" sessionId={sessionId} />))}
        </div>}
        <span className="inp-gap" ref={voiceGap} />
        <PlanUsageButton />
        {/* 模型与思考强度整合选择器：收束为一个紧凑胶囊按钮与单弹层 */}
        <div className="composer-send-group">
          <ModelThinkingPicker
            active={active}
            focusDraft={hasDraft || attaches.length > 0 ? () => textareaRef.current?.focus({ preventScroll: true }) : undefined}
            chatModel={chatModel}
            providerId={providerId}
            modelLabels={modelLabels}
            onModelChange={onModelChange}
            thinkingLevel={thinkingLevel}
            thinkingCapped={thinkingCapped}
            thinkingLevels={thinkingLevels}
            onThinkingLevelChange={onThinkingLevelChange}
          />
          {/* 上下文使用率指示器:点击打开统计;百分比 hover 悬浮显示(不常驻数字,悬浮向上与缓存命中率一致) */}
          <Tooltip tip={compacting ? `${ctxTip(ctxPct, ctxWindow)} · ${uiText("ui.ChatPanel.contextNeedsCompactionCompacting")}` : ctxTip(ctxPct, ctxWindow)} className="shrink-0">
            <ContextUsageIndicator

              compacting={compacting}
              ctxPct={ctxPct}
              label={compacting ? `${ctxTip(ctxPct, ctxWindow)} · ${uiText("ui.ChatPanel.contextNeedsCompactionCompacting")}` : ctxTip(ctxPct, ctxWindow)}
              onClick={onStatsClick}
            />
          </Tooltip>
          <VoiceInputButton active={active} owner={draftKey} waveformTarget={hasDraft ? voiceGap : voiceField} onBusyChange={setVoiceBusy} onText={text => {
            historyPosRef.current = -1;
            setInput(prepareTranscript(text));
          }} />
          <ComposerSendButton resume={showContinue} stop={showStopState} waiting={!running}
            label={showContinue ? uiText("environment.continue") : showStopState ? uiText("ui.AgentBar.stop") : busy ? uiText("ui.ChatInput.queueSend") : uiText("ui.AskUserCard.send")}
            disabled={!showContinue && !showStopState && !input.trim() && attaches.length === 0}
            onClick={() => (showStopState ? onStop() : showContinue ? onContinue?.() : submit())} />
        </div>
      </div>
    </div>
  );
});
