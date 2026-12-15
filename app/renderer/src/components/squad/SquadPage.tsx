import { lazy, useState } from "react";
import type { SquadProject } from "@shared/squad";
import { useUiLocale } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { SQUAD_TASKS_ENABLED } from "./availability";
import { Group } from "./Group";
import type { GroupDraft } from "./GroupComposer";
import { useSquad, useSquadTeam } from "./state";
import "./group.css";

const Tasks = lazy(() => import("./SquadTasks"));

export default function SquadPage({ active, onProject, onProviders }: {
  active: boolean;
  onProject: (target: SquadProject) => void;
  onProviders?: () => void;
}) {
  useUiLocale();
  const settings = useSquadTeam(active);
  const tasks = useSquad(state => SQUAD_TASKS_ENABLED && state.view.mode === "tasks");
  const [draft, setDraft] = useState<GroupDraft>(() => {
    const mode = useSettingsStore.getState().chatPermissionMode;
    return { text: "", mode: mode === "full" ? "standard" : mode };
  });
  if (!active) return null;
  if (tasks) return <Tasks onProject={onProject} settings={settings.value} configure={() => onProviders?.()} />;
  return <Group settings={settings} draft={draft} setDraft={setDraft} onProviders={onProviders} />;
}
