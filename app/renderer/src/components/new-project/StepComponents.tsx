import { lazy, Suspense, useId, useRef, useState } from "react";
import { isMobileTarget } from "@shared/project-targets";
import { motionAllowed } from "../../lib/material-motion";
import { uiText, useUiLocale } from "../../lib/i18n";
import { Select } from "../Select";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { Modal } from "../ui/Modal";
import { RoundedIcon } from "../ui/RoundedIcon";
import {
  TARGET_OPTIONS, SCENE_OPTIONS, COMPLETENESS_OPTIONS, BUDGET_OPTIONS,
  type ProjectFormData, type SceneChoice,
} from "./ProjectFormTypes";
import { deploymentChoices } from "./creation-rules";
import { STYLE_PRESETS } from "./style-presets";

export type { ProjectFormData };
type Fields = { data: ProjectFormData; onChange: (patch: Partial<ProjectFormData>) => void };
const StylePicker = lazy(() => import("./StylePicker").then(module => ({ default: module.StylePicker })));

function Chevron({ open }: { open: boolean }) {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    className={open ? "motion-spatial-fast rotate-180" : "motion-spatial-fast"}>
    <path d="m4 6 4 4 4-4" />
  </svg>;
}

export function platformLabels(targets: string[]) {
  return targets.map(value => TARGET_OPTIONS.find(option => option.value === value)?.label ?? value);
}

/** Reveal optional controls without moving focus or scrolling the chat behind the dialog. */
function revealSection(button: HTMLButtonElement, selector: string) {
  const section = button.closest<HTMLElement>(selector);
  requestAnimationFrame(() => {
    if (!section?.isConnected || section.closest("[inert],[hidden]")) return;
    section.scrollIntoView?.({ block: "nearest", behavior: motionAllowed(section) ? "smooth" : "instant" });
  });
}

function Platforms({ data, onChange }: Fields) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const selected = platformLabels(data.targets);
  const groups = [
    { label: uiText("creation.platform.webTools"), values: ["web", "wechat-miniprogram", "cli"] },
    { label: uiText("creation.platform.desktop"), values: ["windows-desktop", "macos-desktop", "linux-desktop"] },
    { label: uiText("creation.platform.mobile"), values: ["ios-mobile", "android-mobile", "harmony-mobile"] },
  ];

  return <>
    <div className="creation-choice-field">
      <label htmlFor={id}>{uiText("creation.wizard.platforms")}</label>
      <button type="button" id={id} aria-expanded={open} aria-controls={id + "-options"}
        className="creation-platform-trigger" title={selected.join(" · ")} onClick={event => {
          if (!open) revealSection(event.currentTarget, ".creation-choices");
          setOpen(!open);
        }}>
        <span className="truncate">{selected[0]}</span>
        {selected.length > 1 && <span className="creation-count">+{selected.length - 1}</span>}
        <Chevron open={open} />
      </button>
    </div>
    <div className="creation-choice-field">
      <label htmlFor={id + "-purpose"}>{uiText("ui.StepComponents.howWillYouUseThisProject")}</label>
      <Select id={id + "-purpose"} value={data.scene} block options={SCENE_OPTIONS}
        onChange={value => onChange({ scene: value as SceneChoice })} />
    </div>
    <div id={id + "-options"} className="creation-target-field creation-optional-section" hidden={!open}>
      <div>
        <div className="creation-target-body">
          <p>{uiText("creation.wizard.multiHint")}</p>
          {groups.map(group => <div key={group.label} className="creation-target-group" role="group" aria-label={group.label}>
            <span className="creation-target-group-label">{group.label}</span>
            <div className="creation-target-options">{group.values.map(value => {
              const option = TARGET_OPTIONS.find(item => item.value === value)!;
              const checked = data.targets.includes(value);
              const last = checked && data.targets.length === 1;
              return <button key={value} type="button" aria-pressed={checked} aria-disabled={last} title={option.desc}
                onClick={() => {
                  if (!last) onChange({ targets: checked ? data.targets.filter(item => item !== value) : [...data.targets, value] });
                }}>
                {checked && <RoundedIcon name="check" size={14} />}{option.label}
              </button>;
            })}</div>
          </div>)}
        </div>
      </div>
    </div>
  </>;
}

export function ProjectBasics({ data, onChange, previewDirName, dirConflict }: Fields & {
  previewDirName?: string; dirConflict?: boolean;
}) {
  useUiLocale();
  const id = useId();
  const directoryPath = previewDirName
    ? data.dir.replace(/[\\/]+$/, "") + (data.dir.includes("\\") ? "\\" : "/") + previewDirName
    : data.dir;
  return <div className="creation-basics">
    <div className="creation-name">
      <label htmlFor={id + "-name"}>{uiText("ui.StepComponents.projectName")}</label>
      <input autoFocus required id={id + "-name"} className="em-input"
        value={data.name} onChange={event => onChange({ name: event.target.value })}
        aria-invalid={dirConflict || undefined} aria-describedby={dirConflict ? id + "-error" : undefined}
        placeholder={uiText("creation.namePlaceholder")} />
      <button type="button" className="creation-location" aria-label={uiText("ui.StepComponents.projectDirectory")}
        aria-describedby={id + "-location"} title={directoryPath}
        onClick={async () => { const dir = await window.electronAPI.dialog.openDirectory(); if (dir) onChange({ dir }); }}>
        <RoundedIcon name="folder" size={15} />
        <span id={id + "-location"}>{directoryPath || uiText("ui.StepComponents.chooseADirectory")}</span>
        <strong>{uiText("creation.wizard.change")}</strong>
      </button>
      {dirConflict && <p id={id + "-error"} role="alert" className="text-xs text-danger">
        {uiText("ui.StepComponents.thisDirectoryExistsAndIsNonemptyOr")}
      </p>}
    </div>
    <div>
      <label htmlFor={id + "-idea"}>{uiText("ui.StepComponents.projectDescription")}
        <span className="creation-optional">{uiText("creation.wizard.optional")}</span>
      </label>
      <textarea id={id + "-idea"} rows={3} className="em-input" value={data.description}
        onChange={event => onChange({ description: event.target.value })}
        placeholder={uiText("ui.StepComponents.eGAPersonalAppForTracking")} />
    </div>
    <div className="creation-choices"><Platforms data={data} onChange={onChange} /></div>
  </div>;
}

export function FeatureList({ data, onChange, open, onOpenChange, onRecommendFeatures, loading, failed }: Fields & {
  open: boolean; onOpenChange: (open: boolean) => void; onRecommendFeatures: () => void;
  loading: boolean; failed: boolean;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const count = data.features.filter(feature => feature.name.trim()).length;
  const focusItem = (index: number) => {
    requestAnimationFrame(() => {
      const root = list.current;
      if (!root || root.closest("[inert],[hidden]")) return;
      (root.querySelectorAll("input")[index] ?? root.querySelector<HTMLButtonElement>(".settings-action"))?.focus();
    });
  };
  const add = () => {
    onChange({ features: [...data.features, { name: "" }] });
    focusItem(data.features.length);
  };
  return <div className="creation-features">
    <div className="creation-feature-actions">
      <button type="button" className="creation-features-toggle" aria-expanded={open} aria-controls={id}
        onClick={event => {
          if (!open) revealSection(event.currentTarget, ".creation-features");
          onOpenChange(!open);
        }}>
        {uiText("ui.ProjectFormTypes.features")}
        {count ? <span className="creation-count">{count}</span>
          : <span className="creation-optional">{uiText("creation.wizard.optional")}</span>}
        <Chevron open={open} />
      </button>
      <button type="button" className="settings-action settings-action--compact" disabled={loading || !data.name.trim()}
        onClick={event => {
          if (!open) revealSection(event.currentTarget, ".creation-features");
          onOpenChange(true);
          onRecommendFeatures();
        }}>
        <RoundedIcon name="wand" size={14} />
        {uiText(loading ? "ui.StepComponents.mintIsThinking" : "ui.StepComponents.mintSuggests")}
      </button>
    </div>
    <div className="creation-optional-section" id={id} hidden={!open}>
      <div>
        <div className="creation-feature-rows" ref={list}>
          {failed && <p role="alert" className="text-xs text-danger">{uiText("creation.featuresRetry")}</p>}
          {data.features.map((feature, index) => {
            const label = uiText("ui.StepComponents.feature", { v0: index + 1 });
            return <div key={index} className="creation-feature-row">
              <input className="em-input" aria-label={label} value={feature.name} placeholder={label}
                onKeyDown={event => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  if (index + 1 < data.features.length) focusItem(index + 1);
                  else if (feature.name.trim()) add();
                }}
                onChange={event => onChange({ features: data.features.map((row, i) =>
                  i === index ? { name: event.target.value } : row) })} />
              <button type="button" className="dialog-close-button" aria-label={uiText("common.remove") + " " + label}
                onClick={() => {
                  onChange({ features: data.features.filter((_, i) => index !== i) });
                  focusItem(Math.min(index, data.features.length - 2));
                }}>×</button>
            </div>;
          })}
          <button type="button" className="settings-action" onClick={add}>{uiText("ui.StepComponents.addFeature")}</button>
        </div>
      </div>
    </div>
  </div>;
}

function StyleDialog({ data, onChange, onClose }: Fields & { onClose: () => void }) {
  const id = useId();
  const [style, setStyle] = useState(data.uiStyle);
  const [effect, setEffect] = useState(data.uiEffect);
  const mobile = !data.targets.includes("web") && data.targets.some(target =>
    isMobileTarget(target) || target === "wechat-miniprogram");
  return <Modal onClose={onClose} overlayClassName="creation-preview-overlay" overlayClose={false}>
    <section className="creation-style-dialog modal-card" role="dialog" aria-modal="true" aria-labelledby={id}>
      <header className="creation-wizard-header">
        <h2 id={id}>{uiText("ui.ProjectFormTypes.uiStyle")}</h2>
        <DialogCloseButton onClick={onClose} />
      </header>
      <div className="creation-style-content">
        <Suspense fallback={<p role="status">{uiText("ui.EditorPanel.loading")}</p>}>
          <StylePicker layout={data.uiLayout} targets={data.targets} projectName={data.name}
            projectDescription={data.description} defaultDevice={mobile ? "mobile" : "web"}
            appearance={{ palette: "default", effect }} onAppearanceChange={next => setEffect(next.effect)}
            value={style} onChange={next => {
              if (next === "liquid-glass" && style !== next) setEffect("subtle");
              setStyle(next);
            }} />
        </Suspense>
      </div>
      <footer className="creation-wizard-footer">
        <button type="button" className="settings-action" onClick={onClose}>{uiText("common.cancel")}</button>
        <button type="button" className="btn-accent" onClick={() => {
          onChange({ uiStyle: style, uiEffect: effect, uiPalette: "default", uiBrand: "" });
          onClose();
        }}>{uiText("creation.style.use")}</button>
      </footer>
    </section>
  </Modal>;
}

function StyleChoice({ data, onChange }: Fields) {
  const [open, setOpen] = useState(false);
  const preset = STYLE_PRESETS.find(item => item.id === data.uiStyle);
  return <div className="creation-review-row creation-style-choice">
    <div>
      <strong>{uiText("ui.ProjectFormTypes.uiStyle")}</strong>
      <p>{preset?.label ?? (data.uiStyle === "custom" ? uiText("ui.ProjectFormTypes.custom") : data.uiStyle)}</p>
    </div>
    <button type="button" className="settings-action" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <RoundedIcon name="palette" size={16} />{uiText("creation.wizard.browseStyle")}
    </button>
    {open && <StyleDialog data={data} onChange={onChange} onClose={() => setOpen(false)} />}
  </div>;
}

interface Choice<T extends string> { value: T; label: string; desc: string }
function DeliveryChoice<T extends string>({ title, options, value, onChange }: {
  title: string; options: readonly Choice<T>[]; value: T; onChange: (choice: T) => void;
}) {
  const id = useId();
  const selected = options.find(item => item.value === value);
  return <div className="creation-review-row">
    <div>
      <label htmlFor={id}>{title}</label>
      <p id={id + "-hint"}>{selected?.desc}</p>
    </div>
    <select id={id} className="em-input" value={value} aria-describedby={id + "-hint"}
      onChange={event => onChange(event.target.value as T)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </div>;
}

export function DeliveryForm({ data, onChange }: Fields) {
  useUiLocale();
  const mini = data.targets.includes("wechat-miniprogram");
  const deployments = deploymentChoices(data.targets).map(value => {
    const keys = { auto: "auto", "client-only": "clientOnly", "cloud-dev": "cloudDev", 本地: "local", 云端: "cloud", 混合: "hybrid" };
    const key = keys[value];
    const hint = mini && key === "clientOnly" ? "creation.deploy.clientOnlyMiniHint"
      : mini && key === "cloud" ? "creation.deploy.customBackendHint" : "creation.deploy." + key + "Hint";
    return { value, label: uiText("creation.deploy." + key), desc: uiText(hint) };
  });
  const ai: Choice<ProjectFormData["aiIntegration"]>[] = [
    { value: "none", label: uiText("ui.StepComponents.notNeeded"), desc: uiText("creation.wizard.noAiHint") },
    { value: "assistant", label: uiText("ui.NewProjectDialog.aiAssistance"), desc: uiText("ui.StepComponents.enhanceFeaturesWithAnLlmApi") },
    { value: "agent", label: "Agent", desc: uiText("ui.StepComponents.autonomousDecisionsAndToolUse") },
  ];
  if (data.aiIntegration === "multi-agent") {
    ai.push({ value: "multi-agent", label: uiText("ui.NewProjectDialog.multiAgentCollaboration"), desc: uiText("ui.StepComponents.aiAssistanceAndAgentsRequireAnLlm") });
  }

  return <div className="creation-review">
    {data.targets.some(target => target !== "cli") && <StyleChoice data={data} onChange={onChange} />}
    <DeliveryChoice title={uiText("ui.StepComponents.whatShouldTheFirstVersionInclude")} options={COMPLETENESS_OPTIONS}
      value={data.completeness} onChange={completeness => onChange({ completeness })} />
    <DeliveryChoice title={uiText("ui.StepComponents.aiIntegration")} options={ai}
      value={data.aiIntegration} onChange={aiIntegration => onChange({ aiIntegration })} />
    {data.aiIntegration !== "none" && <p className="creation-review-note">{uiText("ui.StepComponents.aiAssistanceAndAgentsRequireAnLlm")}</p>}
    <DeliveryChoice title={uiText("ui.StepComponents.deployment")} options={deployments}
      value={data.deployPlatform} onChange={deployPlatform => onChange({ deployPlatform })} />
    {data.deployPlatform === "client-only" && data.aiIntegration !== "none" &&
      <p role="status" className="creation-review-note">{uiText("creation.aiWithoutBackendHint")}</p>}
    <DeliveryChoice title={uiText("ui.StepComponents.developmentAndOperationsBudget")} options={BUDGET_OPTIONS}
      value={data.techBudget} onChange={techBudget => onChange({ techBudget })} />
  </div>;
}
