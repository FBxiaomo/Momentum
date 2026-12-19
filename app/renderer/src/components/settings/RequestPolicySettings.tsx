import { useRef, useState } from "react";
import { requestPolicy, DEFAULT_REQUEST_POLICY, type RequestPolicy } from "@shared/request-policy";
import { uiText } from "../../lib/i18n";
import { ProviderNumberField } from "./ProviderNumberField";
import { Toggle } from "../ui/Toggle";
import { DiscreteSlider } from "../ui/ThinkingEffortSlider";

const slots = Array.from({ length: 12 }, (_, i) => i + 1);
const attempts = slots.slice(0, 8);
const budgets = [10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300];

export function RequestPolicySettings({ value, onChange }: {
  value: RequestPolicy;
  onChange: (policy: RequestPolicy) => void;
}) {
  const [open, setOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const previous = useRef(value.retries || DEFAULT_REQUEST_POLICY.retries);
  const patch = (change: Partial<RequestPolicy>) => onChange({ ...value, ...change });
  const slider = (key: "concurrency" | "retries" | "recoverySeconds", label: string, steps: number[]) => {
    const format = (n: number) => key === "recoverySeconds" ? uiText("ui.policy.seconds", { v0: n }) : String(n);
    const stops = steps.includes(value[key]) ? steps : [...steps, value[key]].sort((a, b) => a - b);
    return <div className="policy-slider">
      <div className="policy-row">{label}<strong>{format(value[key])}</strong></div>
      <DiscreteSlider numericValues compact ariaLabel={label} value={String(value[key])}
        options={stops.map(n => ({ value: String(n), label: format(n) }))}
        onChange={v => patch({ [key]: Number(v) })} />
    </div>;
  };
  return <section className="provider-policy">
    <button type="button" className="policy-row policy-heading" aria-expanded={open}
      onClick={e => {
        const section = e.currentTarget.parentElement;
        setOpen(!open);
        if (!open) requestAnimationFrame(() => section?.scrollIntoView?.({ block: "nearest" }));
      }}>
      <strong>{uiText("ui.policy.title")}</strong>
      <small>{uiText(value.smart ? "ui.policy.summaryAuto" : "ui.policy.summary", {
        v0: value.rpm ? value.rpm + " RPM" : uiText(value.smart ? "ui.policy.auto" : "ui.policy.unlimited"),
        v1: value.concurrency,
      })}</small>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </button>
    {open && <div className="policy-body">
      <div className="policy-row policy-mode-row">
        <span>{uiText("ui.policy.mode")}</span>
        <span className="policy-mode-value">
          <strong>{uiText(value.smart ? "ui.policy.modeAuto" : "ui.policy.modeManual")}</strong>
          <Toggle ariaLabel={uiText("ui.policy.mode")} checked={value.smart} onChange={smart => patch({ smart })} />
        </span>
      </div>
      <p className="catalog-note">{uiText("ui.policy.shared")}</p>
      <p className="catalog-note policy-auto-note">{uiText(value.smart ? "ui.policy.autoHelp" : "ui.policy.manualHelp")}</p>
      <button type="button" className="policy-advanced-toggle" aria-expanded={advancedOpen}
        onClick={() => setAdvancedOpen(previous => !previous)}>
        {uiText(advancedOpen ? "ui.policy.hideAdvanced" : "ui.policy.showAdvanced")}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {advancedOpen && <div className="policy-advanced">
        <ProviderNumberField label={uiText("ui.policy.rpm")} min={0} max={100000}
          placeholder={uiText(value.smart ? "ui.policy.auto" : "ui.policy.unlimited")} value={value.rpm ? String(value.rpm) : ""}
          onChange={raw => patch({ rpm: Math.min(100000, Math.max(0, Math.floor(Number(raw) || 0))) })} />
        {!value.smart && slider("concurrency", uiText("ui.policy.concurrency"), slots)}
        <div className="policy-row">{uiText("ui.policy.retry")}
          <Toggle ariaLabel={uiText("ui.policy.retry")} checked={value.retries > 0} onChange={enabled => {
            if (!enabled) previous.current = value.retries;
            patch({ retries: enabled ? previous.current : 0 });
          }} />
        </div>
        {value.retries > 0 && <>
          {slider("retries", uiText("ui.policy.retries"), attempts)}
          {slider("recoverySeconds", uiText("ui.policy.budget"), budgets)}
          <p className="catalog-note">{uiText("ui.policy.help")}</p>
        </>}
      </div>}
      <button type="button" className="settings-action settings-action--compact" data-tone="quiet"
        onClick={() => { previous.current = DEFAULT_REQUEST_POLICY.retries; onChange(requestPolicy()); }}>
        {uiText("ui.policy.reset")}
      </button>
    </div>}
  </section>;
}
