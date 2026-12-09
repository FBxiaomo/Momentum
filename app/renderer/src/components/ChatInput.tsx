import { uiText, useUiLocale } from "../lib/i18n";
import { memo, useRef, useState, useCallback, useMemo, useEffect, useLayoutEffect, useId } from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
import { createPortal } from "react-dom";
import { useSettingsStore } from "../stores/settings-store";
import { thinkingLevelLabel, thinkingLevelOptions } from "../lib/thinking-options";
import { useStatusStore } from "../stores/status-store";
import { useDelegationStore } from "../stores/delegation-store";
import { useThemeStore } from "../stores/theme-store";
import { Tooltip } from "./ui/Tooltip";
import { PlanUsageButton } from "./PlanUsageButton";
import { TodoButton } from "./TodoButton";
import { ComposerPopover } from "./ui/ComposerPopover";
import { ProjectMenuIcon } from "./ui/ProjectMenuIcon";
import { AgentBar } from "./AgentBar";
import { ShellBar } from "./ShellBar";
import { ActivityGlow } from "./ActivityGlow";
import { ThinkingIcon } from "./ThinkingIcon";
import { ModelGlyph } from "./ModelGlyph";
import { formatTokenWindow } from "../lib/token-format";
import { useComposerDraft } from "../lib/use-composer-draft";
import { QueuedChatMessages } from "./QueuedChatMessages";
import { toast } from "./ui/Toast";
import type { ChatQueueAction, ChatQueueDraft, ChatQueueItem } from "@shared/chat-message-queue";

interface AttachItem { name: string; path: string; dataUrl?: string; kind: "image" | "doc"; }

interface ChatInputProps {
  projectPath: string;
  draftKey: string;
  newConversationDraftKey: string;
  active?: boolean;
  busy: boolean;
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
  onModelChange: (m: string) => void;
  thinkingLevel: string;
  /** 被模型能力裁剪后实际生效的等级（与所选不同时非空，用于向用户说明） */
  thinkingCapped?: string | null;
  /** 当前模型支持的思考等级（只展示这些档位；为空表示未知，展示全部） */
  thinkingLevels?: string[] | null;
  onThinkingLevelChange: (v: string) => void;
}

/** 权限三档（主进程 PermissionMode 在渲染层的副本；三档定义见 permission/execution-context.ts） */
export type PermissionMode = "readonly" | "standard" | "full";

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
};

const PERMISSION_MODES: PermissionMode[] = ["readonly", "standard", "full"];

function PermissionShieldIcon({ mode, className }: { mode: PermissionMode; className?: string }): JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      {mode === "full" ? (
        <><path d="M12 8v4" /><path d="M12 16h.01" /></>
      ) : mode === "readonly" ? (
        <><rect x="9" y="11" width="6" height="5" rx="1" /><path d="M10.5 11V9.5a1.5 1.5 0 0 1 3 0V11" /></>
      ) : (
        <path d="m9 12 2 2 4-4" />
      )}
    </svg>
  );
}

/** 输入栏权限选择器：用清晰的三项菜单替代循环开关，且固定定位避免被聊天容器裁切。 */
function PermissionModePicker({ value, onChange }: { value: PermissionMode; onChange: (mode: PermissionMode) => void }): JSX.Element {
  useUiLocale();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number; above: boolean } | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setPosition(null);
  }, []);

  const openMenu = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    // 与模型选择器一致：默认向下展开；只有贴近窗口底部时才翻到上方。
    // left 保存触发器中心点，菜单通过 translateX(-50%) 与它水平居中。
    setPosition({ left: rect.left + rect.width / 2, top: rect.bottom + 4, above: false });
    setOpen(true);
  }, []);

  const toggle = useCallback(() => {
    if (open) close();
    else openMenu();
  }, [close, open, openMenu]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !panelRef.current?.contains(target)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [close, open]);

  // 菜单实际尺寸只在挂载后可得：钳制左右边距，窗口底部空间不足时改为向上展开。
  useEffect(() => {
    if (!open || !position || !panelRef.current || !triggerRef.current) return;
    const panel = panelRef.current.getBoundingClientRect();
    const trigger = triggerRef.current.getBoundingClientRect();
    const enoughRoomBelow = trigger.bottom + panel.height + 4 <= window.innerHeight;
    const nextAbove = !enoughRoomBelow;
    const nextLeft = Math.max(panel.width / 2 + 8, Math.min(trigger.left + trigger.width / 2, window.innerWidth - panel.width / 2 - 8));
    const nextTop = nextAbove ? trigger.top - 4 : trigger.bottom + 4;
    if (nextLeft !== position.left || nextTop !== position.top || nextAbove !== position.above) {
      setPosition({ left: nextLeft, top: nextTop, above: nextAbove });
    }
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const selectedIndex = PERMISSION_MODES.indexOf(value);
    requestAnimationFrame(() => optionRefs.current[selectedIndex]?.focus());
  }, [open, value]);

  const moveFocus = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const count = PERMISSION_MODES.length;
    const next = (index + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
    optionRefs.current[next]?.focus();
  };

  const current = PERMISSION_LABEL[value];
  const color = value === "full" ? "text-[var(--color-permission-on)]" : "text-text-secondary";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) openMenu();
          }
        }}
        className={`permission-mode-trigger ${color}`}
        aria-label={uiText("ui.ChatInput.permissionMode", { v0: current.text })}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <PermissionShieldIcon mode={value} />
        <span className="permission-mode-trigger-label">{current.text}</span>
        <svg className={`permission-mode-chevron ${open ? "rotate-180" : ""}`} width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 4.5 3 3 3-3" /></svg>
      </button>
      {open && position && createPortal(
        <div
          ref={panelRef}
          role="menu"
          aria-label={uiText("ui.ChatInput.choosePermissionMode")}
          className="permission-mode-menu"
          style={{ left: position.left, top: position.top, transform: position.above ? "translate(-50%, -100%)" : "translateX(-50%)" }}
        >
          {PERMISSION_MODES.map((mode, index) => {
            const item = PERMISSION_LABEL[mode];
            const selected = mode === value;
            return (
              <button
                key={mode}
                ref={(node) => { optionRefs.current[index] = node; }}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                className={`permission-mode-option ${selected ? "is-selected" : ""} ${mode === "full" ? "is-full" : ""}`}
                onClick={() => { onChange(mode); close(); }}
                onKeyDown={(event) => moveFocus(event, index)}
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

        </div>,
        document.body,
      )}
    </>
  );
}

// 档位值与顺序共用；显示名称由当前界面语言解析。

interface ModelThinkingPickerProps {
  active: boolean;
  chatModel: string;
  availableModels: string[];
  modelLabels: Record<string, string>;
  onModelChange: (m: string) => void;
  thinkingLevel: string;
  thinkingCapped?: string | null;
  thinkingLevels?: string[] | null;
  onThinkingLevelChange: (v: string) => void;
}

/** 输入栏「模型 + 思考强度」整合选择器：单按钮呈现当前模型与思考档位，单弹层集中切换。 */
function ModelThinkingPicker({
  active,
  chatModel,
  availableModels,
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

  const modelOptions = useMemo(
    () => availableModels.map((m) => ({ value: m, label: modelLabels[m] ?? m })),
    [availableModels, modelLabels],
  );
  const currentModelLabel = useMemo(() => {
    const matched = modelOptions.find((o) => o.value === chatModel);
    if (matched) return matched.label;
    if (chatModel) return modelLabels[chatModel] ?? chatModel;
    return uiText("ui.ChatInput.noModelsAvailable");
  }, [chatModel, modelLabels, modelOptions]);

  const thinkingOptions = useMemo(() => thinkingLevelOptions(thinkingLevels), [thinkingLevels]);
  const currentThinkingLabel = thinkingLevelLabel(thinkingLevel);
  const thinkingEnabled = thinkingLevel !== "off";

  useEffect(() => {
    if (!open) return;
    const selected = panelRef.current?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]');
    const fallback = panelRef.current?.querySelector<HTMLButtonElement>("button");
    const target = selected ?? fallback;
    target?.focus();
    selected?.scrollIntoView({ block: "nearest" });
  }, [open]);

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
        <span className="model-thinking-model">{currentModelLabel}</span>
        <span className="model-thinking-sep" aria-hidden="true" />
        <span className={`model-thinking-badge ${thinkingEnabled ? "is-active" : ""}`}>
          <ThinkingIcon className="model-thinking-brain" />
          <span>{currentThinkingLabel}</span>
        </span>
        <svg
          className={`permission-mode-chevron ${open ? "rotate-180" : ""}`}
          width="11"
          height="11"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 4.5 6 7.5 9 4.5" />
        </svg>
      </button>
      {open && (
        <ComposerPopover
          anchor={triggerRef}
          panel={panelRef}
          id={panelId}
          aria-label={`${uiText("settings.providers")} / ${uiText("ui.ChatInput.thinkingLevel")}`}
          className="model-thinking-popover"
          onDismiss={(reason) => {
            setExpanded(false);
            if (reason === "escape") triggerRef.current?.focus();
          }}
        >
          {/* 模型列表区 */}
          <div className="model-thinking-section">
            <div className="model-thinking-section-head">
              <ModelGlyph size={12} className="shrink-0 opacity-75" />
              <span>{uiText("settings.providers")}</span>
            </div>
            <div className="model-thinking-list" role="listbox" aria-label={uiText("settings.providers")}>
              {modelOptions.length > 0 ? modelOptions.map((opt) => {
                const selected = opt.value === chatModel;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    title={opt.label}
                    className={`composer-option model-thinking-option ${selected ? "is-selected" : ""}`}
                    onClick={() => {
                      if (selected) {
                        setExpanded(false);
                        triggerRef.current?.focus();
                      } else {
                        onModelChange(opt.value);
                      }
                    }}
                  >
                    <span className="truncate">{opt.label}</span>
                    {selected && (
                      <svg
                        className="shrink-0 text-accent"
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-label={uiText("ui.ChatInput.selected")}
                      >
                        <path d="m5 12 4 4L19 6" />
                      </svg>
                    )}
                  </button>
                );
              }) : (
                <div className="model-thinking-empty">{uiText("ui.ChatInput.noModelsAvailable")}</div>
              )}
            </div>
          </div>
          {/* 思考强度分段选择区 */}
          <div className="model-thinking-section model-thinking-section--thinking">
            <div className="model-thinking-section-head">
              <ThinkingIcon className="w-3 h-3 shrink-0 opacity-75" />
              <span>{uiText("ui.ChatInput.thinkingLevel")}</span>
              {thinkingCapped && thinkingCapped !== thinkingLevel && (
                <span className="model-thinking-capped">{thinkingLevelLabel(thinkingCapped)}</span>
              )}
            </div>
            <div className="model-thinking-levels" role="group" aria-label={uiText("ui.ChatInput.thinkingLevel")}>
              {thinkingOptions.map((opt) => {
                const selected = opt.value === thinkingLevel;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={selected}
                    className={`composer-option model-thinking-chip ${selected ? "is-selected" : ""}`}
                    onClick={() => onThinkingLevelChange(opt.value)}
                  >
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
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
  projectPath, draftKey, newConversationDraftKey, active = true, busy, attaches, setAttaches, onSend, onQueue, queueItems, onQueueAction, onStop, onPaste,
  imgInputRef, docInputRef, onImgChange, onDocChange, onPreviewImage,
  permissionMode, onPermissionModeChange, chatModel, onModelChange,
  thinkingLevel, thinkingCapped, thinkingLevels, onThinkingLevelChange,
  sessionId, onStatsClick,
}: ChatInputProps & { sessionId: string; onStatsClick: () => void }): JSX.Element {
  useUiLocale();
  const [input, setInput, captureForSend] = useComposerDraft(draftKey, newConversationDraftKey);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const uiFontScale = useSettingsStore((s) => s.uiFontScale);

  // 输入框自适应行高（默认 1 行紧凑起步，随内容/折行/缩放平滑增高至上限后再内部滚动）
  const syncTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const maxHeight = 220;
    el.style.height = "auto";
    const nextHeight = Math.min(el.scrollHeight, maxHeight);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
  }, []);

  useIsomorphicLayoutEffect(() => {
    syncTextareaHeight();
  }, [input, uiFontScale, syncTextareaHeight]);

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
    window.electronAPI?.agent?.getModelInfo?.(chatModel)
      .then((info) => {
        if (alive && info?.contextWindow) {
          useStatusStore.getState().setCtxPct(sessionId, undefined, info.contextWindow);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [chatModel, sessionId]);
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
  const availableModels = useSettingsStore((s) => s.availableModels);
  // 自添加模型用名称展示(值 = 请求标识),官方模型显示目录 name
  const modelLabels = useSettingsStore((s) => s.modelLabels);
  const indicatorOrder = useDelegationStore((s) => s.order);
  const ctxPct = useStatusStore((s) => s.bySession[sessionId]?.ctxPct ?? null);
  const ctxWindow = useStatusStore((s) => s.bySession[sessionId]?.ctxWindow ?? null);
  const compacting = useStatusStore((s) => s.bySession[sessionId]?.compacting ?? false);
  const inputDisabled = compacting;
  const instructionPlaceholder = uiText("ui.ChatInput.instructionPlaceholder");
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
  const glowActive = busy || agentActive || shellActive;
  // 按主题取亮/暗配置;单色模式用单色填满,多色模式用启用组的色彩组合
  const isDark = useThemeStore((s) => s.effective) === "dark";
  const glowColors = useMemo(() => {
    if (glowColorMode === "solid") {
      const single = isDark ? glowColorDark : glowColorLight;
      return [single || "#16a34a"];
    }
    const groups = isDark ? glowGroupsDark : glowGroupsLight;
    const activeId = isDark ? activeGlowGroupDark : activeGlowGroupLight;
    const active = groups.find((g) => g.id === activeId);
    const colors = active?.colors && active.colors.length > 0 ? active.colors : ["#16a34a"];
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
  const queueModifier = window.electronAPI?.platform === "darwin" ? "⌘" : "Ctrl";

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
      const modifier = queueModifier === "⌘" ? e.metaKey : e.ctrlKey;
      submit(true, busy && modifier && !e.altKey);
    }
  }, [input, setInput, submit, busy, queueModifier]);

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
        {!busy && attaches.length > 0 && <AttachPreview attaches={attaches} setAttaches={setAttaches} onPreview={onPreviewImage} />}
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
            <div className="chat-input-placeholder" aria-hidden="true">
              {instructionPlaceholder.split(/(☰)/u).map((part, index) =>
                part === "☰" ? <span key={index} className="sb-menu-btn chat-input-menu-symbol"><ProjectMenuIcon /></span> : part
              )}
            </div>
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
            className="inp-icon-btn"
            disabled={!active}
            aria-label={uiText("ui.ChatInput.attachments")}
            aria-haspopup="dialog"
            aria-expanded={attachMenuOpen}
            aria-controls={attachMenuOpen ? attachMenuId : undefined}
            onClick={() => setAttachMenuOpen((v) => !v)}
          >
            {/* 回形针 */}
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/></svg>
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
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                event.preventDefault();
                const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
                buttons.find(button => button !== document.activeElement)?.focus();
              }}>
              <button
                type="button"
                className="composer-option flex w-full items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 py-2 text-xs whitespace-nowrap text-text-primary hover:bg-surface-hover transition-colors"
                onClick={() => { setAttachMenuOpen(false); attachTrigger.current?.focus(); imgInputRef.current?.click(); }}
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><circle cx="5" cy="6" r="1.2"/><path d="M1.5 11l3.5-3.5 2.5 2.5 3-4 4 5"/></svg>
                <span>{uiText("ui.ChatInput.image")}</span>
              </button>
              <button
                type="button"
                className="composer-option flex w-full items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 py-2 text-xs whitespace-nowrap text-text-primary hover:bg-surface-hover transition-colors"
                onClick={() => { setAttachMenuOpen(false); attachTrigger.current?.focus(); docInputRef.current?.click(); }}
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M3 2h7l4 4v9a1 1 0 01-1 1H3a1 1 0 01-1-1V3a1 1 0 011-1z"/><path d="M10 2v4h4M6 9h4M6 12h4"/></svg>
                <span>{uiText("ui.ChatInput.document")}</span>
              </button>
            </ComposerPopover>
          )}
        </div>
        {/* 用户待办：想法与计划清单（.momentum/todos.json）——与 Mint 执行追踪(session-todos)是两套 */}
        <TodoButton projectPath={projectPath} active={active} />
        {/* 后台指示器胶囊:agent/shell 按出现顺序排列,谁先出现谁靠左;按会话过滤(委派是主会话发起的) */}
        {/* ml-[7px]:补偿左侧 TodoButton 角标 badge 的向右溢出(5px+ring 2px)——胶囊与角标视觉间距对齐其他按钮的 8px */}
        {/* gap-3:胶囊之间(agent/shell 并排)间距 12px,对称生效与排列顺序无关 */}
        <div className="flex items-center gap-3 shrink-0 ml-[7px]">
          {indicatorOrder.map((k) => (k === "agent" ? <AgentBar key="agent" sessionId={sessionId} /> : <ShellBar key="shell" sessionId={sessionId} />))}
        </div>
        <span className="inp-gap" />
        <PlanUsageButton />
        <PermissionModePicker value={permissionMode} onChange={onPermissionModeChange} />
        {/* 模型与思考强度整合选择器：收束为一个紧凑胶囊按钮与单弹层 */}
        <ModelThinkingPicker
          active={active}
          chatModel={chatModel}
          availableModels={availableModels}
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
        {busy && !inputDisabled && onQueue && (input.trim() || attaches.length > 0) && (
          <button type="button" className="chat-queued-action chat-queue-submit"
            title={uiText("ui.ChatInput.queueShortcut", { v0: queueModifier })}
            onClick={() => submit(true, true)}>{uiText("ui.ChatInput.queueSubmit")}</button>
        )}
        {!inputDisabled && busy && !input.trim() && attaches.length === 0 ? (
          // 忙碌且无输入 → 打断按钮；有输入 → 发送按钮（插话打断）
          <button type="button" onClick={onStop} className="stop-btn" aria-label={uiText("ui.AgentBar.stop")} title={uiText("ui.AgentBar.stop")}><svg aria-hidden="true" className="w-4 h-4" viewBox="0 0 16 16" fill="currentColor"><rect x="3" y="3" width="10" height="10" rx="1"/></svg></button>
        ) : (
          <button
            type="button"
            className="send-btn"
            aria-label={uiText("ui.AskUserCard.send")}
            title={uiText("ui.AskUserCard.send")}
            disabled={inputDisabled || (!input.trim() && attaches.length === 0)}
            onClick={() => submit(false)}
          ><svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M1 1l14 7-14 7 4-7-4-7z"/></svg></button>
        )}
      </div>
    </div>
  );
});
