/** 共享开关控件：遵循 Material Design 3 弹簧动效（轨道色无过冲 + 滑块快速空间弹簧与按压微延展）。 */
export function Toggle({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`m3-switch relative w-8 h-4 rounded-full overflow-hidden shrink-0 ml-2 disabled:opacity-50 ${
        checked ? "bg-accent" : "bg-surface-hover"
      }`}
    >
      <span className="m3-switch-thumb" />
    </button>
  );
}
