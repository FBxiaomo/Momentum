import { useId } from "react";
import { uiText } from "../../lib/i18n";

interface ProviderNumberFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  min?: number;
  max?: number;
  placeholder?: string;
}

/** Keep native numeric entry and arrow keys, with full-height pointer targets outside the field. */
export function ProviderNumberField({
  label, value, onChange, min = 1, max = Number.MAX_SAFE_INTEGER, placeholder,
}: ProviderNumberFieldProps) {
  const id = useId();
  const current = Number(value);
  const adjust = (step: number) => onChange(String(Math.min(max, Math.max(min, Math.trunc(current) + step))));
  return <div className="provider-number">
    <label htmlFor={id}>{label}</label>
    <div className="provider-number-controls">
      <input id={id} type="number" className="em-input" min={min} max={max} step={1}
        placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} />
      <button type="button" className="settings-action" aria-controls={id}
        aria-label={uiText("ui.number.increase", { v0: label })} disabled={current >= max} onClick={() => adjust(1)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg>
      </button>
      <button type="button" className="settings-action" aria-controls={id}
        aria-label={uiText("ui.number.decrease", { v0: label })} disabled={current <= min} onClick={() => adjust(-1)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
    </div>
  </div>;
}
