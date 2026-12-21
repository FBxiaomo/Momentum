import { uiText, useUiLocale, appText } from "../lib/i18n";
import { useStatusStore } from "../stores/status-store";
import { useTabStore } from "../stores/tab-store";
import { useSettingsStore } from "../stores/settings-store";
import { useAskStore } from "../stores/ask-store";
import { toolActivity } from "./tool-activity";
import "./status-text-sweep.css";

export interface StatusPresentation { busy: boolean; text: string; fullText?: string; icon?: string }

export function StatusBar({ sessionId, expanded, onToggle, showCompletedOutcome = true, hideRequest = false, fallback, presentation }: {
  sessionId: string;
  /** Read-only child viewers supply their own activity, never their parent's signals. */
  presentation?: StatusPresentation;
  fallback?: { text: string; fullText?: string; icon?: string };
  expanded?: boolean;
  onToggle?: () => void;
  showCompletedOutcome?: boolean;
  hideRequest?: boolean;
}): JSX.Element | null {
  useUiLocale();
  const session = useStatusStore(s => s.bySession[sessionId]);
  const sessionBusy = useTabStore(s => s.runningSessions.has(sessionId));
  const busy = presentation?.busy ?? sessionBusy;
  const asking = useAskStore(s => Object.values(s.asks).some(ask => ask.sessionId === sessionId));
  const animate = useSettingsStore(s => s.statusTextStyle === "shimmer");
  // 实验室新版页面里泛化的 request 状态由底部头像标签表达，状态栏只保留具体阶段与耗时。
  const labsNewUi = useSettingsStore(s => s.labsNewUi);
  const signals = [...(session?.signals ?? [])].sort((a,b)=>b.seq-a.seq);
  const current = presentation ? undefined : signals.find(signal => signal.id === "stopping") ?? signals.find(signal => signal.id === "dialog") ??
    (busy ? signals.find(signal => signal.id === "compact") ??
      signals.find(signal => signal.id === "retry") ?? signals.find(signal => signal.id.startsWith("tool:")) ??
      signals.find(signal => signal.id !== "outcome")
      : signals.find(signal => signal.id === "error") ?? signals.find(signal => signal.id === "outcome"));
  const waiting = !presentation && current?.id !== "stopping" && (asking || current?.id === "dialog");
  const activity = presentation ?? (current?.tool && !waiting ? toolActivity(current.tool.name,current.tool.args)
    : !current && !waiting && busy ? fallback : undefined);
  const text = waiting ? uiText("pi.waitingUser") : activity?.text ?? current?.text ?? "";
  const terminal = current?.id === "outcome" || current?.id === "error" || current?.id === "stopping";
  if (!text || ((hideRequest || labsNewUi) && current?.id === "request" && !waiting) || !(busy || waiting || terminal) ||
      (!showCompletedOutcome && !busy && current?.id === "outcome" && text === uiText("pi.completed"))) return null;

  const displayText = activity || current?.id === "retry" ? text : appText(text);
  // All active states share one monochrome treatment. Palette settings can never color this line.
  const sweep = animate && busy && !waiting && !terminal;
  const statusContent = <>
    <span className={"min-w-0 truncate text-xs font-medium" + (sweep ? " status-text-sweep" : " text-text-secondary")}
      data-status-text-sweep={sweep || undefined} title={activity?.fullText ?? displayText} role="status">{displayText}</span>
    {onToggle && <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="shrink-0" style={{transform:expanded?"rotate(90deg)":undefined}}>
      <path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.5"/>
    </svg>}
  </>;
  return onToggle
    ? <button type="button" className="statusbar execution-process-toggle" aria-expanded={expanded} onClick={onToggle}>{statusContent}</button>
    : <div className="statusbar">{statusContent}</div>;
}
