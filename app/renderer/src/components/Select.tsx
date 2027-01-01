import { useState, useLayoutEffect, useRef, useId } from "react";
import { createPortal } from "react-dom";
import { isCompositionKey, navigateMenu, useAnchoredPanel } from "./ui/menu";
import { ProviderLogo } from "./ui/ProviderLogo";
import { useLayerPresence } from "./ui/use-layer-presence";

export interface SelectOption {
  value: string;
  label: string;
  /** 选项图标(品牌 logo 等) */
  icon?: string;
}

interface SelectProps {
  id?: string;
  "aria-describedby"?: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  className?: string;
  /** block 模式:触发器撑满 + input 样式(表单字段用),否则紧凑 inp-sel */
  block?: boolean;
  placeholder?: string;
  /** 禁用(只读浏览用) */
  disabled?: boolean;
  /** 菜单与触发器左缘或中心对齐（输入栏的紧凑选择器使用中心对齐） */
  align?: "left" | "center";
  /** 用于输入栏浮层：保留阴影层级，去掉边框 */
  borderless?: boolean;
}

/** 自绘下拉选择：触发器 + fixed 面板（与 ContextMenu 同风格），点击外部/Escape/失焦关闭 */
export function Select({ id, "aria-describedby": describedBy, value, onChange, options, className, block, placeholder, disabled, align = "left", borderless = false }: SelectProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  const panelId = useId();
  const close = () => setOpen(false);
  const focusTrigger = () => ref.current?.focus({ preventScroll: true });
  const toggle = () => { if (options.length) setOpen(current => !current); };

  const presence = useLayerPresence(open ? true : null, panelRef);
  useAnchoredPanel(open, ref, panelRef, align === "center" ? "center" : "start");
  useLayoutEffect(() => {
    if (!open) return;
    if (disabled || !options.length) { close(); return; }
    const selected = panelRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    (selected ?? panelRef.current?.querySelector("button"))?.focus();
  }, [open, disabled, options.length]);

  // 点击外部 / Escape / 失焦关闭
  // 注意:面板 Portal 到 body,须把 panelRef 也视为内部——否则点击面板 option 会先触发
  // mousedown 的 close(option 不在触发器 ref 内)卸载面板,导致后续 click 的 onChange 丢失
  useLayoutEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const inTrigger = ref.current?.contains(e.target as Node);
      const inPanel = panelRef.current?.contains(e.target as Node);
      if (!inTrigger && !inPanel) close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !isCompositionKey(e)) { close(); focusTrigger(); } };
    const onBlur = () => close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [open]);

  const current = options.find((o) => o.value === value);

  return (
    <div className={`relative ${block ? "w-full" : "inline-block"} ${className ?? ""}`}>
      <button
        ref={ref}
        id={triggerId}
        aria-controls={open ? panelId : undefined}
        type="button"
        aria-describedby={describedBy}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-overlay-escape={open || undefined}
        disabled={disabled}
        className={block
          ? `em-select-trigger w-full flex items-center justify-between px-3 py-2 rounded-[var(--radius-lg)] bg-surface border border-border text-text-primary text-sm outline-none ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`
          : `inp-sel flex items-center gap-1 ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
        onClick={toggle}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            toggle();
          }
        }}
      >
        <span className={`flex items-center gap-1.5 ${block ? "min-w-0" : ""}`}>
          {current?.icon && <ProviderLogo icon={current.icon} className="w-4 h-4 shrink-0 object-contain" />}
          <span className={block ? "truncate" : "truncate max-w-[160px]"}>{current?.label ?? placeholder ?? value}</span>
        </span>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="md-select-arrow shrink-0" aria-hidden="true"><path d="M2 3.5l3 3 3-3" /></svg>
      </button>
      {presence.value && createPortal(
        <div
          ref={panelRef}
          {...presence.layerProps}
          role="listbox"
          id={panelId}
          aria-labelledby={triggerId}
          onKeyDown={event => {
            if (event.key === "Tab") { close(); focusTrigger(); return; }
            navigateMenu(event);
          }}
          className={`md-menu md-select-options fixed z-dropdown no-drag ${borderless ? "is-borderless" : ""}`}
        >
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              tabIndex={-1}
              className="md-menu-item"
              onClick={() => { onChange(o.value); close(); focusTrigger(); }}
            >
              {o.icon && <ProviderLogo icon={o.icon} className="w-4 h-4 shrink-0 object-contain" />}
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              <span className="md-option-check" aria-hidden="true" />
            </button>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}
