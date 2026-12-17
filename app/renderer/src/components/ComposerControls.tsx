import { useCallback, useLayoutEffect, type RefObject, useEffect, useId, useRef, useState } from "react";
import { uiText, useUiLocale } from "../lib/i18n";
import { ComposerPopover } from "./ui/ComposerPopover";
import { navigateMenu } from "./ui/menu";
import { useSettingsStore } from "../stores/settings-store";
import "./composer-send.css";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function useComposerHeight(textareaRef: RefObject<HTMLTextAreaElement | null>, input: string, hasInlineAttaches = false) {
  const uiFontScale = useSettingsStore((s) => s.uiFontScale);

  // 输入框自适应行高（默认 1 行紧凑起步，随内容/折行/缩放平滑增高至上限后再内部滚动）
  const syncTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const maxHeight = 240;
    el.style.height = "auto";
    const measured = el.scrollHeight;
    const nextHeight = Math.min(measured, maxHeight);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = measured > maxHeight ? "auto" : "hidden";
  }, [textareaRef]);

  useIsomorphicLayoutEffect(() => {
    syncTextareaHeight();
  }, [input, uiFontScale, hasInlineAttaches, syncTextareaHeight]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastWidth = el.clientWidth;
    let resizeFrame = 0;
    const ro = new ResizeObserver(() => {
      // 仅在宽度变化（窗口缩放、侧栏折叠导致折行重排）时重算高度，避免高度变化自我触发
      if (el.clientWidth !== lastWidth) {
        lastWidth = el.clientWidth;
        // 分栏拖拽时，下一帧统一写入高度，避免同轮观察又改变消息视口。
        cancelAnimationFrame(resizeFrame);
        resizeFrame = requestAnimationFrame(syncTextareaHeight);
      }
    });
    ro.observe(el);
    return () => { ro.disconnect(); cancelAnimationFrame(resizeFrame); };
  }, [syncTextareaHeight, textareaRef]);
}

/** Keep the element mounted between turns so the light can fade out. */
export function ComposerGlow({ active }: { active: boolean }) {
  const enabled = useSettingsStore(s => s.glowEffect !== "off");
  return enabled ? <span aria-hidden="true" className="composer-glow" data-active={active} /> : null;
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
export function PermissionModePicker({ value, onChange, disabled }: { value: PermissionMode; disabled?: boolean; onChange: (mode: PermissionMode) => void }): JSX.Element {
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
        disabled={disabled}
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
      {open && !disabled && (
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

export function ComposerSendButton({ stop, resume, waiting = false, disabled, label, onClick }: {
  stop: boolean; resume?: boolean; waiting?: boolean; disabled: boolean; label: string; onClick: () => void;
}) {
  const sendArrowGradientId = useId();
  // 发送后指针可能仍停在按钮上。只有重新移入停止键时才强调中止操作。
  const [stopHovered, setStopHovered] = useState(false);
  useEffect(() => { if (!stop) setStopHovered(false); }, [stop]);
  return (
    <button
      type="button"
      className={`send-btn${stop ? " is-stop" : resume ? " is-continue" : ""}`}
      data-running={stop && !waiting}
      data-stop-hover={stop && stopHovered}
      onPointerEnter={event => { if (stop && event.pointerType !== "touch") setStopHovered(true); }}
      onPointerLeave={() => setStopHovered(false)}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={event => {
        // The same DOM button can change from Continue to Stop between mouse clicks.
        if (event.detail > 1 && (stop || resume)) return;
        onClick();
      }}
    >
      <svg className="send-btn-icon" width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={sendArrowGradientId} x1="8" y1="24" x2="24" y2="8" gradientUnits="userSpaceOnUse">
            <stop offset="0%" />
            <stop offset="100%" />
          </linearGradient>
        </defs>
        <circle className="send-activity" cx="16" cy="16" r="14" strokeWidth="1.5"
          strokeLinecap="round" strokeDasharray="25 63" />
        <path className={resume ? "send-morph send-continue-icon" : "send-morph"} fill={`url(#${sendArrowGradientId})`} />
      </svg>
    </button>
  );
}
