import { memo, useId, useMemo, type MouseEvent, type ReactNode } from "react";
import { useUiLocale, uiText } from "../lib/i18n";
import { useProcessFold } from "./chat-process-disclosure";
import { IdentityTime } from "./ExecutionTimer";
import { RunningAssistantContent } from "./RunningAssistantContent";
import { buildRunningProcessSlices } from "./chat-running-process";
import { executionLabel, type TurnPresentation } from "./chat-turn-presentation";
import { countExecutionSteps } from "./execution-process-model";
import { toolArguments } from "./tool-activity";
import type { ChatMessage } from "./chat-utils";

interface CompletedExecutionProps {
  id: string;
  sessionId: string;
  durationMs?: number;
  interrupted?: boolean;
  compact?: boolean;
  readOnlyQuestions?: boolean;
  messages: readonly ChatMessage[];
  turn?: TurnPresentation;
  renderSystemMessage: (message: ChatMessage) => ReactNode;
  onInspect?: () => void;
  onContextMenu?: (message: ChatMessage, event: MouseEvent) => void;
}

/** Closed history owns only a heading; no replay is constructed or mounted. */
export const CompletedExecution = memo(function CompletedExecution(props: CompletedExecutionProps): JSX.Element {
  const locale = useUiLocale();
  const { id, durationMs, interrupted, compact, messages, turn, onInspect } = props;
  const contentId = useId();
  const fold = useProcessFold(id);
  const { open } = fold;
  const label = interrupted ? executionLabel(durationMs, locale.startsWith("en"), false, true)
    : durationMs === undefined ? uiText(turn?.failed ? "ui.ChatPanel.executionProcess" : "ui.ChatPanel.elapsedUnknown") : <IdentityTime durationMs={durationMs} />;
  const steps = compact && turn
    ? turn.indices.reduce((total, index) => total + countExecutionSteps(messages[index]?.entries), 0)
    : 0;
  return <section className="completed-execution">
    <button type="button" className="execution-turn-time" data-compact={compact || undefined} disabled={!turn} aria-expanded={turn ? open : undefined}
      aria-controls={turn ? contentId : undefined} onClick={() => { onInspect?.(); fold.toggle(); }}>
      {compact && turn && <span className="sr-only">{uiText("ui.ChatPanel.executionProcess")}</span>}
      <span>{label}</span>
      {turn?.failed && <span>· {uiText("ui.ChatBlocks.failed")}</span>}
      {steps > 0 && <span>· {uiText("workChat.stepCount", { count: steps })}</span>}
      {turn && <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{transform:open ? "rotate(90deg)" : undefined}}><path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.5" /></svg>}
    </button>
    {turn && <div id={contentId} {...fold.panelProps}>
      <div key={fold.revision}>{fold.bodyMounted && <ExecutionTranscript {...props} turn={turn} />}</div>
    </div>}
  </section>;
});

function ExecutionTranscript({ messages, turn, sessionId, interrupted, renderSystemMessage, onInspect, onContextMenu, readOnlyQuestions }: CompletedExecutionProps & { turn: TurnPresentation }): JSX.Element {
  const rows = useMemo(() => {
    // Preserve exact turn membership: ordinary prompts and separate triggers stay outside.
    const turns = new Map(turn.indices.map(index => [index, turn]));
    return buildRunningProcessSlices(messages, turns, true);
  }, [messages, turn]);
  return <div className="execution-transcript">
    {turn.indices.map(index => {
      const message = messages[index]!;
      const slices = rows.get(index);
      if (message.role === "ai" ? !slices?.length : !message.customType) return null;
      return <div key={message.id} className="execution-transcript-message"
        onContextMenu={event => { if (onContextMenu) { event.stopPropagation(); onContextMenu(message, event); } }}>
        {message.role === "ai" ? <RunningAssistantContent sessionId={sessionId} messageId={String(message.id)}
          slices={slices ?? []} toolInputs={toolInputs(message)} streaming={false} active={false} interrupted={interrupted} onInspect={onInspect} onContextMenu={onContextMenu} readOnlyQuestions={readOnlyQuestions} />
          : renderSystemMessage(message)}
      </div>;
    })}
  </div>;
}

function toolInputs(message: ChatMessage): Map<string, Record<string, unknown>> {
  const inputs = new Map<string, Record<string, unknown>>();
  for (const entry of message.entries ?? []) if (entry.kind === "tool_use" && entry.id) inputs.set(entry.id, toolArguments(entry.input));
  return inputs;
}
