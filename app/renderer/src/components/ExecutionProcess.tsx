import { useId, useMemo, type MouseEvent } from "react";
import { uiText, useUiLocale } from "../lib/i18n";
import { useProcessDisclosure, useProcessFold } from "./chat-process-disclosure";
import { CodeToolDisclosureScope } from "./code-tool-disclosure";
import { AssistantContent } from "./AssistantContent";
import { ToolIcon } from "./ChatBlocks";
import { StatusBar, type StatusPresentation } from "./StatusBar";
import { ExecutionTimer } from "./ExecutionTimer";
import { ThinkingIcon } from "./ThinkingIcon";
import { splitTailText, TAIL_FADE_CHARS } from "../lib/tail-fade";
import { buildProcessRecords, countExecutionSteps, groupProcessRecords, type ProcessChunk, type ProcessGroup, type ProcessRecord } from "./execution-process-model";
import { toolArguments } from "./tool-activity";
import type { ChatMessage } from "./chat-utils";

interface ProcessInteractions {
  onInspect?: () => void;
  onContextMenu?: (message: ChatMessage, event: MouseEvent) => void;
}

export function ExecutionProcess({ id, chunks, active, interrupted, onInspect, onContextMenu, liveStatusSessionId, liveStatus, liveSummary, inlineSummary }: ProcessInteractions & {
  id: string;
  liveStatusSessionId?: string;
  liveStatus?: StatusPresentation;
  liveSummary?: { startedAt?: number };
  inlineSummary?: boolean;
  chunks: ProcessChunk[];
  active: boolean;
  interrupted?: boolean;
}): JSX.Element {
  const locale = useUiLocale();
  const groupsId = useId();
  const fold = useProcessFold(id);
  const { open } = fold;
  const outcome = interrupted ? "cancelled" : chunks.at(-1)?.message.turnOutcome;
  const records = useMemo(() => buildProcessRecords(chunks, active, outcome), [chunks, active, outcome, locale]);
  const groups = useMemo(() => groupProcessRecords(records), [records]);
  const live = Boolean(liveStatusSessionId || liveStatus || liveSummary);
  const summary = liveSummary || inlineSummary;
  const collapsible = live || summary;
  const latestRunning = live && !liveSummary ? records.slice().reverse().find(record => record.state === "running") : undefined;
  const fallback = latestRunning?.icon === "thinking" ? { text: uiText("ui.ChatPanel.thinking"), icon: "thinking" }
    : latestRunning ?? { text: uiText("ui.ChatPanel.processing") };
  const steps = summary ? chunks.reduce((total, chunk) => total + countExecutionSteps(chunk.entries), 0) : 0;
  const toggleProcess = () => { onInspect?.(); fold.toggle(); };
  const groupsVisible = !collapsible || fold.bodyMounted;
  const groupsContent = groupsVisible && groups.map(group => <ProcessGroupView key={group.records[0]!.key} group={group} id={id}
    onInspect={onInspect} onContextMenu={onContextMenu} />);

  return <section className="execution-process" data-process-id={id}>
    {summary ? <button type="button" className={liveSummary ? "execution-turn-time" : "execution-process-toggle"}
      data-compact={liveSummary ? true : undefined} data-process-summary={inlineSummary ? "inline" : undefined}
      aria-expanded={open} aria-controls={groupsId} onClick={toggleProcess}>
      {liveSummary?.startedAt === undefined ? <span>{uiText("ui.ChatPanel.executionProcess")}</span> : <>
        <span className="sr-only">{uiText("ui.ChatPanel.executionProcess")}</span>
        <ExecutionTimer startedAt={liveSummary.startedAt} />
      </>}
      {steps > 0 && <span>· {uiText("workChat.stepCount", { count: steps })}</span>}
      <ProcessChevron open={open} />
    </button> : live && <StatusBar sessionId={liveStatusSessionId ?? id} presentation={liveStatus} expanded={open} showCompletedOutcome={false}
      fallback={fallback} onToggle={toggleProcess} />}
    {collapsible ? <div id={groupsId} {...fold.panelProps}>
      <div key={fold.revision}>{groupsVisible && <div className={live ? "execution-live-groups" : undefined}>{groupsContent}</div>}</div>
    </div> : <div>{groupsContent}</div>}
  </section>;
}

function ProcessGroupView({ group, id, onInspect, onContextMenu }: ProcessInteractions & {
  group: ProcessGroup;
  id: string;
}): JSX.Element {
  const first = group.records[0]!;
  const disclosureId = `${id}:group:${first.key}`;
  const firstRecordId = `${disclosureId}:record:${first.key}`;
  const setOpen = useProcessDisclosure(state => state.setOpen);
  const single = group.records.length === 1;
  const detailId = useId();
  const fold = useProcessFold(disclosureId, next => {
    // 单条记录在流式增长为组时，保留已展开的详情。
    if (single) setOpen(firstRecordId, next);
  });
  const { open } = fold;
  if (first.entries[0]?.kind === "model_change") return <div className="execution-process-record execution-model-change">
    <div className="execution-process-record-line" title={first.fullText}>
      <ToolIcon name={first.icon} />
      <span className="min-w-0 truncate">{first.text}</span>
    </div>
  </div>;

  const running = group.records.some(record => record.state === "running");
  const failures = group.records.filter(record => record.state === "failed").length;
  const completedCommands = first.action === "command" && group.records.every(record =>
    record.state === "done" || record.state === "failed");
  const summary = single ? first.text : completedCommands
    ? uiText("ui.ToolActivity.commandCount", { count: group.toolCount })
    : uiText("ui.ToolActivity.groupCount", { action: first.label, count: group.toolCount });

  return <div className="execution-process-group">
    <button type="button" className="execution-process-toggle" aria-expanded={open} aria-controls={detailId}
      data-state={single ? first.state : running ? "running" : failures ? "failed" : undefined}
      onClick={() => {
        onInspect?.();
        fold.toggle();
      }}>
      <ProcessIcon icon={first.icon} />
      <span className="min-w-0 truncate" title={single ? first.fullText : summary}>{summary}</span>
      {single ? <ProcessDuration durationMs={first.durationMs} /> : failures > 0 &&
        <span className="execution-process-meta">{uiText("ui.ToolActivity.failureCount", { count: failures })}</span>}
      {running && <RunningMarker />}
      <ProcessChevron open={open} />
    </button>
    <div id={detailId} {...fold.panelProps}>
      <div key={fold.revision}>{fold.bodyMounted && (single ? <RecordDetails record={first} disclosureId={firstRecordId} onContextMenu={onContextMenu} />
        : <div className="execution-process-steps">
          {group.records.map(record => <ProcessRecordView key={record.key} record={record}
            disclosureId={`${disclosureId}:record:${record.key}`} onInspect={onInspect} onContextMenu={onContextMenu} />)}
        </div>)}</div>
    </div>
  </div>;
}

function ProcessIcon({ icon }: { icon: string }): JSX.Element {
  return icon === "thinking" ? <ThinkingIcon className="shrink-0" /> : <ToolIcon name={icon} />;
}

function ProcessChevron({ open }: { open: boolean }): JSX.Element {
  return <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="execution-process-chevron"
    style={{ transform: open ? "rotate(90deg)" : undefined }}>
    <path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.5" />
  </svg>;
}

function ProcessDuration({ durationMs }: { durationMs?: number }): JSX.Element | null {
  const locale = useUiLocale();
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return null;
  const seconds = durationMs >= 1000;
  const text = (seconds ? durationMs / 1000 : durationMs).toLocaleString(locale, { maximumFractionDigits: seconds ? 1 : 0 });
  return <span className="execution-process-meta" title={uiText("pi.toolDuration")}>{text} {seconds ? "s" : "ms"}</span>;
}

function RunningMarker(): JSX.Element {
  return <span className="process-record-running" aria-label={uiText("ui.ChatPanel.processing")} />;
}

function ProcessRecordView({ record, disclosureId, onInspect, onContextMenu }: ProcessInteractions & {
  record: ProcessRecord;
  disclosureId: string;
}): JSX.Element {
  const detailId = useId();
  const fold = useProcessFold(disclosureId);
  return <div className="execution-process-record" data-state={record.state} data-depth={record.depth ?? 0}>
    <button type="button" className="execution-process-record-line" title={record.fullText} aria-expanded={fold.open} aria-controls={detailId}
      onClick={() => { onInspect?.(); fold.toggle(); }}>
      <ProcessIcon icon={record.icon} />
      <span className="min-w-0 truncate">{record.text}</span>
      <ProcessDuration durationMs={record.durationMs} />
      {record.state === "running" && <RunningMarker />}
      <ProcessChevron open={fold.open} />
    </button>
    <div id={detailId} {...fold.panelProps}>
      <div key={fold.revision}>{fold.bodyMounted && <RecordDetails record={record} disclosureId={disclosureId} onContextMenu={onContextMenu} />}</div>
    </div>
  </div>;
}

function RecordDetails({ record, disclosureId, onContextMenu }: Pick<ProcessInteractions, "onContextMenu"> & { record: ProcessRecord; disclosureId: string }): JSX.Element {
  return <div className="execution-process-detail" data-state={record.state}
    onContextMenu={event => {
      if (onContextMenu) {
        event.stopPropagation();
        onContextMenu(record.message, event);
      }
    }}>
    <CodeToolDisclosureScope.Provider value={disclosureId}>
      <ProcessDetails chunk={{ message: record.message, entries: record.entries }} nested={record.nested} state={record.state} active={record.state === "running"} />
    </CodeToolDisclosureScope.Provider>
  </div>;
}

function ProcessDetails({ chunk, nested, state, active = false }: { chunk: ProcessChunk; nested?: ProcessRecord["nested"]; state?: ProcessRecord["state"]; active?: boolean }): JSX.Element {
  const inputs = useMemo(() => {
    const values = new Map<string, Record<string, unknown>>();
    for (const entry of chunk.entries) if (entry.kind === "tool_use" && entry.id && entry.input && typeof entry.input === "object") values.set(entry.id, toolArguments(entry.input));
    return values;
  }, [chunk.entries]);
  if (nested) {
    const status = state === "running" ? uiText("ui.ChatBlocks.running") : state === "failed" ? uiText("ui.ChatBlocks.failed")
      : state === "cancelled" ? uiText("pi.cancelled") : state === "unfinished" ? uiText("ui.ChatBlocks.incomplete") : uiText("common.done");
    return <div className="space-y-2" data-nested-tool-details="true" data-state={state}>
      <div className="flex items-center gap-2 text-text-secondary"><span>{status}</span>
        {nested.durationMs !== undefined && <span className="tabular-nums" title={uiText("pi.toolDuration")}>{nested.durationMs} ms</span>}
      </div>
      <pre className="font-mono whitespace-pre-wrap break-all">{nested.arguments === undefined ? uiText("ui.ChatBlocks.argumentsNotRetained") : JSON.stringify(nested.arguments, null, 2)}</pre>
      {nested.error && <pre className="font-mono whitespace-pre-wrap break-all text-danger">{nested.error}</pre>}
    </div>;
  }
  if (chunk.entries.length && chunk.entries.every(entry => entry.kind === "thinking")) {
    const text = chunk.entries.map(entry => entry.kind === "thinking" ? entry.text : "").join("\n");
    const [head, tail] = active ? splitTailText(text, TAIL_FADE_CHARS) : [text, ""];
    return <pre className="text-text-secondary font-mono whitespace-pre-wrap leading-[1.625]" style={{ fontSize: "var(--text-detail)" }}>{head}{tail && <span className="stream-tail-fade">{tail}</span>}</pre>;
  }
  if (!chunk.entries.length) return <div className="whitespace-pre-wrap">{chunk.message.text}</div>;
  return <AssistantContent entries={chunk.entries} conclusions={[]} messageId={`process:${chunk.message.id}`} toolInputs={inputs} streaming={false} initiallyExpanded />;
}
