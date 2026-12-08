import { AgentTemplateSettings } from "../AgentTemplateSettings";
import { useState } from "react";
import { CollaborationSettings } from "./ConversationSettings";
import { SelectionIndicator } from "../ui/SelectionIndicator";
import { uiText, useUiLocale } from "../../lib/i18n";

/** Agent 设置:Agent 模板 */
export function AgentTab({ onSavingChange, onDirtyChange, roleFooter, confirmDiscard }: {
  onSavingChange?: (saving: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  roleFooter?: HTMLElement | null;
  confirmDiscard?: () => Promise<boolean>;
} = {}): JSX.Element {
  useUiLocale();
  const [tab, setTab] = useState<"templates" | "modes">("templates");
  const [saving, setSaving] = useState(false);
  const savingChanged = (value: boolean) => { setSaving(value); onSavingChange?.(value); };
  const selectTab = async (next: typeof tab) => {
    if (next === tab || saving || (confirmDiscard && !(await confirmDiscard()))) return;
    onDirtyChange?.(false);
    setTab(next);
  };
  return (
    <div className="space-y-3">
        <div className="settings-segments" role="group" aria-label={uiText("settings.navigation.agent")}>
          <SelectionIndicator value={tab} className="settings-segment-indicator" />
          {(["templates", "modes"] as const).map(value => <button key={value} type="button" aria-pressed={tab === value} disabled={saving}
            onClick={() => void selectTab(value)}>
            {uiText(value === "templates" ? "ui.AgentTemplateSettings.agentTemplates" : "collaboration.title")}
          </button>)}
        </div>
      {tab === "templates" ? <AgentTemplateSettings onSavingChange={savingChanged} onDirtyChange={onDirtyChange} roleFooter={roleFooter} /> : <CollaborationSettings />}
    </div>
  );
}
