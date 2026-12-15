import { uiText } from "../../lib/i18n";
import { RoundedIcon } from "../ui/RoundedIcon";
import { openSquad, useSquadQuery } from "./state";
import { SQUAD_TASKS_ENABLED } from "./availability";

export function SquadNotice({ standalone }: { standalone?: boolean }) {
  const query = useSquadQuery(SQUAD_TASKS_ENABLED ? "mlin-count" : undefined, api => api.mlinPending(), event =>
    event.kind === "attention" || event.kind === "task" || event.kind === "source");
  if (!query.value) return null;
  return <div className="sq-mlin" role="status"><RoundedIcon name="squad" />
    <span>{uiText("squad.mlinNotice", { count: query.value })}</span>
    {!standalone && <button type="button" className="sq-link" onClick={() => openSquad({ mode: "tasks", filter: "mlin" })}>
      {uiText("squad.viewPending")}<RoundedIcon name="external" size={13} />
    </button>}
  </div>;
}
