import { create } from "zustand";
import { uiText } from "../lib/i18n";
import { sessionListActions } from "../stores/session-list-actions";
import { RoundedIcon } from "./ui/RoundedIcon";
import { toast } from "./ui/Toast";

// The menu unmounts on click. Keep progress visible when it is reopened.
export const useNamingSessions = create<ReadonlySet<string>>(() => new Set());

export function setSessionNaming({ sessionId, active }: { sessionId: string; active: boolean }) {
  const next = new Set(useNamingSessions.getState());
  if (active) next.add(sessionId);
  else next.delete(sessionId);
  useNamingSessions.setState(next, true);
}

async function autoName(sessionId: string, projectPath: string) {
  if (useNamingSessions.getState().has(sessionId)) return;
  setSessionNaming({ sessionId, active: true });
  toast(uiText("ui.SessionHistory.naming"));
  try {
    const result = await window.electronAPI.conv.autoName(sessionId, projectPath);
    if (result.ok) {
      sessionListActions.applyTitle(sessionId, result.title);
      toast(uiText("ui.SessionHistory.named", { title: result.title }));
    } else if (result.reason === "empty") {
      toast(uiText("ui.SessionHistory.namingEmpty"));
    } else if (result.reason === "no-model") {
      toast(uiText("ui.SessionHistory.namingNoModel"));
    } else if (result.reason === "failed") {
      toast(uiText("ui.SessionHistory.namingFailed"));
    }
  } catch {
    toast(uiText("ui.SessionHistory.namingFailed"));
  } finally {
    setSessionNaming({ sessionId, active: false });
  }
}

export function SessionAutoNameItem({ sessionId, projectPath, close, className }: {
  sessionId: string; projectPath: string; close: () => void; className: string;
}) {
  const busy = useNamingSessions(ids => ids.has(sessionId));
  return (
    <button type="button" role="menuitem" className={className} disabled={busy || !sessionId || !projectPath}
      onClick={() => { close(); void autoName(sessionId, projectPath); }}>
      <RoundedIcon name="autoTitle" size={14} className="shrink-0" />
      {busy ? uiText("ui.SessionHistory.naming") : uiText("ui.SessionHistory.autoName")}
    </button>
  );
}
