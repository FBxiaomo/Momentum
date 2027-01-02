import type { WorkspaceChoice } from "../../../shared/workspace-choice";
import { useHistoryHighlight } from "./use-history-highlight";
import { SubagentIcon } from "./ui/SubagentIcon";
import { predictionModelKey } from "@shared/composer-prediction";
import { logPredictionUi, type PredictionCache } from "../lib/use-composer-prediction";
import { subscribeChatStream } from "../lib/chat-stream";
import { useUiPatchBlocker } from "../lib/ui-patch-state";
import { measureChatMarkdown, monitorChatRendering, recordChatCommit, sampleChatPaint } from "../lib/render-metrics";
import { ProjectWorktreeAction, useInterruptedTask } from "./TaskRecovery";
import type { WorkspaceManagementOpener } from "./settings/git-workspaces-events";
import { SquadCard, useSquadReceipts } from "./squad/SquadReceipt";
import { useSquadReference } from "./squad/reference";
import type { MemoryMode } from "@shared/memory";
import type { ChatQueueAction, ChatQueueDraft, ChatQueueItem, ChatQueueSnapshot } from "@shared/chat-message-queue";
import { QueuedChatActions } from "./QueuedChatMessages";
import { useProcessDisclosure } from "./chat-process-disclosure";
import { useSandboxDraftPrewarm } from "./use-sandbox-draft-prewarm";
import { TurnFileChangesCard, turnFileChangeRows, useTurnFileChanges } from "./TurnFileChanges";
import { ChatDelivery } from "./ChatDelivery";
import { ChatFileLinkContext, chatFileMenu, useChatFileLinks } from "./chat-file-link";
import { HistoryImage, historyAttachment } from "./HistoryImage";
import { SentAttachmentPreview } from "./SentAttachmentPreview";
import { acceptSandboxPreparation, type ActiveSandboxPreparation } from "./sandbox-preparation-status";
import { createPresentationSelector, hasMlinReplay, isVisibleMlinInterruptedNote, retainVisibleProgress, runningTurnPosition, executionLabel } from "./chat-turn-presentation";
import { applyPiRunStatus, clearPiRunSignals, restorePiRunStatus } from "../lib/pi-run-status";
import { formatTokenCount } from "../lib/token-format";
import { uiText, useUiLocale, appText, appMessage } from "../lib/i18n";
import { continuation, isHiddenMessage, readContinuationModelChange } from "../../../shared/continuation";
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, memo } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { createRowKeySelector, createHiddenRowSelector, foldableIndices } from "./chat-virtual-layout";
import { CHAT_DOCK_FADE_PX, CHAT_FOLLOW_THRESHOLD_PX, captureReadingAnchor, createChatTailMotion, restoreReadingAnchor, showTailButton, type ReadingAnchor } from "./chat-tail-motion";
import { motionAllowed, motionTiming } from "../lib/material-motion";
import { AttachItem, ChatMessage, PendingUserBubble, displayCompactionSummary, newMsgBubbleEmergeOffset, newMsgBubbleState, piBlocksToEntries, mergeConsecutiveText, piEventToEntries, displayToolAction, applyNestedToolEvent, toolResultEntry, mapSessionMessages, modelChangeTarget, getMsgCopyText, acceptStreamEvent, claimEntryBubble, needsEditConfirm, rewindUnavailableReason, contextEditAction, retryStatusText, BUSY_PROBE_INTERVAL_MS, BUSY_PROBE_CLEAR_STREAK, stepBusyProbe, stopTarget, needsDeferredStop, shouldSteerSend, resolveSendSessionId } from "./chat-utils";
import { confirmDialog } from "./ui/ConfirmDialog";
import { toast } from "./ui/Toast";

import { confirmFullAccess } from "./permission-confirmation";
import { resolveThinkingLevel } from "@shared/thinking-levels";
import { sessionOverrides } from "@shared/session-resume-policy";
import { useSettingsStore } from "../stores/settings-store";
import { usePrefersReducedMotion } from "../lib/use-prefers-reduced-motion";
import { registerTabRetention, useTabStore } from "../stores/tab-store";
import { sessionListActions } from "../stores/session-list-actions";
import { useChatStore, type FlowErrorCard } from "../stores/chat-store";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../lib/markdown";

import { useStatusStore } from "../stores/status-store";
import { useChatViewMode } from "../stores/chat-view-mode";
import { WorkHumanAction, WorkLiveProgress, WorkProgress } from "./WorkProgress";
import { WorkAnswers, WorkView } from "./chat-work-context";
import { legacyWorkFinals, workAskResults, workSteps } from "./work-chat-presentation";
import { activeWorkHumanActions, workTurnStatus } from "./work-display-policy";
import { StatusBar } from "./StatusBar";
import { WelcomeStage } from "./light-field/WelcomeStage";
import { TypewriterGreeting } from "./ui/TypewriterGreeting";
import { useDelegationStore } from "../stores/delegation-store";
import { classifyApiError, type ErrorTone } from "../../../shared/api-errors";
import { ChatInput, type PermissionMode } from "./ChatInput";
import { TodoStrip } from "./TodoStrip";
import { SessionStatsPopup } from "./SessionStatsPopup";
import { getWorkspaceDir } from "../lib/getWorkspaceDir";
import { extractDroppedDirectory } from "../lib/drop-directory";
import { blocksToMarkdown, selectionToBlocks } from "../lib/selection-to-markdown";
import { PinLayer } from "./PinLayer";
import { usePinStore } from "../stores/pin-store";
import { useViewerStore } from "../stores/viewer-store";
import { DelegationProgress, type DelegationUiState, type DelegationTaskUi } from "./DelegationProgress";
import { ContextMenu, type ContextMenuData, type ContextMenuItem } from "./ContextMenu";
import { QuestionHistory } from "./QuestionHistory";
import { BubbleActions, roleColor, DocIcon } from "./ChatBubbleActions";
import { AskUserCard } from "./AskUserCard";
import { useAskStore } from "../stores/ask-store";
import { excerpt, readMlinQuote, withMlinQuote, type MlinQuote } from "./mlin/mlin-quote";
import { CatStage } from "./mlin/cats/CatStage";
import { MlinIdentity, useMlinIdentity } from "./mlin/cats/CatVisual";
import { filterMlinEntries, filterMlinMessage, shouldHideMlinSystemMessage } from "./mlin/mlin-presentation";
import { useActivityMotion } from "./activity-motion";
import { MintAvatar } from "./MintAvatar";
import { ExecutionTimer } from "./ExecutionTimer";
import type { StreamEntry } from "./StreamPanel";
import { AssistantContent } from "./AssistantContent";
import { buildRunningProcessSlices, liveProcessSlice, type RunningProcessSlice } from "./chat-running-process";
import { ExecutionProcess } from "./ExecutionProcess";
import { CompletedExecution } from "./CompletedExecution";
import { RunningAssistantContent } from "./RunningAssistantContent";
import { mergeContinuationText, createTimelineSelector, hasStreamingText, isStreamingProse, startsMessageIdentity } from "./chat-message-presentation";
import { UserMessageText } from "./UserMessageText";
import { MessageEditComposer, type MessageEditOrigin } from "./MessageEditComposer";
import { ImageRecoveryDialog } from "./ImageRecoveryDialog";
import { IMAGE_PARTIAL_PATH_NOTE, IMAGE_PATH_ONLY_NOTE, encodeAttachedImages, type ContextImageEntry } from "@shared/image-context";
import { readSessionHistoryCache } from "../lib/session-history-cache";
import { turnHasOutput, workingIndicatorLabel, workingIndicatorDetail, type WorkingIndicatorDetail } from "./chat-working-indicator";
import { LiveStatusText } from "./LiveStatusText";


interface ChatPanelProps {
  onIdleEvict?: () => void;
  predictionCache?: PredictionCache;
  restoringHistory?: boolean;
  historyAction?: React.ReactNode;
  welcomeRevision?: number;
  onNewProject?: () => void;
  projectPath: string;
  projectId?: string;
  draftScope?: string;
  isMlinChat?: boolean;
  mlinName?: string;
  mlinPopout?: boolean;
  active?: boolean;
  deferSandboxPrewarm?: boolean;
  sessionId?: string;
  /** 所在 tab id(sendMessage 透传,onChatSession 回绑时精确锚定,防发送中切 tab/关 tab 错配) */
  tabId?: string;
  onSessionCreated?: (sessionId: string) => void;
  /** Exact first-send IPC receipt, independent of broadcast delivery order. */
  onFirstSendReceipt?: (sessionId: string) => void;
  onActivity?: () => void;
  onOpenFile?: (path: string, name: string) => void;
  onOpenInlineFile?: (path: string, name: string, line?: number) => void;
  /** 拖入本地文件夹时交由宿主页面直接作为项目打开（不误当作聊天附件上传） */
  onDropDirectory?: (dirPath: string) => void;
  onManageWorkspaces?: WorkspaceManagementOpener;
}

/** 命令实时输出累积上限(超出保留尾部):巨型字符串会拖慢渲染,完整输出仍在模型上下文与日志 */
const MAX_LIVE_OUTPUT_CHARS = 50_000;

/** Only an acknowledged user interruption grants a transient resume action. */
type TurnState =
  | { phase: "idle" | "running" }
  | { phase: "interrupted" | "resuming"; sessionId: string; turnId?: string };

function interruptedAssistant(rows: ChatMessage[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.role === "user" && (!row.customType || row.details?.startsExecution)) break;
    if (row.role === "ai" && !row.forwarded && !row.outOfContext) {
      return row.continuationOfTurnId ?? row.entryId ?? String(row.id);
    }
  }
}

/** 气泡级动作（都会改模型上下文，失败出口共用一份）：用户看到的动作名 = 日志与错误卡片标题用词 */
type MsgAction = "修改" | "重新生成" | "移出上下文" | "恢复进上下文";

/** 各动作失败时告诉用户「这一步没生效」的后果——不写的话失败卡只有一句错误，用户得自己猜上下文变了没有 */
const MSG_ACTION_HINTS: Record<MsgAction, string> = {
  get 修改() { return uiText("ui.ChatPanel.thisMessageIsStillInContextNo"); },
  get 重新生成() { return uiText("ui.ChatPanel.thisResponseIsStillInContextNo"); },
  get 移出上下文() { return uiText("ui.ChatPanel.thisMessageIsStillInContextNo2"); },
  get 恢复进上下文() { return uiText("ui.ChatPanel.thisMessageHasNotBeenRestoredTo"); },
};

/** 系统消息 kind → 头部标签(系统卡片统一形态的辨识信息) */
const SYSTEM_KIND_LABELS: Record<string, string> = {
  delegation: "SubAgent",
  get shell() { return uiText("ui.ChatPanel.backgroundCommand"); },
  get "human-action"() { return uiText("ui.ChatPanel.commandInteraction"); },
  get "project-created"() { return uiText("ui.ChatPanel.projectInitialization"); },
  get "direct-create"() { return uiText("ui.ChatPanel.directCreation"); },
  get flow() { return uiText("ui.ChatPanel.workflowInstruction"); },
  get summary() { return uiText("ui.ChatPanel.contextSummary"); },
  get learn() { return uiText("ui.ChatPanel.experienceRetention"); },
};

/** 结果卡（委派/后台命令）正文展开时的限高：约 6 行，超出内部滚动。
 *  与摘要卡同口径（lh 随行高/字号变化自动跟随）。原来写死 calc(var(--text-detail) * 9.75 + 12px)：
 *  既按 13px 算（行文字实际是 14px 的 --text-body），又把行高 1.55 与行内边距 4px 焊进常量，
 *  改行高或字号时 cap 不跟着变、封顶行数静默漂移（失效模式见 UserMessageText 注释），
 *  且 138.75px ≈ 6.4 行——滚动边界会切出半行。
 *  ⚠ 带 ⏺ 的结果行自带 py-0.5（比纯文本行高 4px），同一 cap 下这类行少显约一行；
 *  要精确封 6 行得再加 6×4px 余量，那就把内边距又焊回常量，故意不做。 */
const RESULT_BODY_MAX_HEIGHT = "calc(6lh + 0.5px)";

/** 摘要卡正文展开时的限高：约 16 行，超出内部滚动（与「委派结果」卡同一思路）。
 *  实测一份压缩摘要 7000 字上下，不限高展开会把消息流抻得极长。
 *  用 lh 单位而非写死倍数——lh 解析的是**本元素自己**的 line-height，所以容器必须带上与
 *  正文同值的 leading（prose 是 1.625），否则算出来的是容器的行高而不是正文的行数。 */
const SUMMARY_BODY_MAX_HEIGHT = "calc(16lh + 0.5px)";

/** 摘要卡正文：内容本身就是 markdown（SDK 生成的 ## 段结构），按正文那套渲染而不是纯文本行。
 *  对象 memo 的原因同 ChatBlocks 的 MarkdownHtml——dangerouslySetInnerHTML 比的是对象身份。 */
const SystemMarkdown = memo(function SystemMarkdown({ content }: { content: string }): JSX.Element {
  const html = useMemo(() => measureChatMarkdown(() => renderMarkdownToHtml(content)), [content]);
  const inner = useMemo(() => ({ __html: html }), [html]);
  return <div className={MARKDOWN_PROSE_CLASS} dangerouslySetInnerHTML={inner} />;
});

/** 档位 → 语义色。类名必须是完整字面量(Tailwind 扫描不到拼接类名)。 */
const ERROR_TONE_STYLE: Record<ErrorTone, { icon: string }> = {
  warn: { icon: "text-warning" },
  error: { icon: "text-danger" },
};

/** 消息流内持久错误卡片(3.5):灰白底 + 语义色图标 + 重试(可重试时)/关闭。
 *  2026-10-29 用户定：卡片不描边、底色用灰白（surface-alt）而不是语义色；重试/清理按钮是
 *  深灰无边框按钮（surface 底 + 主文字色，与工具栏按钮同款），只有图标保留语义色。
 *  悬停显完整文案(长错误信息不撑破气泡)。 */
function FlowErrorCardView({ card, onRetry, onRecoverImages, onDismiss }: {
  card: FlowErrorCard;
  onRetry: (c: FlowErrorCard) => void;
  onRecoverImages: (c: FlowErrorCard) => void;
  onDismiss: (c: FlowErrorCard) => void;
}): JSX.Element {
  useUiLocale();
  const retryable = card.sourceMsgId != null && card.errorKind !== "request_too_large";
  const tone = ERROR_TONE_STYLE[card.tone ?? "error"];
  return (
    <div
      className={`flex items-start gap-2 rounded-[var(--radius-lg)] bg-surface-alt px-3 py-1.5 w-fit max-w-full`}
      title={card.hint ? `${appText(card.message)}\n${appText(card.hint)}` : appText(card.message)}
    >
      {/* 警示三角(三角形路径,16 网格) */}
      <svg className={`mt-[2px] shrink-0 ${tone.icon}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
      </svg>
      <div className="min-w-0 flex-1">
        <div className="break-words text-text-primary leading-[1.55]" style={{ fontSize: "var(--text-detail)" }}>{appText(card.message)}</div>
        {card.hint && (
          <div className="break-words text-text-muted leading-[1.55]" style={{ fontSize: "var(--text-detail)" }}>{appText(card.hint)}</div>
        )}
      </div>
      {retryable && (
        <button
          type="button"
          onClick={() => onRetry(card)}
          className="shrink-0 rounded-full bg-surface px-2 py-0.5 font-medium text-text-primary hover:bg-surface-hover transition-colors cursor-pointer"
          style={{ fontSize: "var(--text-detail)" }}
        >{uiText("ui.ChatPanel.retry")}</button>
      )}
      {card.errorKind === "request_too_large" && card.sourceMsgId != null && (
        <button type="button" onClick={() => onRecoverImages(card)} className="shrink-0 rounded-full bg-surface px-2 py-0.5 font-medium text-text-primary hover:bg-surface-hover transition-colors cursor-pointer" style={{ fontSize: "var(--text-detail)" }}>{uiText("ui.ChatPanel.cleanUpImages")}</button>
      )}
      <button
        type="button"
        onClick={() => onDismiss(card)}
        title={uiText("common.close")}
        aria-label={uiText("ui.ChatPanel.dismissError")}
        className="shrink-0 p-0.5 rounded-[var(--radius-lg)] text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors cursor-pointer"
      >
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M3 3l10 10M13 3L3 13" />
        </svg>
      </button>
    </div>
  );
}


type PendingChatMessage = ChatQueueItem & { attaches?: AttachItem[]; submitting?: boolean };
const EMPTY_QUEUE: PendingChatMessage[] = [];

interface ModelSwitchNotice {
  sessionId: string;
  timestamp: number;
  afterMessageId?: number;
  previous?: string;
  target: string;
  error?: string;
}

function ModelSwitchNoticeView({ notice }: { notice: ModelSwitchNotice }) {
  const { previous, target, error } = notice;
  return (
    <div data-model-switch-notice role={error === undefined ? "status" : "alert"}
      className={`msg-system-row py-0.5 text-center text-xs [overflow-wrap:anywhere] ${error === undefined ? "text-text-muted" : "text-fail"}`}>
      {error !== undefined ? uiText("ui.ChatPanel.modelSwitchFailed", { v0: target, v1: error })
        : previous ? uiText("ui.ChatPanel.modelSwitchSucceeded", { v0: previous, v1: target })
          : uiText("ui.ChatPanel.modelSelected", { v0: target })}
    </div>
  );
}

/** 独立管理运行留白高度，脱离 ChatPanel 作用域以避免与发送闭包形成 V8 共享 Context 乒乓链表。 */
function useExecutionRunway(
  scrollEl: HTMLDivElement | null,
  runwayRef: React.RefObject<HTMLDivElement | null>,
  contentRef: React.RefObject<HTMLDivElement | null>,
  tailRef: React.RefObject<HTMLDivElement | null>,
  showExecutionRunway: boolean,
  lastUserIndex: number,
  hasPendingQueue: boolean,
) {
  const updateRunwayHeight = useCallback(() => {
    const el = scrollEl;
    const runwayEl = runwayRef.current;
    if (!el || !runwayEl) return;
    if (!showExecutionRunway || lastUserIndex < 0) {
      if (runwayEl.style.height !== "0px") runwayEl.style.height = "0px";
      return;
    }
    const targetSpace = Math.round(el.clientHeight * 0.65);
    const userRow = el.querySelector<HTMLElement>(`[data-index="${lastUserIndex}"]`);
    if (!userRow) {
      if (runwayEl.style.height !== "0px") runwayEl.style.height = "0px";
      return;
    }
    const currentTurnHeight = Math.max(0, runwayEl.getBoundingClientRect().top - userRow.getBoundingClientRect().top);
    const remaining = Math.max(0, Math.round(targetSpace - currentTurnHeight));
    const nextHeight = `${remaining}px`;
    if (runwayEl.style.height !== nextHeight) runwayEl.style.height = nextHeight;
  }, [scrollEl, runwayRef, showExecutionRunway, lastUserIndex]);
  useLayoutEffect(() => {
    if (!scrollEl) return;
    updateRunwayHeight();
    // 在观察回调内写高度会触发同帧的下一轮尺寸通知，造成滚动区重复布局。
    let frame: number | undefined;
    const observer = new ResizeObserver(() => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        updateRunwayHeight();
      });
    });
    observer.observe(scrollEl);
    if (contentRef.current) observer.observe(contentRef.current);
    if (tailRef.current) observer.observe(tailRef.current);
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [scrollEl, contentRef, tailRef, updateRunwayHeight, hasPendingQueue]);
  return updateRunwayHeight;
}

interface PendingSendEntry {
  preservePromptOnStop: boolean;
  continuation?: boolean;
  sourceMsgId?: number;
  stopRequested: boolean;
  abortIssued: boolean;
  awaitingChatId: boolean;
  resolvedSessionId?: string;
  stopSid?: string;
  stopVersion?: number;
  generation?: number;
  ready: Promise<void>;
  resolveReady: () => void;
}

interface LaunchTurnConfig {
  projectPath: string;
  projectId?: string;
  thinkingLevel?: string;
  chatModel: string;
  providerId?: string;
  tabId?: string;
  isMlinChat: boolean;
  reportMlinSession: (id: string) => void;
  onFirstSendReceipt?: (sessionId: string) => void;
  applyStopRewind: (
    result: { rewound: boolean; stopTimedOut?: boolean; resumable?: boolean },
    sourceMsgId: number | undefined,
    stoppedSid: string,
    stopVersion: number,
    generation: number | undefined,
  ) => Promise<void>;
  transition: (next: TurnState) => void;
  setBusy: (v: boolean) => void;
  setCurrentRunId: (id: string | null) => void;
  showFlowError: (
    kind: FlowErrorCard["kind"],
    message: string,
    opts?: { sourceMsgId?: number; anchorMsgId?: number; tone?: ErrorTone; hint?: string; afterRewind?: boolean; errorKind?: FlowErrorCard["errorKind"] },
  ) => void;
  pendingSendRef: React.RefObject<PendingSendEntry | null>;
  pendingManualCompactRef: React.RefObject<string | null>;
  sidRef: React.RefObject<string>;
  runStatusRevisionRef: React.RefObject<number>;
  statusRevisionRef: React.RefObject<number>;
  busyRef: React.RefObject<boolean>;
  pendingFirstTurnRef: React.RefObject<boolean>;
  currentChatRef: React.RefObject<string | null>;
  pendingModel: React.RefObject<Promise<boolean | undefined> | undefined>;
  permissionChangePendingRef: React.RefObject<Promise<void> | null>;
  sessionHydrationRef: React.RefObject<Promise<void>>;
  memoryHydration: React.RefObject<Promise<void>>;
  activeRef: React.RefObject<boolean>;
  choiceRef: React.RefObject<{ model: string; provider?: string } | undefined>;
  sessionModelOwnedRef: React.RefObject<boolean>;
  sessionThinkingOwnedRef: React.RefObject<boolean>;
  permissionModeRef: React.RefObject<PermissionMode>;
  awaitingModel: React.RefObject<{
    sessionId: string; model: string; provider?: string; target: string;
    originalModel: string; originalProvider?: string; previous?: string;
  } | null>;
  memoryModeRef: React.RefObject<MemoryMode>;
  abortedRunPendingRef: React.RefObject<boolean>;
  stoppedRef: React.RefObject<boolean>;
  nextContinuation: React.RefObject<string | undefined>;
  desiredThinkingRef: React.RefObject<string | null>;
  thinkingLevelRef: React.RefObject<string>;
}

/** 独立管理回合派发回调，通过 configRef 读取最新状态，避免随模型/服务商切换重建并锁死 ChatPanel 历史作用域。 */
function useLaunchTurn(config: LaunchTurnConfig) {
  const configRef = useRef(config);
  configRef.current = config;
  return useCallback(async (
    sendSessionId: string | null,
    agentText: string,
    images: ReturnType<typeof encodeAttachedImages>["images"],
    sentMsgId: number | null,
    opts?: { skipAppend?: boolean; afterRewind?: boolean },
    resume?: { continuationOfTurnId?: string; taskCheckpointId?: string },
    workspaceKey?: string,
  ) => {
    const startCfg = configRef.current;
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const pendingSend: PendingSendEntry = {
      preservePromptOnStop: opts?.skipAppend === true,
      continuation: !!resume,
      sourceMsgId: sentMsgId ?? undefined,
      stopRequested: false,
      abortIssued: false,
      awaitingChatId: true,
      ready,
      resolveReady,
    };
    startCfg.pendingSendRef.current = pendingSend;
    startCfg.pendingManualCompactRef.current = null;
    if (!useStatusStore.getState().bySession[startCfg.sidRef.current]?.compacting) useStatusStore.getState().popSignal(startCfg.sidRef.current, "compact");
    startCfg.runStatusRevisionRef.current++;
    startCfg.statusRevisionRef.current++;
    if (!startCfg.busyRef.current) applyPiRunStatus(startCfg.sidRef.current, { type: "turn_start" });
    startCfg.busyRef.current = true;
    startCfg.setBusy(true);
    useStatusStore.getState().pushSignal(startCfg.sidRef.current, "request", uiText("ui.ChatPanel.waitingForModel"));
    // 新会话首条消息窗口开启：onChatSession 回绑真实 sid 后关闭（见订阅处）
    if (!sendSessionId) startCfg.pendingFirstTurnRef.current = true;

    try {
      startCfg.currentChatRef.current = null;
      const effectivePath = startCfg.projectPath || getWorkspaceDir();
      // Cache ownership decides whether values may override the transcript. Wait for that small
      // local read so a very fast first send cannot race hydration and discard an explicit choice.
      const modelChange = startCfg.pendingModel.current;
      if (resume) while (startCfg.permissionChangePendingRef.current) await startCfg.permissionChangePendingRef.current;
      await startCfg.sessionHydrationRef.current;
      await startCfg.memoryHydration.current;
      const switched = await (startCfg.pendingModel.current ?? modelChange);
      if (resume && (switched === false || startCfg.sidRef.current !== sendSessionId || !startCfg.activeRef.current || pendingSend.stopRequested)) {
        throw new Error("Continuation cancelled before dispatch");
      }
      const latestCfg = configRef.current;
      const choice = latestCfg.choiceRef.current;
      const overrides = sessionOverrides({
        existingSession: !!sendSessionId,
        modelOwned: latestCfg.sessionModelOwnedRef.current,
        thinkingOwned: latestCfg.sessionThinkingOwnedRef.current,
        model: choice?.model ?? (latestCfg.chatModel || undefined),
        provider: choice ? choice.provider : latestCfg.providerId,
        thinkingLevel: resume ? desiredThinkingRefValue(latestCfg) : latestCfg.thinkingLevel ?? "medium",
      });
      const mode = latestCfg.permissionModeRef.current;
      if (resume && latestCfg.awaitingModel.current?.sessionId === sendSessionId) latestCfg.awaitingModel.current = null;
      const systemPayload = resume ? { ...continuation, details: { ...continuation.details, ...resume } } : undefined;
      const result = await window.electronAPI.agent.sendMessage(effectivePath, agentText, { ...(workspaceKey ? { workspaceKey, workspaceProjectId: latestCfg.projectId } : {}), systemPayload, sessionId: sendSessionId, ...(latestCfg.isMlinChat ? {} : { permissionMode: mode ?? "standard", memoryMode: latestCfg.memoryModeRef.current }), images: images.length > 0 ? images : undefined, thinkingLevel: overrides.thinkingLevel, model: overrides.model, provider: overrides.provider, tabId: latestCfg.tabId });
      pendingSend.resolvedSessionId = result.sessionId;
      const receiptCfg = configRef.current;
      if (!sendSessionId && result.sessionId) {
        receiptCfg.onFirstSendReceipt?.(result.sessionId);
        if (receiptCfg.isMlinChat) receiptCfg.reportMlinSession(result.sessionId);
      }
      receiptCfg.setCurrentRunId(result.chatId);
      receiptCfg.currentChatRef.current = result.chatId;
      if (needsDeferredStop(pendingSend)) {
        pendingSend.abortIssued = true;
        const stopSid = pendingSend.stopSid?.startsWith("__new_") ? result.sessionId : pendingSend.stopSid;
        void window.electronAPI.agent.abort(result.chatId, { clearQueue: true, allowContinue: true, rewind: !pendingSend.preservePromptOnStop })
          .then((abortResult) => configRef.current.applyStopRewind(abortResult, pendingSend.sourceMsgId, stopSid ?? configRef.current.sidRef.current, pendingSend.stopVersion ?? 0, pendingSend.generation))
          .catch((e) => { console.error("[chat] 延迟打断失败:", e); })
          .finally(() => {
            pendingSend.awaitingChatId = false;
            pendingSend.resolveReady();
            const cur = configRef.current;
            if (cur.pendingSendRef.current !== pendingSend) return;
            cur.pendingSendRef.current = null;
            cur.abortedRunPendingRef.current = false;
            cur.stoppedRef.current = false;
          });
      } else {
        pendingSend.awaitingChatId = false;
        pendingSend.resolveReady();
      }
    } catch {
      const errCfg = configRef.current;
      pendingSend.awaitingChatId = false;
      pendingSend.resolveReady();
      if (errCfg.pendingSendRef.current === pendingSend) errCfg.pendingSendRef.current = null;
      errCfg.abortedRunPendingRef.current = false;
      if (resume) {
        if (sendSessionId !== errCfg.sidRef.current) {
          if (sendSessionId) useTabStore.getState().setSessionRunning(sendSessionId, false);
          return;
        }
        errCfg.stoppedRef.current = false;
        errCfg.nextContinuation.current = undefined;
        if (errCfg.activeRef.current && !resume.taskCheckpointId) {
          errCfg.transition({ phase: "interrupted", sessionId: sendSessionId, turnId: resume.continuationOfTurnId });
        }
        clearPiRunSignals(sendSessionId);
        useStatusStore.getState().popSignal(sendSessionId, "request");
        useStatusStore.getState().popSignal(sendSessionId, "stopping");
      }
      errCfg.pendingFirstTurnRef.current = false;
      errCfg.busyRef.current = false;
      errCfg.setBusy(false);
      errCfg.currentChatRef.current = null;
      if (resume && (pendingSend.stopRequested || !errCfg.activeRef.current)) return;
      const errText = uiText("ui.ChatPanel.sendFailedCheckYourConnectionAndTry");
      useStatusStore.getState().pushSignal(errCfg.sidRef.current, "error", errText, 8000);
      // 同步写入消息流持久错误卡片(锚定刚追加/重试的用户消息,可点重试重新发送)。
      // afterRewind（编辑重发 / 重新生成）：撤回已经生效——这条（新）消息还没进上下文，重试就是把它发进去；
      // 不说这一句的话用户只看到「发送失败」，不知道上下文已经被截断了
      if (sentMsgId != null) errCfg.showFlowError("send", errText, { sourceMsgId: sentMsgId, anchorMsgId: sentMsgId, tone: "warn", ...(opts?.afterRewind ? { hint: uiText("ui.ChatPanel.thisMessageHasLeftTheContextSelect"), afterRewind: true } : {}) });
    }
  }, []);
}

function desiredThinkingRefValue(cfg: LaunchTurnConfig): string {
  return cfg.desiredThinkingRef.current ?? cfg.thinkingLevelRef.current;
}

/** 后台历史标签仅保留唤醒入口和本轮建议。运行中、首次激活和新建会话都同步挂载面板。 */
export function WorkspaceChatPanel(props: ChatPanelProps): JSX.Element | null {
  const { sessionId, active = true } = props;
  const running = useTabStore(s => !!sessionId && s.runningSessions.has(sessionId));
  const required = active || running || !sessionId;
  const [retained, setRetained] = useState(required);
  const mounted = required || retained;
  const predictionCache: PredictionCache = useRef(undefined);
  const evictedHistory = useRef<string | undefined>(undefined);
  const pendingEviction = useRef<string | undefined>(undefined);
  const evict = useCallback(() => {
    pendingEviction.current = sessionId;
    setRetained(false);
  }, [sessionId]);
  useLayoutEffect(() => {
    if (required) setRetained(true);
    const release = pendingEviction.current === sessionId;
    pendingEviction.current = undefined;
    if (mounted || !sessionId) return;
    const store = useChatStore.getState();
    if (release) {
      if (store.messagesBySession[sessionId]?.length) evictedHistory.current = sessionId;
      store.evictSession(sessionId);
    }
    // 手机和其他窗口也可发起回合。复用已有流订阅，唤醒后由面板拉取最新快照。
    const unsubscribe = subscribeChatStream(event => {
      if (event.sessionId === sessionId && event.source !== "worker" &&
        ["turn_start", "user_message", "compacting", "waiting_user"].includes(event.type)) {
        predictionCache.current = undefined;
        setRetained(true);
      }
    });
    if (!predictionCache.current) return unsubscribe;
    const unregister = props.tabId ? registerTabRetention(props.tabId, () => !!predictionCache.current) : undefined;
    const unsubscribeSettings = useSettingsStore.subscribe((state, previous) => {
      if (!state.composerPredictions || predictionModelKey(state.composerPredictionModel) !== predictionModelKey(previous.composerPredictionModel)) {
        predictionCache.current = undefined;
      }
    });
    return () => { unsubscribe(); unsubscribeSettings(); unregister?.(); };
  }, [required, mounted, sessionId, props.tabId]);
  return mounted ? <ChatPanel {...props} predictionCache={predictionCache} onIdleEvict={evict} restoringHistory={!!sessionId && evictedHistory.current === sessionId} /> : null;
}

export function ChatPanel({ onIdleEvict, predictionCache, restoringHistory, historyAction, welcomeRevision, onNewProject, projectPath, projectId, draftScope = projectId, isMlinChat = false, mlinName = "Mlin", mlinPopout = false, active = true, deferSandboxPrewarm = false, sessionId: existingSid, tabId, onSessionCreated, onFirstSendReceipt, onActivity, onOpenFile, onOpenInlineFile, onDropDirectory, onManageWorkspaces }: ChatPanelProps): JSX.Element {
  const activeRef = useRef(active);
  activeRef.current = active;
  const isMlinChatRef = useRef(isMlinChat);
  isMlinChatRef.current = isMlinChat;
  useEffect(() => {
    // 独立 Mlin 窗口不经过工作区的标签栏，仍需登记当前查看的会话。
    if (!/^#\/mlin(?:[/?]|$)/.test(window.location.hash)) return;
    const report = (id?: string) => {
      void window.electronAPI.tab?.save({
        tabs: id ? [{ id, type: "chat", sessionId: id, title: "" }] : [],
        activeTabId: id ?? null,
      }).catch(error => console.warn("[chat] 登记独立窗口会话失败", error));
    };
    report(active ? existingSid : undefined);
    return () => report();
  }, [active, existingSid]);
  useEffect(() => active ? monitorChatRendering(window.electronAPI?.performanceMetrics) : undefined, [active]);
  const workView = useChatViewMode(isMlinChat ? "code" : undefined) === "work";
  const locale = useUiLocale();
  const mlinSessionHandler = useRef(onSessionCreated);
  mlinSessionHandler.current = onSessionCreated;
  const reportedMlinSession = useRef<string | null>(null);
  const reportMlinSession = useCallback((id: string) => {
    if (reportedMlinSession.current === id) return;
    reportedMlinSession.current = id;
    mlinSessionHandler.current?.(id);
  }, []);
  const newConversationDraftKey = draftScope ? `project:${draftScope}` : "workspace";
  const tempSidRef = useRef<string | null>(null);
  if (!existingSid && !tempSidRef.current) tempSidRef.current = `__new_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const initialSid = existingSid ?? tempSidRef.current!;
  const [sid, setSid] = useState<string>(initialSid);
  const [replyQuote,setReplyQuote] = useState<MlinQuote>();
  const composerQuote = isMlinChat && active && replyQuote?.sid===sid ? replyQuote : undefined;
  useEffect(()=>{setReplyQuote(q=>q?.sid===sid ? q : undefined);},[sid]);
  const [chatQueue, setChatQueue] = useState<{ sessionId: string; items: PendingChatMessage[] }>();
  const reconcileChatQueue = useCallback(({ sessionId, items }: ChatQueueSnapshot) => {
    setChatQueue(current => {
      const known = current?.sessionId === sessionId ? current.items : EMPTY_QUEUE;
      const byId = new Map(known.map(item => [item.id, item]));
      const acknowledged = new Set(items.map(item => item.id));
      return { sessionId, items: [
        ...items.map(item => ({ ...item, attaches: byId.get(item.id)?.attaches })),
        ...known.filter(item => item.submitting && !acknowledged.has(item.id)),
      ] };
    });
  }, []);
  useEffect(() => {
    if (sid.startsWith("__new_")) return;
    const agent = window.electronAPI.agent;
    let live = true;
    let received = false;
    const unsubscribe = agent.onChatQueue?.(snapshot => {
      if (!live || snapshot.sessionId !== sid) return;
      received = true;
      reconcileChatQueue(snapshot);
      if (snapshot.failed && active) toast(uiText("ui.ChatInput.queueDispatchFailed"));
    });
    void agent.readChatQueue?.(sid).then(items => {
      if (live && !received) reconcileChatQueue({ sessionId: sid, items });
    }).catch(error => console.warn("[chat] 无法读取待发消息", error));
    return () => { live = false; unsubscribe?.(); };
  }, [sid, active, reconcileChatQueue]);
  const memoryModeRef = useRef<MemoryMode>("record");
  const memoryModeRevisionRef = useRef(0);
  const memoryHydration = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    let cancelled = false;
    const revision = memoryModeRevisionRef.current;
    const off=window.electronAPI.memory?.onChanged?.((_settings,change)=>{
      if(change && change.sessionId === (existingSid ?? initialSid)) { memoryModeRevisionRef.current++;memoryModeRef.current=change.mode; }
    });
    memoryHydration.current = window.electronAPI.memory?.sessionMode(existingSid ?? initialSid).then(mode => {
      if (!cancelled && revision === memoryModeRevisionRef.current) { memoryModeRef.current = mode; }
    }).catch(error => console.warn("[memory] 会话模式读取失败", error)) ?? Promise.resolve();
    return () => { cancelled = true; off?.(); };
  }, [existingSid, initialSid]);

  const emptyArr = useRef<ChatMessage[]>([]);
  const busy = useTabStore(state => state.runningSessions.has(sid));
  const selectTimeline = useMemo(() => busy ? createTimelineSelector(active) : undefined, [sid, busy, active]);
  const rawMsgs = useChatStore(state => {
    const rows = state.messagesBySession[sid];
    return selectTimeline ? selectTimeline(rows) : rows;
  });
  const messages = useMemo(() => mergeContinuationText(rawMsgs ?? emptyArr.current), [rawMsgs]);
  const [modelSwitchNotice, setModelSwitchNotice] = useState<ModelSwitchNotice | null>(null);
  const awaitingModel = useRef<{
    sessionId: string; model: string; provider?: string; target: string;
    originalModel: string; originalProvider?: string; previous?: string;
  } | null>(null);
  useEffect(() => {
    if (!modelSwitchNotice || modelSwitchNotice.error !== undefined) return;
    const timer = window.setTimeout(() => setModelSwitchNotice(null), 2500);
    return () => window.clearTimeout(timer);
  }, [modelSwitchNotice]);
  const migrateModelSwitchNotices = useCallback((from: string, to: string) => {
    if (!from.startsWith("__new_")) return;
    if (awaitingModel.current?.sessionId === from) awaitingModel.current.sessionId = to;
    setModelSwitchNotice(item => item?.sessionId === from ? { ...item, sessionId: to } : item);
  }, []);
  const modelSwitchesByAnchor = useMemo(() => {
    const grouped = new Map<number | undefined, ModelSwitchNotice>();
    if (modelSwitchNotice?.sessionId !== sid) return grouped;
    const notice = modelSwitchNotice;
    const anchor = (messages.find(message => message.id === notice.afterMessageId || (notice.afterMessageId != null && message.continuationDisplayId === notice.afterMessageId))
      ?? [...messages].reverse().find(message => message.timestamp < notice.timestamp))?.id;
    grouped.set(anchor, notice);
    return grouped;
  }, [modelSwitchNotice, sid, messages]);
  const queueItems = chatQueue?.sessionId === sid ? chatQueue.items : EMPTY_QUEUE;
  const pendingQueue = useMemo(() => {
    if (!queueItems.length) return EMPTY_QUEUE;
    const delivered = new Set(messages.map(message => message.details?.queueId));
    return queueItems.filter(item => !delivered.has(item.id));
  }, [messages, queueItems]);
  // 持久错误卡片(3.5):按锚定消息 id 分组,渲染在对应消息行下方
  const emptyErrorsRef = useRef<FlowErrorCard[]>([]);
  const sessionErrors = useChatStore((s) => s.errorsBySession[sid]) || emptyErrorsRef.current;
  const [imageRecovery, setImageRecovery] = useState<({ mode: "retry"; card: FlowErrorCard; candidates: ContextImageEntry[]; currentImageCount: number }) | null>(null);
  const errorsByAnchor = useMemo(() => {
    const m = new Map<number, FlowErrorCard[]>();
    for (const c of sessionErrors) {
      const arr = m.get(c.anchorMsgId);
      if (arr) arr.push(c);
      else m.set(c.anchorMsgId, [c]);
    }
    return m;
  }, [sessionErrors]);

  const [prediction, setPrediction] = useState<{ sid: string; id: string } | undefined>(() => {
    const saved = predictionCache?.current;
    return saved?.text && saved.sid === existingSid ? { sid: saved.sid, id: saved.id } : undefined;
  });
  const [restoringPrediction, setRestoringPrediction] = useState(!!prediction);
  const [_currentRunId, setCurrentRunId] = useState<string | null>(null);
  const currentChatRef = useRef<string | null>(null);
  // sendMessage IPC 尚未返回 chatId 时，停止动作先记在这次发送上；拿到 id 后立即补发 abort。
  // 复用旧提问气泡的发送（编辑/重新生成/重试）打断时保留提问，不走普通新消息的无输出撤回。
  const pendingSendRef = useRef<{ preservePromptOnStop: boolean; continuation?: boolean; sourceMsgId?: number; stopRequested: boolean; abortIssued: boolean; awaitingChatId: boolean; resolvedSessionId?: string; stopSid?: string; stopVersion?: number; generation?: number; ready: Promise<void>; resolveReady: () => void } | null>(null);
  const [turn, setTurn] = useState<TurnState>({ phase: busy ? "running" : "idle" });
  // Event callbacks and a second click may run before React has committed the first.
  const turnRef = useRef(turn);
  const transition = useCallback((next: TurnState) => {
    turnRef.current = next;
    setTurn(next);
  }, []);
  const nextContinuation = useRef<string | undefined>(undefined);
  const lastContinuationModelChange = useRef<string | undefined>(undefined);
  const [dismissedCheckpoint, setDismissedCheckpoint] = useState<{ sessionId: string; id: string }>();
  const stopGeneration = useRef(0);
  const clearContinuation = useCallback(() => {
    stopGeneration.current++;
    nextContinuation.current = undefined;
    transition({ phase: busyRef.current ? "running" : "idle" });
  }, [transition]);
  const previousPanel = useRef({ sid, active });
  useLayoutEffect(() => {
    const previous = previousPanel.current;
    previousPanel.current = { sid, active };
    // Binding the first prompt's temporary id to its Pi session is not navigation.
    if (previous.sid !== sid && !previous.sid.startsWith("__new_")) clearContinuation();
    else if (previous.active && !active && turnRef.current.phase === "interrupted") {
      // A transient hide of the same selected tab is not session navigation.
      if (!tabId || useTabStore.getState().activeTabId !== tabId) clearContinuation();
    }
  }, [sid, active, tabId, clearContinuation]);
  const stoppedRef = useRef(false);
  const busyRef = useRef(false);
  // 打断时间戳:打断后 1.5s 内的 agent:exit 是旧回合残留(abort 触发),
  // 忽略不清 busy——打断瞬间后台通知开的新回合(turn_start 已设 busy)不被误清
  const interruptAtRef = useRef(0);
  // 被打断的回合是否还没退场（exit 未到）：未退场时到达的 turn_start 一律是它的残留——
  // 不能让界面被打回 busy（SDK 在回合内每个工具批次/续跑都会 emit turn_start）
  const abortedRunPendingRef = useRef(false);
  // 会话消息加载中(打开已有会话的磁盘读取+解析耗时):显示加载提示,避免空态跳变
  const [sessionLoading, setSessionLoading] = useState(!!existingSid);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [historyRetry, setHistoryRetry] = useState(0);
  // 缓存恢复的使用率暂存:消息加载完成后再应用(避免加载期间输入卡片显示旧进度误导)
  const pendingCtxRef = useRef<number | null>(null);
  // Run boundaries and high-frequency signals guard different parts of snapshot recovery.
  const runStatusRevisionRef = useRef(0);
  const statusRevisionRef = useRef(0);
  const askStatusRevisionRef = useRef(0);
  // 当前输出段块(assistant 消息)id:Pi 每条输出段消息有独立 message_start/update/end
  // 生命周期(磁盘逐条落盘);块 piTs = 消息对象创建时间戳,通知按 ts 插到块之间
  // → UI 顺序 = jsonl 顺序(不依赖广播到达顺序)
  // 新消息气泡:用户滚离底部时显示(常驻)——busy 中=圆圈箭头图标;输出结束=「新消息」胶囊带箭头;
  // 点击回底或手动滚回底部消失
  const [showNewMsg, setShowNewMsg] = useState(false); // 输出结束且不在底部的"新消息"状态
  const showNewMsgRef = useRef(false); // 与 state 同步(handleScroll 空依赖闭包读 ref)
  const [highlightMsgId, highlightQuestion] = useHistoryHighlight<number>(sid);
  const [awayFromBottom, setAwayFromBottom] = useState(false); // 用户是否离开底部(渲染驱动)
  const awayFromBottomRef = useRef(false); // 跨阈值去重(滚动高频时只在边界变化时 setState)
  // 回到底部气泡三态:idle 静止(圆形箭头) / running 运动中(思考或执行,引力波) / unread 新消息(胶囊)
  const bubbleState = newMsgBubbleState(showNewMsg, busy);
  const [bubbleHovered, setBubbleHovered] = useState(false);
  const bubbleArrowRef = useRef<HTMLSpanElement | null>(null);
  const bubbleFloatRef = useRef<Animation | null>(null);
  const bubbleRef = useRef<HTMLButtonElement | null>(null);
  // 气泡是否挂载:离开底部时弹入,回底后播完 180ms 缩回再卸载(不再硬切消失)
  const [bubblePresent, setBubblePresent] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const liteMotion = useSettingsStore(state => state.performanceProfile.tier === "lite");
  // 引力波的上下微浮(±2px):只在运动中且未悬停时循环;离开运动态或悬停时从当前偏移缓出回中,
  // 所以不能用 CSS animation 硬撤——由 WAAPI 接管。先读当前偏移再取消旧动画。
  useEffect(() => {
    const prev = bubbleFloatRef.current;
    bubbleFloatRef.current = null;
    const el = bubbleArrowRef.current;
    if (!awayFromBottom) {
      prev?.cancel();
      // 按钮随回底卸载时指针离开事件不会再发,悬停状态要在这里复位,否则下次浮现时微浮被误判为悬停
      if (bubbleHovered) setBubbleHovered(false);
      return;
    }
    if (!el || !active || reducedMotion || liteMotion || !motionAllowed(el)) { prev?.cancel(); return; }
    const m = motionTiming(el);
    const matrix = getComputedStyle(el).transform;
    const y = matrix && matrix !== "none" ? new DOMMatrixReadOnly(matrix).m42 : 0;
    prev?.cancel();
    if (!(bubbleState === "running" && !bubbleHovered)) {
      if (Math.abs(y) > 0.05) {
        bubbleFloatRef.current = el.animate(
          [{ transform: `translateY(${y}px)` }, { transform: "translateY(0px)" }],
          { duration: m.spatialFast.duration, easing: m.spatialFast.easing },
        );
      }
      return;
    }
    const ease = m.effectsDefault.easing;
    const loop = () => {
      // motion-allow: continuous loop（运动中 2px 慢速微浮）
      bubbleFloatRef.current = el.animate([
        { transform: "translateY(0px)", easing: ease },
        { transform: "translateY(-2px)", offset: 0.25, easing: ease },
        { transform: "translateY(0px)", offset: 0.5, easing: ease },
        { transform: "translateY(2px)", offset: 0.75, easing: ease },
        { transform: "translateY(0px)" },
      ], { duration: 3200, iterations: Infinity });
    };
    if (Math.abs(y) > 0.05) {
      // 刚从悬停/退出态回来时箭头不在中位,先归中再起循环,避免 2px 的跳变
      const align = el.animate(
        [{ transform: `translateY(${y}px)` }, { transform: "translateY(0px)" }],
        { duration: m.spatialFast.duration, easing: m.spatialFast.easing },
      );
      bubbleFloatRef.current = align;
      align.finished.then(() => { if (bubbleFloatRef.current === align) loop(); }, () => {});
    } else {
      loop();
    }
  }, [active, awayFromBottom, bubblePresent, bubbleState, bubbleHovered, reducedMotion, liteMotion]);
  useEffect(() => () => {
    bubbleFloatRef.current?.cancel();
    bubbleFloatRef.current = null;
  }, []);

  // 出现 / 收起:离开底部 → 从输入卡片后面弹出;回底 → 180ms 缩回卡片再卸载。
  // 位移用独立的 translate / scale 属性,不碰按钮的 transform(translateX(-50%) 居中与 :active 按压)。
  useLayoutEffect(() => {
    if (awayFromBottom) {
      if (!bubblePresent) { setBubblePresent(true); return; }
      const el = bubbleRef.current;
      if (!el || !motionAllowed(el)) return;
      const m = motionTiming(el);
      // 静止时气泡底边在卡片上方 12px;再下沉 12 + 卡片在底部悬浮区内的偏移 + 气泡高 + 4,整颗藏到卡片后面
      const wrap = composerDockRef.current;
      const card = wrap?.querySelector<HTMLElement>(".input-card");
      const delta = wrap && card ? Math.max(0, card.getBoundingClientRect().top - wrap.getBoundingClientRect().top) : 0;
      const from = newMsgBubbleEmergeOffset(el.offsetHeight, delta);
      el.animate([
        { translate: `0 ${from}px`, scale: "0.86" },
        { translate: "0 0", scale: "1" },
      ], { duration: m.spatialFast.duration, easing: m.spatialFast.easing });
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: m.effectsFast.duration, easing: m.effectsFast.easing });
      return;
    }
    if (!bubblePresent) return;
    const el = bubbleRef.current;
    if (!el || !motionAllowed(el)) { setBubblePresent(false); return; }
    const m = motionTiming(el);
    const exit = el.animate([
      { translate: "0 0", scale: "1", opacity: 1 },
      { translate: "0 14px", scale: "0.92", opacity: 0 },
    ], { duration: m.exit.duration, easing: m.exit.easing, fill: "forwards" });
    let done = false;
    exit.finished.then(() => { if (!done) setBubblePresent(false); }, () => { /* 被再次离开底部打断 */ });
    return () => { done = true; exit.cancel(); };
  }, [awayFromBottom, bubblePresent]);

  const imgInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const [attaches, setAttaches] = useState<AttachItem[]>([]);
  const [uploading, setUploading] = useState(0);
  const [hasDraft, setHasDraft] = useState(false);

  // 点附件缩略图看原图：与聊天文件链接、文件树图片共用同一个查看器（状态在 viewer-store，查看器挂在 ProjectPage）
  const openViewer = useCallback((src: string, name: string, source?: HTMLElement) => useViewerStore.getState().openImage(src, name, source), []);
  const [sentAttachment, setSentAttachment] = useState<{ file: AttachItem; sid: string }>();
  const openSentAttachment = useCallback((file: AttachItem) => setSentAttachment({ file, sid }), [sid]);
  // 权限模式:新会话默认取全局持久化值(输入条切换即更新全局——用户不需要每次重选);
  // 只读一次作初始值,不订阅全局变化(会话内以手动切换为准)
  const globalPermissionMode = useSettingsStore((s) => s.chatPermissionMode);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(isMlinChat ? "readonly" : (globalPermissionMode || "standard"));
  const checkpoint = useInterruptedTask(projectPath, sid, active && !isMlinChat && !!projectId && !busy && permissionMode !== "readonly");
  const recoverableCheckpoint = dismissedCheckpoint?.sessionId === sid && dismissedCheckpoint.id === checkpoint?.id
    ? undefined : checkpoint?.id;
  const resumingTurnId = turn.phase === "resuming" && turn.sessionId === sid ? turn.turnId : undefined;
  const phase = busy ? (turn.phase === "resuming" ? "resuming" : "running")
    : active && ((turn.phase === "interrupted" && turn.sessionId === sid) || recoverableCheckpoint) ? "interrupted" : "idle";
  // 权限模式「已恢复」标记：读会话缓存是异步的，而初始值来自异步加载的全局设置——
  // 两者都未就绪时初始值会落到 fallback "standard"，若不拦一道，写缓存 effect 会把这个
  // 未就绪的值覆盖到磁盘（磁盘上的 full 被抹掉，重启后永远回 standard）
  const permissionHydratedRef = useRef(false);
  const permissionChangePendingRef = useRef<Promise<void> | null>(null);
  const sandboxDraftTokenRef = useRef<string | null>(null);
  const sessionHydrationRef = useRef<Promise<void>>(Promise.resolve());
  // 本会话是否有独立的持久化权限值（来自缓存恢复）——有则不跟随全局默认：
  // 新建会话无缓存，首帧读到的全局值可能还是 store 默认 standard，等真实值到达再同步
  const sessionPermissionOwnedRef = useRef(false);
  // 权限模式最新值（订阅回调里引用 state 会拿到挂载时的旧闭包，用 ref 取最新）
  const permissionModeRef = useRef(permissionMode);
  useEffect(() => { permissionModeRef.current = permissionMode; }, [permissionMode]);
  // 新会话首条消息窗口期：已发送、onChatSession 尚未回绑真实 sid。期间主进程广播已用真实 sid，
  // 而 sidRef 还是 __new_xxx——ask 等按会话过滤的订阅在此窗口放行，避免提问卡片丢失
  const pendingFirstTurnRef = useRef(false);
  const sandboxSessionStatusRef = useRef<ActiveSandboxPreparation | null>(null);
  const defaultProvider = useSettingsStore((s) => s.apiProviders?.current ?? undefined);
  const storeModel = useSettingsStore((s) => s.model);
  // 全局聊天思考等级:仅作为新会话的初始默认(方案 B,聊天下拉可临时改)
  const globalThinkingLevel = useSettingsStore((s) => s.chatThinkingLevel);
  const [thinkingLevel, setThinkingLevel] = useState(globalThinkingLevel || "medium");
  // 用户是否手动切过思考等级:手动切过后不再跟随全局变化(方案 B)
  const userChangedThinkingRef = useRef(false);
  // 用户选的等级(用于与模型实际生效值比对——不一致说明被模型能力裁剪)
  const desiredThinkingRef = useRef<string | null>(null);
  const thinkingSelectionVersion = useRef(0);
  // 当前等级(订阅回调在 [] 依赖的 effect 里,闭包拿不到最新值,用 ref 读)
  const thinkingLevelRef = useRef(thinkingLevel);
  useEffect(() => { thinkingLevelRef.current = thinkingLevel; }, [thinkingLevel]);
  // 被裁剪后实际生效的等级(与所选不同时才显示提示)
  const [cappedThinkingLevel, setCappedThinkingLevel] = useState<string | null>(null);
  // 当前模型支持的思考等级(聊天页下拉只展示这些档位;未收到广播前显示全部)
  const [thinkingLevels, setThinkingLevels] = useState<string[] | null>(null);
  // 支持档位的 ref 镜像(applyLevel 在 effect 里用,闭包拿不到最新值)
  const thinkingLevelsRef = useRef<string[] | null>(null);
  useEffect(() => { thinkingLevelsRef.current = thinkingLevels; }, [thinkingLevels]);
  // 新会话创建前用户选过的等级(sid 为空时写不进缓存,等 chat-session 回来补写)
  const pendingThinkingLevelRef = useRef<string | null>(null);
  // 手动切换时所在的会话 id:null = 会话创建前的选择(属"即将创建的新会话",不被新会话重置覆盖)
  const manualThinkingSidRef = useRef<string | null>(null);
  // 首条消息发送:输入卡片从居中平滑下移到底部(FLIP + WAAPI)。
  // Measure the input card itself: the draft-only mode row disappears in this layout change.
  const beforeInputTop = useRef<number | null>(null);
  const startCardLeave = useCallback(() => {
    const card = inputWrapRef.current?.querySelector<HTMLElement>(".input-card");
    if (card) beforeInputTop.current = card.getBoundingClientRect().top;
  }, []);

  // FLIP 反位移在 useLayoutEffect 设置(DOM 更新后、浏览器绘制前同步执行):
  // 轮询/rAF 晚 1 帧——新位置已绘制,首帧闪回起点造成"抖动一下"
  useLayoutEffect(() => {
    if (beforeInputTop.current === null) return;
    const firstTop = beforeInputTop.current;
    beforeInputTop.current = null;
    const el = inputWrapRef.current;
    const card = el?.querySelector<HTMLElement>(".input-card");
    if (!el || !card || !motionAllowed(el)) return;
    const dy = firstTop - card.getBoundingClientRect().top;
    if (Math.abs(dy) < 1) return;
    el.animate([{ translate: `0px ${dy}px` }, { translate: "0px 0px" }], motionTiming(el).spring);
  });

  // 可选内容容器清单:与 index.css 的 user-select:text 白名单一致,新增内容型区域两边同步。
  // 两处使用:Ctrl+A 全选目标判定 + mousedown 记忆更新
  const CONTENT_SELECTOR = ".msg-bubble-user, .msg-bubble-agent, .msg-bubble-system, .msg-process-stack, .diff-view, .shell-output, .subagent-output, .log-overlay-output, .selectable";
  // 上次全选/点击的内容容器:点击空白处取消全选时 selection 被完全清空(无锚点),
  // 二次 Ctrl+A 无法判定目标——回退到记忆的容器,无需再点击一次容器才恢复
  const lastContainerRef = useRef<Element | null>(null);

  // Ctrl+A:焦点(最近点击/选择锚点)落在任意可选内容容器内时只全选该容器;
  // 锚点被点击空白清空时回退到 lastContainerRef;空白/UI 区域禁止全选页面;
  // 输入框/文本域保持编辑语义(全选输入内容)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "a") return;
      // 输入区编辑语义:焦点在可编辑元素内 → 放行默认(全选输入内容)
      const active = document.activeElement;
      if (active && (active.tagName === "TEXTAREA" || active.tagName === "INPUT" || (active as HTMLElement).isContentEditable)) return;
      // 非输入区:一律阻止页面全选(空白区域 selection 为空,必须提前 preventDefault)
      e.preventDefault();
      const sel = window.getSelection();
      let container: Element | null = null;
      if (sel && sel.rangeCount > 0 && sel.anchorNode) {
        const anchor = sel.anchorNode;
        const el = anchor.nodeType === Node.TEXT_NODE ? anchor.parentElement : (anchor as Element);
        container = el?.closest(CONTENT_SELECTOR) || null;
      }
      if (!container) container = lastContainerRef.current; // 锚点被清空 → 回退记忆容器
      if (!container) return; // 空白/UI 区域:不执行选择
      lastContainerRef.current = container;
      const range = document.createRange();
      range.selectNodeContents(container);
      sel?.removeAllRanges();
      sel?.addRange(range);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  // mousedown 捕获阶段:清除残留选择锚点,保证拖选从本次点击位置开始。Ctrl+A 编程式
  // 全选后,浏览器点击清除只把选择折叠为 collapsed(anchorNode 残留指向旧文本),下一次
  // 拖选从旧锚点扩展而非点击处新建——表现为必须先点击一次才能选;捕获阶段先于浏览器
  // 默认行为(建立新锚点),清除后由默认行为重建干净起点。同时更新 lastContainerRef。
  // 编辑区(输入框/文本域/可编辑元素)的 selection 由编辑器管理,不干预
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t) return;
      const container = t.closest(CONTENT_SELECTOR);
      if (container) lastContainerRef.current = container;
      // 右键菜单需要读取用户刚选中的文字，macOS 上也支持 Ctrl + 单击。
      if (e.button !== 0 || e.ctrlKey) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      if (t.closest(".chat-input, textarea, input, [contenteditable]")) return;
      sel.removeAllRanges();
    };
    document.addEventListener("mousedown", handler, true);
    return () => document.removeEventListener("mousedown", handler, true);
  }, []);

  type ModelChoice = { model: string; provider?: string };
  const [selection, setSelection] = useState<ModelChoice>();
  const choiceRef = useRef<ModelChoice | undefined>(undefined);
  const sessionModelOwnedRef = useRef(false);
  const sessionThinkingOwnedRef = useRef(false);
  const pendingModel = useRef<Promise<boolean | undefined> | undefined>(undefined);
  const providerId = selection?.provider ?? defaultProvider;
  const chatModel = selection?.model ?? storeModel;
  const bindChoice = useCallback((choice: ModelChoice) => {
    choiceRef.current = choice;
    sessionModelOwnedRef.current = true;
    setSelection(choice);
  }, []);

  // 主进程验证并保存完整组合。切换失败时界面继续显示原绑定。
  const handleModelChange = useCallback(async (model: string, provider?: string, label = model, previousLabel?: string) => {
    const sessionId = sidRef.current;
    if (pendingModel.current) return;
    const change = window.electronAPI.agent.setModel(sessionId, model, provider).then(() => {
      if (sidRef.current !== sessionId) return;
      bindChoice({ model, provider });
      // Saving a preference does not change an in-flight request. Keep the last
      // effective source across multiple selections before the next response.
      const pending = awaitingModel.current?.sessionId === sessionId ? awaitingModel.current : null;
      const originalModel = pending?.originalModel ?? chatModel;
      const originalProvider = pending ? pending.originalProvider : providerId;
      const nextProvider = provider ?? providerId;
      awaitingModel.current = originalModel === model && originalProvider === nextProvider ? null : {
        sessionId, model, provider: nextProvider, target: label, originalModel, originalProvider,
        previous: pending ? pending.previous : previousLabel,
      };
      setModelSwitchNotice(null);
      return true;
    }, (error: unknown) => {
      if (sidRef.current !== sessionId) return;
      setModelSwitchNotice({
        sessionId, target: label, timestamp: Date.now(),
        afterMessageId: useChatStore.getState().messagesBySession[sessionId]?.at(-1)?.id,
        error: (error instanceof Error ? error.message : String(error))
          .replace(/^Error invoking remote method 'agent:setModel': (?:Error: )?/, ""),
      });
      return false;
    });
    pendingModel.current = change;
    try { await change; } finally { pendingModel.current = undefined; }
  }, [bindChoice, chatModel, providerId]);

  /** 进入完全访问前仍需确认。旧只读默认值只能在设置页主动更改，切换单个会话不能顺带放宽其他会话。 */
  const handlePermissionModeChange = useCallback(async (mode: PermissionMode) => {
    if (isMlinChat || mode === permissionMode || permissionChangePendingRef.current) return;
    if (mode === "full" && permissionMode !== "full") {
      const ok = await confirmFullAccess();
      if (!ok) return;
    }
    if (window.electronAPI.platform !== "win32") {
      permissionModeRef.current = mode;
      setPermissionMode(mode);
      const settings = useSettingsStore.getState();
      if (settings.chatPermissionMode !== "readonly") settings.setChatPermissionMode(mode);
      return;
    }
    if (permissionChangePendingRef.current || mode === permissionModeRef.current) return;
    let finish!: () => void;
    permissionChangePendingRef.current = new Promise<void>(resolve => { finish = resolve; });
    const statusSid = sidRef.current;
    let currentStatusSid = statusSid;
    let sessionChanged = false;
    let targetSid = statusSid;
    useStatusStore.getState().pushSignal(statusSid, "sandbox-mode-change", uiText("ui.ChatPanel.switchingPermission"));
    try {
      const pending = pendingSendRef.current;
      if (pending?.awaitingChatId) await pending.ready;
      targetSid = pending?.resolvedSessionId ?? statusSid;
      if (targetSid && targetSid !== currentStatusSid) {
        useStatusStore.getState().popSignal(currentStatusSid, "sandbox-mode-change");
        currentStatusSid = targetSid;
        useStatusStore.getState().pushSignal(currentStatusSid, "sandbox-mode-change", uiText("ui.ChatPanel.switchingPermission"));
      }
      if (mode !== "standard" && tabId && sandboxDraftTokenRef.current) {
        await window.electronAPI.agent.cancelSandboxDraft(tabId, sandboxDraftTokenRef.current);
      }
      if (sidRef.current !== statusSid && sidRef.current !== targetSid) return;
      if (targetSid && !targetSid.startsWith("__new_")) {
        await window.electronAPI.sessionCache.write(targetSid, { permissionMode: mode });
        sessionChanged = true;
        if (sidRef.current === statusSid || sidRef.current === targetSid) sessionPermissionOwnedRef.current = true;
      }
      if (useSettingsStore.getState().chatPermissionMode !== "readonly") {
        await window.electronAPI.settings.set("chatPermissionMode", mode);
        useSettingsStore.setState({ chatPermissionMode: mode });
      }
      if (sidRef.current !== statusSid && sidRef.current !== targetSid) return;
      permissionModeRef.current = mode;
      setPermissionMode(mode);
    } catch (error) {
      const committed = !sessionChanged && targetSid && !targetSid.startsWith("__new_") &&
        (await window.electronAPI.sessionCache.read(targetSid).catch(() => null))?.permissionMode === mode;
      if (committed && (sidRef.current === statusSid || sidRef.current === targetSid)) {
        sessionPermissionOwnedRef.current = true;
        permissionModeRef.current = mode;
        setPermissionMode(mode);
      }
      if (sessionChanged && (sidRef.current === statusSid || sidRef.current === currentStatusSid)) {
        permissionModeRef.current = mode;
        setPermissionMode(mode);
      }
      toast(uiText(committed ? "ui.ChatPanel.sandboxPreparationFailed" : sessionChanged ? "ui.ChatPanel.defaultPermissionSaveFailed" : "ui.ChatPanel.permissionSwitchFailed", { v0: error instanceof Error ? error.message : String(error) }));
    } finally {
      useStatusStore.getState().popSignal(currentStatusSid, "sandbox-mode-change");
      permissionChangePendingRef.current = null;
      finish();
    }
  }, [isMlinChat, permissionMode, tabId]);
  const [showStats, setShowStats] = useState(false);
  /** 按当前模型支持档位自适应后落到界面（避免选中值不在选项里 → 显示英文原名） */
  /** 按模型支持档位自适应后落到界面（避免选中值不在选项里 → 显示英文原名）。
   *  list 可显式传入本次查询到的档位——不传时用 thinkingLevelsRef（它滞后一帧：
   *  查询刚回来时 ref 还是旧值，必须显式传，否则页面加载时自适应不生效）。 */
  const applyLevel = useCallback((level: string, list?: string[] | null) => {
    const adapted = resolveThinkingLevel(level, list !== undefined ? list : thinkingLevelsRef.current);
    setCappedThinkingLevel(adapted === level ? null : adapted);
    setThinkingLevel(adapted);
  }, []);

  const handleThinkingLevelChange = useCallback((level: string) => {
    thinkingSelectionVersion.current++;
    sessionThinkingOwnedRef.current = true;
    userChangedThinkingRef.current = true;
    manualThinkingSidRef.current = sidRef.current;
    desiredThinkingRef.current = level;
    // 持久化到会话缓存——改即写（真实会话）；新会话的真实 id 还没创建（当前是 __new_ 临时 id，
    // 写进去不会迁移到真实会话），先暂存，等 chat-session 回来补写到真实会话
    if (sidRef.current && !sidRef.current.startsWith("__new_")) {
      window.electronAPI.sessionCache.write(sidRef.current, { thinkingLevel: level }).catch(() => {});
    } else {
      pendingThinkingLevelRef.current = level;
    }
    applyLevel(level);
    // 等级随发送应用(sendMessage 带 thinkingLevel,主进程 resume 分支应用)——不再立即 IPC,
    // 避免"切等级 IPC 与发送 IPC 并发"的 SDK 竞态窗口
  }, [applyLevel]);

  // 加固(启动竞态):store 异步加载完成前,新会话可能拿到默认 medium。
  // 全局值变化且用户未在本会话选过时,同步本地值(并按模型能力自适应);选过则不再跟随。
  useEffect(() => {
    if (!globalThinkingLevel) return;
    if (userChangedThinkingRef.current) return;
    applyLevel(globalThinkingLevel);
  }, [globalThinkingLevel, applyLevel]);

  const containerRef = useRef<HTMLDivElement>(null);

  /** 输入框变化处理：检测开头 / 触发命令面板（仅在输入框纯命令上下文下，不影响代码片段） */
  const autoScrollRef = useRef(true);
  // 最新回合输出块 id:thinking/tool 块归入目标(不做文本 diff,流式临时内容)
  const latestAiIdRef = useRef(0);
  // 本窗口发出去的用户气泡,按发送顺序排队(带点击时刻,供认领规则做时间窗判定与超时清理)。
  // 不能按 timestamp 精确配对:本地气泡时间戳是点击时刻,条目时间戳由 SDK 收到 prompt 时生成(两者不等);
  // 但两者差一个 IPC + 预处理抖动(同量级),而「本窗口每次发送必然先建/复用一个气泡」是确定性锚点
  // ——两者合用见 chat-utils.claimEntryBubble(只有队列里的气泡有资格被认领:系统通知/远端消息插入的
  // 气泡不在队列里,抢不走 id)。
  const pendingUserBubbleRef = useRef<PendingUserBubble[]>([]);
  // steer 打断标记
  const steeringRef = useRef(false);
  const [workspaceDraft,setWorkspaceDraft]=useState<{scope:string;choice:WorkspaceChoice}>();
  const workspaceDraftScope=JSON.stringify([projectId,tabId,initialSid]);
  const workspaceChoice:WorkspaceChoice=workspaceDraft?.scope===workspaceDraftScope?workspaceDraft.choice:{kind:"local"};
  const [preparingWorkspace,setPreparingWorkspace]=useState(false);
  const workspacePreparing=useRef(false);
  const workspaceRequest=useRef<{scope:string;signature:string;id:string}|undefined>(undefined);
  const workspaceScope=useRef(workspaceDraftScope); workspaceScope.current=workspaceDraftScope;
  const preparedWorkspace=useRef<{scope:string;signature:string;key:string}|undefined>(undefined);
  const sidRef = useRef<string>(initialSid);
  // 会话 id 的实时镜像：onStream / onChatSession 的订阅 effect 依赖数组是 []（只订阅一次），
  // 闭包里的 existingSid 会永久停在首次渲染的值。面板「挂载后才拿到 sessionId」时（新建项目流程：
  // 消息由弹窗发送，本面板没有 sendMessage 结果可绑 currentChatRef），门卫若读闭包值就会把
  // 属于它的流事件全部丢弃 → 聊天区永久空白。故门卫一律读这个 ref。
  const existingSidRef = useRef<string | undefined>(existingSid);
  useEffect(() => { existingSidRef.current = existingSid; }, [existingSid]);
  // 当前会话的 pending ask（Mint 提问卡片，聊天区内嵌）
  const pendingAsk = useAskStore((s) => Object.values(s.asks).find((a) => a.sessionId === sid)) || null;
  // 按会话读压缩状态(须在 sidRef 声明后——useStatusStore selector 渲染期执行)
  const compacting = useStatusStore((s) => s.bySession[sidRef.current]?.compacting ?? false);
  const statusSignals = useStatusStore((s) => s.bySession[sidRef.current]?.signals);

  // 防御性兜底:临时 sid → 真实 sessionId 的常规迁移已由 onChatSession(698 行)同步完成,
  // 此处仅防 prop 直变(existingSid 从 undefined 一步到位)的遗漏场景,正常路径恒不命中
  useEffect(() => {
    if (existingSid && sidRef.current !== existingSid) {
      // 新建会话：临时 key → 真实 sessionId，迁移已存入的消息
      const oldKey = sidRef.current;
      const newKey = existingSid;
      sidRef.current = newKey;
      setSid(newKey);
      // 直接迁移（同一个 microtask 内完成，早于下一次渲染）
      const store = useChatStore.getState();
      const oldMsgs = store.messagesBySession[oldKey];
      if (oldMsgs && oldMsgs.length > 0) {
        useChatStore.setState((s) => {
          const next = { ...s.messagesBySession };
          next[newKey] = [...(next[newKey] || []), ...oldMsgs];
          delete next[oldKey];
          const nextId = { ...s.msgIdBySession };
          const maxId = oldMsgs.reduce((max: number, m: { id: number }) => Math.max(max, m.id), 0);
          nextId[newKey] = Math.max(nextId[newKey] || 0, maxId);
          delete nextId[oldKey];
          return { messagesBySession: next, msgIdBySession: nextId };
        });
      }
      usePinStore.getState().migrateSession(oldKey, newKey);
      migrateModelSwitchNotices(oldKey, newKey);
    }
  }, [existingSid, migrateModelSwitchNotices]);
  const setBusy = (v: boolean) => {
    busyRef.current = v;
    const state = turnRef.current;
    // Busy snapshots and SDK run notifications describe activity, not user intent.
    // Keep the acknowledged interruption (including its anchor) across a busy/idle
    // round trip. Only a real user message, navigation or resume consumes it.
    if (v && state.phase === "idle") transition({ phase: "running" });
    if (!v && (state.phase === "running" || state.phase === "resuming")) {
      nextContinuation.current = undefined;
      transition({ phase: "idle" });
    }
    useTabStore.getState().setSessionRunning(sidRef.current, v);
  };

  // A completion is a notification, not a navigation command. Do not show stale
  // completions when switching sessions or a run produced no assistant text.
  const prevBusyRef = useRef({ sid, busy: false });
  useEffect(() => {
    const previous = prevBusyRef.current;
    if (previous.sid === sid && previous.busy && !busy && awayFromBottomRef.current) {
      let hasReply = false;
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i]!;
        if (msg.role === "user" && !msg.customType) break;
        if (msg.role === "ai" && !msg.customType && (msg.text?.trim() || msg.entries?.some(e => e.kind === "text" && e.text?.trim()))) { hasReply = true; break; }
      }
      if (hasReply) { showNewMsgRef.current = true; setShowNewMsg(true); }
    }
    prevBusyRef.current = {sid,busy};
  }, [busy,sid,messages]);

  const hasMessages = messages.length > 0 || pendingQueue.length > 0;
  // 输入区参与垂直布局，滚动视口始终在真实输入区上方结束。
  const composerDockRef = useRef<HTMLDivElement>(null);
  const syncTailButton = useCallback(() => {
    const el = containerRef.current;
    if (!el || !el.clientHeight) return;
    const visible = hasMessages && showTailButton(el, awayFromBottomRef.current);
    if (visible === awayFromBottomRef.current) return;
    awayFromBottomRef.current = visible;
    setAwayFromBottom(visible);
  }, [hasMessages]);
  const lastUserInputRef = useRef(-Infinity);
  const pointerDownRef = useRef(false);
  const pendingJumpRef = useRef<number | null>(null);
  const readingAnchorRef = useRef<ReadingAnchor | null>(null);
  const acknowledgeTail = useCallback(() => {
    readingAnchorRef.current = null;
    if (awayFromBottomRef.current) { awayFromBottomRef.current = false; setAwayFromBottom(false); }
    if (showNewMsgRef.current) { showNewMsgRef.current = false; setShowNewMsg(false); }
  }, []);
  const tailMotion = useMemo(() => createChatTailMotion({
    frame: cb => requestAnimationFrame(cb), cancel: id => cancelAnimationFrame(id),
    read: () => {
      const el = containerRef.current;
      if (!el || !el.clientHeight || !autoScrollRef.current || pointerDownRef.current) return null;
      return {top:el.scrollTop,end:Math.max(0,el.scrollHeight-el.clientHeight),reduced:!motionAllowed(el)};
    },
    write: top => containerRef.current?.scrollTo({top,behavior:"instant"}),
    reached: acknowledgeTail,
  }),[acknowledgeTail]);
  const detachReader = useCallback((inspecting = false) => {
    autoScrollRef.current = false; tailMotion.cancel();
    syncTailButton();
    const el = containerRef.current;
    readingAnchorRef.current = el ? captureReadingAnchor(el, inspecting) : null;
  }, [tailMotion,syncTailButton]);
  const refreshTail = useCallback(() => {
    if (autoScrollRef.current) { if (!pointerDownRef.current) tailMotion.request(); return; }
    syncTailButton();
    const anchor=readingAnchorRef.current, el=containerRef.current;
    if (!el || !anchor || pointerDownRef.current || pendingJumpRef.current!==null || Date.now()-lastUserInputRef.current<150) return;
    restoreReadingAnchor(el, anchor);
  }, [tailMotion,syncTailButton]);
  const handleScroll = useCallback(() => {
    if (!pointerDownRef.current && Date.now()-lastUserInputRef.current>500) {
      if (!autoScrollRef.current) syncTailButton();
      return;
    }
    const el=containerRef.current; if(!el)return;
    if (el.scrollHeight-el.scrollTop-el.clientHeight<=CHAT_FOLLOW_THRESHOLD_PX) {
      autoScrollRef.current=true; acknowledgeTail();
    } else detachReader();
  }, [acknowledgeTail,detachReader,syncTailButton]);
  const readerInput = useCallback((detach:boolean) => {
    pendingJumpRef.current=null;
    lastUserInputRef.current=Date.now();
    // Only interrupt an active animation on intent. Otherwise wait for actual scrolling.
    if (detach && hasMessages && tailMotion.moving) detachReader();
  },[detachReader,hasMessages,tailMotion]);
  useLayoutEffect(() => {
    if (!hasMessages) {
      autoScrollRef.current = true;
      pendingJumpRef.current = null;
      acknowledgeTail();
    }
  }, [hasMessages, acknowledgeTail]);
  useEffect(()=>{
    const release=()=>{
      if(!pointerDownRef.current)return;
      pointerDownRef.current=false;
      if(autoScrollRef.current)tailMotion.request();
    };
    window.addEventListener("pointerup",release);window.addEventListener("pointercancel",release);
    window.addEventListener("blur",release);
    return ()=>{window.removeEventListener("pointerup",release);window.removeEventListener("pointercancel",release);
      window.removeEventListener("blur",release);tailMotion.cancel();pointerDownRef.current=false;readingAnchorRef.current=null;};
  },[tailMotion]);
  // 消息列表虚拟化：只渲染可视区 ± overscan 的消息，长对话时 DOM 从数千节点降到 ~30
  // HMR 防御：容器元素用 state 驱动（而非 ref）——DOM 重建时 ref 回调触发 setState，
  // 强制重渲染让 virtualizer 的 _willUpdate 检测到 scrollElement 变化并重新绑定 observer
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const attachScrollRef = useCallback((el: HTMLDivElement | null) => {
    containerRef.current = el;
    setScrollEl(el);
  }, []);
  const runwayRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const tailRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!scrollEl) return;
    let lastWidth = -1;
    const measureScrollbar = () => {
      const width = scrollEl.offsetWidth - scrollEl.clientWidth;
      if (width === lastWidth) return;
      lastWidth = width;
      scrollEl.style.setProperty("--chat-scrollbar-width", `${width}px`);
    };
    measureScrollbar();
    const observer = new ResizeObserver(measureScrollbar);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [scrollEl]);
  // 流式渲染只落在正在增长的最后一条 AI 消息；头像由整轮执行状态独立控制。
  //  - 末尾是用户真实输入时返回 -1：新一轮还没有输出，不能把上一轮当成正在增长
  //    （否则上一轮的思考块会被自动展开、正文走流式渲染器）。steer 插话也落在这条上——发送处已重置
  //    输出段 id，下一帧会建新消息，窗口期只是短暂没有行处于流式态
  // 回合中插到末尾的系统通知行跳过继续向前找（它们不承载内容）
  const streamIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m) continue;
      if (m.role === "ai") return i;
      if (m.role === "user" && !m.customType) return -1;
    }
    return -1;
  }, [messages]);
  const toggleProcess = useProcessDisclosure(state => state.toggle);
  const executionBusy = busy || stoppedRef.current;
  const selectPresentation = useMemo(createPresentationSelector, [sid]);
  const { turnTimings, turnPresentations, finalAnswerEntries, failedVisibleEntries, deliveries } = useMemo(() => selectPresentation(messages, executionBusy, resumingTurnId), [selectPresentation, messages, executionBusy, resumingTurnId]);
  // A cancelled/failed run stops its identity clock before the busy flag settles.
  const activeTurnFirst = useMemo(() => busy ? Array.from(turnTimings.values()).find(timing => timing.active)?.first : undefined, [busy, turnTimings]);
  const fileChanges = useTurnFileChanges(projectPath, sid, active);
  const fileChangeCards = useMemo(() => turnFileChangeRows(messages, turnPresentations, fileChanges), [messages, turnPresentations, fileChanges]);
  const legacyFinals = useMemo(() => workView ? legacyWorkFinals(messages,executionBusy) : undefined,[workView,messages,executionBusy]);
  const askResults = useMemo(() => workView ? workAskResults(messages) : undefined,[workView,messages]);
  const workHistory = useMemo(() => workView ? workTurnStatus(messages,turnTimings,finalAnswerEntries,legacyFinals) : undefined,
    [workView,messages,turnTimings,finalAnswerEntries,legacyFinals]);
  const hasLiveReply = busy && hasStreamingText(messages[streamIndex]);
  const workShellTasks = useDelegationStore(state => workView ? state.shellTasks : undefined);
  const workHumanActions = useMemo(() => workShellTasks?.length ? activeWorkHumanActions(messages,workShellTasks,sid) : undefined,
    [messages,workShellTasks,sid]);
  const runningSlices = useMemo(() => {
    // P1 阶段 Mlin 展示白名单彻底剥离技术执行切片，不挂载 RunningAssistantContent / ExecutionProcess。
    if (isMlinChat) return new Map<number, RunningProcessSlice[]>();
    return buildRunningProcessSlices(messages, turnPresentations);
  }, [messages, turnPresentations, isMlinChat]);
  // Supplemental cards retain their source row when its live disclosure moves to the tail.
  const [delegations, setDelegations] = useState<Record<string, DelegationUiState>>({});
  const delegationList = Object.values(delegations);
  const anchorMsgId = delegationList.reduce<number | undefined>(
    (latest, d) => (d.triggerMsgId !== undefined && (latest === undefined || d.triggerMsgId > latest) ? d.triggerMsgId : latest),
    undefined,
  );
  const activeToolId = useStatusStore(state => {
    let latest: {id:string;seq:number} | undefined;
    for (const signal of state.bySession[sidRef.current]?.signals ?? []) {
      if (signal.id.startsWith("tool:") && (!latest || signal.seq > latest.seq)) latest = signal;
    }
    return latest?.id.slice("tool:".length);
  });
  const liveProcess = useMemo(() => liveProcessSlice(runningSlices, activeToolId), [runningSlices, activeToolId]);
  const liveWorkSteps = useMemo(() => workView && liveProcess ? workSteps(liveProcess.entries, true) : undefined, [workView, liveProcess]);
  // 最新一条真实用户消息（作为“当前轮次”起点，用于计算本轮已占高度与剩余输出留白）
  const lastUserIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m && m.role === "user" && !m.customType) return i;
    }
    return -1;
  }, [messages]);
  const writingAtTail = hasLiveReply && !isMlinChat && !pendingAsk && !liveProcess && streamIndex === messages.length - 1;
  // 一轮只在首次看到正文时轻显一次。由面板记住本轮，虚拟行重挂、回看历史或切回标签都不重播。
  const replyUser = messages[lastUserIndex]?.id;
  const replyId = hasLiveReply ? messages[streamIndex]?.id : undefined;
  const continuing = !!messages[streamIndex]?.continuationPrefix;
  const replyReady = active && !sessionLoading;
  const replyEntrance = useRef({ sid, user: replyUser, seen: false, ready: false });
  useLayoutEffect(() => {
    const previous = replyEntrance.current;
    const seen = previous.sid === sid && previous.user === replyUser && previous.seen;
    replyEntrance.current = { sid, user: replyUser, seen: seen || replyId !== undefined, ready: replyReady };
    if (replyId === undefined || seen || continuing || previous.sid !== sid || !replyReady || !previous.ready ||
        reducedMotion || liteMotion || document.hidden || !autoScrollRef.current) return;
    const paragraph = containerRef.current?.querySelector<HTMLElement>(
      `[data-reader-row="${replyId}"] .msg-ai-flow .chat-markdown-part:not(.execution-process *)`,
    );
    if (!paragraph || !motionAllowed(paragraph)) return;
    const entrance = paragraph.animate([{ opacity: .68 }, { opacity: 1 }], motionTiming(paragraph).effectsDefault);
    return () => { if (entrance.playState === "running") entrance.finish(); };
  }, [sid, replyUser, replyId, continuing, replyReady, reducedMotion, liteMotion]);
  const showExecutionRunway = !isMlinChat && lastUserIndex >= 0 && (busy || Boolean(liveProcess));
  const turnOutput = useMemo(() => turnHasOutput(messages) || hasLiveReply || Boolean(liveProcess), [messages, hasLiveReply, liveProcess]);
  const workingLabel = useMemo(() => workingIndicatorLabel({
    busy, stopped: stoppedRef.current, compacting, hasOutput: turnOutput, signals: statusSignals,
    waitingUser: Boolean(pendingAsk),
  }), [busy, compacting, turnOutput, statusSignals, pendingAsk]);
  const workingDetail = useMemo(() => workingLabel
    ? workingIndicatorDetail({ signals: statusSignals })
    : undefined, [workingLabel, statusSignals]);
  const compactExecution = !workView && !isMlinChat;
  const liveSummary = compactExecution && liveProcess
    ? { startedAt: activeTurnFirst === undefined ? undefined : turnTimings.get(activeTurnFirst)?.startedAt }
    : undefined;
  // 动态计算给模型输出预留的剩余空间：目标阅读区（可视区 65%）减去当前轮次已占高度，输出填满后自然归 0
  const updateRunwayHeight = useExecutionRunway(scrollEl, runwayRef, contentRef, tailRef, showExecutionRunway, lastUserIndex, pendingQueue.length > 0);
  const hasScrollMessages=messages.length>0;
  useLayoutEffect(()=>{
    if(!scrollEl)return;
    refreshTail();
    // 侧栏过渡逐帧改变容器尺寸时按 rAF 合并尾部对齐测量，避免同帧重复同步布局。
    let frame: number | undefined;
    const observer=new ResizeObserver(()=>{
      frame ??= requestAnimationFrame(()=>{
        frame = undefined;
        refreshTail();
      });
    });
    for(const el of [scrollEl,contentRef.current,tailRef.current,runwayRef.current]) if(el)observer.observe(el);
    return ()=>{
      observer.disconnect();
      if(frame !== undefined) cancelAnimationFrame(frame);
    };
  },[scrollEl,refreshTail,hasScrollMessages,pendingQueue.length > 0]);
  // 仅从当前屏幕上的执行态延续公开内容。重新打开的历史记录沿用折叠偏好。
  const visibleRun = useRef<{ sid: string; first: number; key: string } | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = visibleRun.current;
    const current = active && !isMlinChat && activeTurnFirst !== undefined ? turnPresentations.get(activeTurnFirst) : undefined;
    visibleRun.current = current ? { sid, first: current.first, key: current.key } : undefined;
    if (!active || previous?.sid !== sid || current?.key === previous.key) return;
    const finished = turnPresentations.get(previous.first);
    if (!finished || finished.key !== previous.key) return;
    const disclosure = useProcessDisclosure.getState();
    const id = sid + ":" + previous.key;
    if (finished.failed) {
      disclosure.setOpen(id, false);
      return;
    }
    const inspectedSteps = finished.hasModelChange && Object.entries(disclosure.expanded)
      .some(([key, open]) => open && key.startsWith(id + ":process:") && !key.includes(":record:"));
    if (inspectedSteps || disclosure.expanded[id] === undefined && retainVisibleProgress(messages, finished)) {
      disclosure.setOpen(id, true);
    }
  }, [active, activeTurnFirst, isMlinChat, messages, turnPresentations, sid]);
  const isProcessHidden = (index: number): boolean => {
    const turn = turnPresentations.get(index);
    if (!turn || turn.finalEntries.has(index)) return false;
    // Mlin 不提供技术回放折叠入口，同轮次中间的 aborted 自然语言说明必须保留可见。
    if (isMlinChat && isVisibleMlinInterruptedNote(messages[index])) return false;
    if (turn.active || turn.preserveSegments) {
      if (messages[index]?.customType === "system_message") return false;
      return !(runningSlices.get(index) ?? []).some(slice => slice.key !== liveProcess?.key || !slice.key);
    }
    return true;
  };
  const inspectProcess = useCallback(() => {
    // 点击折叠产生的布局滚动不能被当成用户重新滚回末尾；滚轮与键盘仍可立即接管。
    pendingJumpRef.current = null;
    lastUserInputRef.current = -Infinity;
    detachReader(true);
  }, [detachReader]);
  const workPresentation = useMemo(() => workView ? { onInspect: inspectProcess } : null, [workView, inspectProcess]);
  // Waiting, retries and tool progress belong to the current answer, even
  // before its first token. Keep queued and delivered rows under one parent.
  const queueHasLiveRow = pendingQueue.length > 0;
  const queueStart = messages.length + Number(queueHasLiveRow);
  const selectRowKeys = useMemo(createRowKeySelector, [sid]);
  const rowKeys = useMemo(() => selectRowKeys(messages, pendingQueue), [selectRowKeys, messages, pendingQueue]);
  const foldCandidates = useMemo(() => foldableIndices(turnPresentations), [turnPresentations]);
  const hasDelegations = delegationList.length > 0;
  const selectHiddenRows = useMemo(createHiddenRowSelector, [sid]);
  const hiddenRows = useMemo(() => selectHiddenRows(
    foldCandidates,
    rowKeys,
    i => {
      const turn = turnPresentations.get(i);
      let processHidden = false;
      if (turn && !turn.finalEntries.has(i)) {
        if (turn.active || turn.preserveSegments) {
          processHidden = messages[i]?.customType !== "system_message"
            && !(runningSlices.get(i) ?? []).some(slice => slice.key !== liveProcess?.key || !slice.key);
        } else {
          processHidden = true;
        }
      }
      if (!processHidden) return false;
      const message = messages[i];
      const supplemental = !!message && (
        workHumanActions?.has(i)
        || deliveries.has(i)
        || fileChangeCards.has(i)
        || errorsByAnchor.has(message.id)
        || modelSwitchesByAnchor.has(message.id)
        || (i === 0 && modelSwitchesByAnchor.has(undefined))
        || (hasDelegations && (anchorMsgId === message.id || (anchorMsgId === undefined && i === messages.length - 1 && message.role === "ai")))
      );
      return !supplemental;
    },
  ), [
    selectHiddenRows,
    foldCandidates,
    rowKeys,
    turnPresentations,
    messages,
    runningSlices,
    liveProcess,
    workHumanActions,
    deliveries,
    fileChangeCards,
    errorsByAnchor,
    modelSwitchesByAnchor,
    hasDelegations,
    anchorMsgId,
  ]);
  const virtualizer = useVirtualizer({
    count: queueStart + pendingQueue.length,
    getItemKey: rowKeys.at,
    getScrollElement: () => scrollEl,
    estimateSize: index => hiddenRows.has(rowKeys.at(index)) ? 0 : 100,
    overscan: 8,
    // Virtualization preserves changes above the reader. Only tailMotion follows the end.
    anchorTo: "start",
    // measureElement 在 React commit 阶段触发 onChange，默认的 flushSync 会
    // 报 "flushSync was called from inside a lifecycle method"——改走普通调度
    useFlushSync: false,
    useAnimationFrameWithResizeObserver: true,
  });
  const previousHiddenRows = useRef<ReadonlyMap<string | number, number>>(new Map());
  useLayoutEffect(() => {
    const previous = previousHiddenRows.current;
    if (previous === hiddenRows) return;
    for (const [key, oldIndex] of previous) {
      if (hiddenRows.has(key)) continue;
      const index = oldIndex < messages.length && rowKeys.at(oldIndex) === key ? oldIndex : rowKeys.indexOf(key);
      if (index < 0 || index >= messages.length) continue;
      const row = containerRef.current?.querySelector(`[data-index="${index}"]`);
      virtualizer.resizeItem(index, row?.getBoundingClientRect().height || 100);
    }
    for (const [key, index] of hiddenRows) {
      if (!previous.has(key)) virtualizer.resizeItem(index, 0);
    }
    previousHiddenRows.current = hiddenRows;
  }, [hiddenRows, rowKeys, messages.length, virtualizer]);
  const scrollToBottom = useCallback((explicit=false) => {
    if (!explicit && !autoScrollRef.current) return;
    pendingJumpRef.current=null;
    readingAnchorRef.current=null;
    autoScrollRef.current=true;
    lastUserInputRef.current=-Infinity;
    // Keep unread until the actual tail is reached; an interrupted jump remains unread.
    tailMotion.request();
  },[tailMotion]);

  // 提问记录跳转：顶部对齐，只突出对应的提问气泡。
  // 跳转 = 离开底部模式:autoScrollRef 置 false 防止「内容增长跟随」effect 在测量变化时弹回底部
  // (程序性滚动不触发 handleScroll,标记不会被用户滚动逻辑清掉)。
  // pendingJumpRef:首次打开会话时 [0,idx) 大量项未实测(估算 100px/项),一次定位偏差可达数千 px;
  // 且滚过头后目标不在渲染范围、测量不再推进,库的 reconcileScroll 会带着误差提前稳定——
  // 由下方校正 effect 接管:滚动让途经项被实测(估算区间缩短,2-3 轮收敛),目标入渲染范围后按 DOM 实测对齐
  const jumpStartedAtRef = useRef(0);
  const jumpToMessage = useCallback((msgId: number) => {
    let idx = messages.findIndex((m) => m.id === msgId);
    if (idx < 0) return;
    autoScrollRef.current = false;
    tailMotion.cancel(); readingAnchorRef.current=null;
    const turn = turnPresentations.get(idx);
    if (turn && !turn.active && !turn.finalEntries.has(idx)) {
      const disclosureId = `${sid}:${turn.key}`;
      if (!useProcessDisclosure.getState().expanded[disclosureId]) toggleProcess(disclosureId);
      idx = turn.first;
    }
    lastUserInputRef.current = -Infinity;
    pendingJumpRef.current = idx;
    jumpStartedAtRef.current = Date.now();
    virtualizer.scrollToIndex(idx, { align: "start" });
    syncTailButton();
    highlightQuestion(msgId);
  }, [messages, virtualizer, turnPresentations, sid, toggleProcess, tailMotion, highlightQuestion, syncTailButton]);

  const squadReceipts = useSquadReceipts(isMlinChat ? undefined : projectId, sid, active, messages, jumpToMessage);
  const squadReference = useSquadReference(isMlinChat ? undefined : projectId, sid, active);

  // 跳转校正:测量推进(totalSize 变化)时重新对齐;目标进入渲染范围后按 DOM 实测位置
  // 精确对齐并结束。1.2s 超时保险(测量不再变化时 effect 不再触发,靠超时清理 pending)
  useEffect(() => {
    const idx = pendingJumpRef.current;
    if (idx == null) return;
    if (Date.now() - jumpStartedAtRef.current > 1200) {
      pendingJumpRef.current = null;
      return;
    }
    const raf = requestAnimationFrame(() => {
      if (pendingJumpRef.current == null) return;
      const items = virtualizer.getVirtualItems();
      const inRange = items.some((v) => v.index === idx);
      const c = containerRef.current;
      if (inRange && c) {
        const el = c.querySelector(`[data-index="${idx}"]`);
        if (el) {
          // Use the same clear area as native scrolling under the floating history controls.
          const inset = Number.parseFloat(getComputedStyle(c).scrollPaddingTop) || 0;
          const delta = el.getBoundingClientRect().top - c.getBoundingClientRect().top - inset;
          if (Math.abs(delta) > 1) c.scrollBy({ top: delta });
          pendingJumpRef.current = null;
          return;
        }
      }
      virtualizer.scrollToIndex(idx, { align: "start" });
    });
    return () => cancelAnimationFrame(raf);
  }, [virtualizer.getTotalSize(), virtualizer]);

  const virtualContentHeight=virtualizer.getTotalSize();
  useLayoutEffect(() => {
    updateRunwayHeight();
    refreshTail();
  }, [virtualContentHeight, rowKeys, updateRunwayHeight, refreshTail, busy, pendingAsk]);

  // 仅在滚动容器重挂时丢弃旧尺寸。视图切换由可见行的 ResizeObserver
  // 局部重测，清空整段历史的测量值会把正在阅读的行挤出虚拟窗口。
  useEffect(() => {
    if (scrollEl) virtualizer.measure();
  }, [scrollEl, virtualizer]);

  // ── Upload helpers ─────────────────────────────────

  const uploadFiles = useCallback(async (files: FileList | File[], kind: "image" | "doc") => {
    setUploading(count => count + 1);
    const selected = Array.from(files);
    const items: AttachItem[] = [];
    for (const file of selected) {
      try {
        const buf = await file.arrayBuffer();
        const ext = file.name.split(".").pop()?.toLowerCase();
        const isHeic = ext === "heic" || ext === "heif";
        const isImage = (kind === "image" || file.type.startsWith("image/")) && !isHeic;
        const result = await window.electronAPI.file.saveUpload(file.name, new Uint8Array(buf), isImage);
        items.push({ name: file.name, path: result.path, dataUrl: isImage ? result.dataUrl : undefined, kind: isImage ? "image" : "doc" });
      } catch (e) { console.error("[upload]", e); }
    }
    if (items.length > 0) setAttaches((prev) => [...prev, ...items]);
    setUploading(count => count - 1);
  }, []);

  // ── Paste ──────────────────────────────────────────

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const images: File[] = [];
    const docs: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const file = item.getAsFile();
      if (!file) continue;
      e.preventDefault();
      if (item.type.startsWith("image/")) {
        images.push(file);
      } else if (file.type || file.name) {
        // 文档粘贴（从 Finder/资源管理器复制）
        docs.push(file);
      }
    }
    if (images.length > 0) uploadFiles(images, "image");
    if (docs.length > 0) uploadFiles(docs, "doc");
  }, [uploadFiles]);

  // 拖放上传：阻止系统默认行为（否则拖入文件会触发系统打开文件）；
  // 先由主进程精确判断是否为文件夹——若是文件夹则作为项目直开，否则继续走附件上传
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);
  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    e.stopPropagation();

    const uploadAsAttachments = () => {
      const images = files.filter((f) => f.type.startsWith("image/"));
      const docs = files.filter((f) => !f.type.startsWith("image/"));
      if (images.length > 0) uploadFiles(images, "image");
      if (docs.length > 0) uploadFiles(docs, "doc");
    };

    if (!onDropDirectory) {
      uploadAsAttachments();
      return;
    }

    setUploading(count => count + 1);
    void extractDroppedDirectory(files)
      .then((directory) => {
        if (directory) {
          onDropDirectory(directory);
          return;
        }
        uploadAsAttachments();
      })
      .catch(() => {
        uploadAsAttachments();
      }).finally(() => setUploading(count => count - 1));
  }, [uploadFiles, onDropDirectory]);

  // ── File inputs ────────────────────────────────────

  const handleImgChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) { uploadFiles(e.target.files, "image"); e.target.value = ""; }
  }, [uploadFiles]);

  const handleDocChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) { uploadFiles(e.target.files, "doc"); e.target.value = ""; }
  }, [uploadFiles]);

  // ── History / stream ───────────────────────────────

  // 新挂载时重置本会话残留状态(防止窗口切换/重开后状态栏显示旧文本;按会话隔离,不影响其他 tab)
  useEffect(() => { useStatusStore.getState().reset(sidRef.current); }, []);

  // ── 消息流持久错误卡片(3.5) ────────────────────────────
  // 错误同时写入消息流(不只有状态栏 8s 提示):卡片锚定失败回合所在消息,
  // 用户可重试(重发原消息)/关闭;状态栏提示逻辑不变。
  const showFlowError = useCallback((kind: FlowErrorCard["kind"], message: string, opts?: { sourceMsgId?: number; anchorMsgId?: number; tone?: ErrorTone; hint?: string; afterRewind?: boolean; errorKind?: FlowErrorCard["errorKind"] }) => {
    const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
    if (msgs.length === 0) return; // 空会话(无消息可锚)只走状态栏
    // 锚点 = 失败发生时的消息流尾部(最后一条消息行)——错误卡片在视野内,用户立即可见;
    // 显式指定(如发送失败的用户消息)优先
    const anchor = opts?.anchorMsgId ?? msgs[msgs.length - 1]!.id;
    // 可重试性:send/round 错误取最近的真实 user 消息为重发目标;system 类(超时等)不可重试
    let source: number | undefined = opts?.sourceMsgId;
    if (source == null && kind !== "system") {
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i]!.role === "user" && !msgs[i]!.customType) { source = msgs[i]!.id; break; }
      }
    }
    useChatStore.getState().addFlowError(sidRef.current, {
      kind, message, anchorMsgId: anchor,
      ...(opts?.tone ? { tone: opts.tone } : {}),
      ...(opts?.hint ? { hint: opts.hint } : {}),
      ...(opts?.errorKind ? { errorKind: opts.errorKind } : {}),
      ...(opts?.afterRewind ? { afterRewind: true } : {}),
      ...(source != null ? { sourceMsgId: source } : {}),
    });
  }, []);

  // ── 详情面板手动压缩（自动压缩仍独立运行） ──────────────
  const manualCompactingRef = useRef(false);
  const pendingManualCompactRef = useRef<string | null>(null);

  const handleManualCompactFailure = useCallback((sessionId: string, error: unknown) => {
    console.error("[ChatPanel] 手动压缩上下文失败:", error);
    manualCompactingRef.current = false;
    pendingManualCompactRef.current = null;
    if (sidRef.current !== sessionId) return;
    const compactingNow = useStatusStore.getState().bySession[sessionId]?.compacting ?? false;
    if (compactingNow) {
      useStatusStore.getState().setCompacting(sessionId, false);
      useStatusStore.getState().popSignal(sessionId, "compact");
      busyRef.current = false;
      setBusy(false);
      useTabStore.getState().setSessionRunning(sessionId, false);
    }
    const message = uiText("ui.ChatPanel.compactionFailed", { v0: appMessage(error instanceof Error ? error.message : String(error)) });
    useStatusStore.getState().pushSignal(sessionId, "error", message, 8000);
    showFlowError("system", message);
  }, [showFlowError]);

  const runManualCompact = useCallback(async (sessionId: string) => {
    manualCompactingRef.current = true;
    try {
      if (!currentChatRef.current) {
        const cid = await window.electronAPI.agent.activate(sessionId, projectPath);
        if (sidRef.current !== sessionId) { manualCompactingRef.current = false; return; }
        if (cid) { currentChatRef.current = cid; setCurrentRunId(cid); }
      }
      await window.electronAPI.agent.compact(sessionId);
    } catch (error) {
      handleManualCompactFailure(sessionId, error);
    }
  }, [projectPath, handleManualCompactFailure]);

  const handleManualCompact = useCallback(() => {
    setShowStats(false);
    const sessionId = sidRef.current;
    if (useStatusStore.getState().bySession[sessionId]?.compacting || manualCompactingRef.current) return;
    if (busyRef.current) {
      pendingManualCompactRef.current = sessionId;
      useStatusStore.getState().pushSignal(sessionId, "compact", uiText("ui.ChatPanel.contextWillCompactAfterTheCurrentTurn"));
      return;
    }
    void runManualCompact(sessionId);
  }, [runManualCompact]);

  // ── 子 Agent 委派进度卡片 ─────────────────────────
  // 多委派并存：按 delegationId 索引（此前是单对象 state——新委派直接覆盖旧卡片，
  // 且旧委派的进度事件到达时按「delegationId 变了=新委派」重置任务行，卡片来回跳）
  // 事件回调内跟踪当前委派状态(副作用必须移出 useState updater——
  // updater 渲染期间执行,调用其他 store 会触发跨组件更新警告)
  const delegationsRef = useRef<Record<string, DelegationUiState>>({});
  // 收到过事件流(init/progress)的委派 id:刷新后对账只清「快照播种后事件流从未接管」的
  // 卡死记录——事件流接管的委派走自身终态/3s 收起,直接删会与终态 progress 事件竞争
  // (count 先于最后一条 progress 到达时误删刚完成的委派,破坏聚合渲染/收起逻辑)
  const liveDelegationIdsRef = useRef<Set<string>>(new Set());
  // 对账待删队列:count/快照信号「主进程已无此委派」后延迟确认再删——count 广播先于同一
  // 终态迁移的 progress 事件发出,直接删会让紧随其后的终态 progress 重建残缺卡片
  const pendingReconcileRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // 聚合渲染锚点:任意时刻最多显示一张委派卡片(含所有委派任务行),
  // 挂在「最新的 triggerMsgId」对应消息下;全部委派缺 triggerMsgId(Mint 主动发起、
  // 消息未落盘捕获不到)时为 undefined,渲染层兜底挂最后一条 AI 消息

  // 委派完成 3s 后收起:每委派一个计时器(delegationId → timer),存在即已开始倒计时,
  // 避免每次 delegations 更新都重建计时器把已完成的委派无限期留在卡上
  const collapseTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // 委派任务清单订阅：委派创建即初始化全部任务行(pending,含并发排队未启动的)
  useEffect(() => {
    const unsubInit = window.electronAPI.agent.onDelegationInit((data: {
      chatId?: string;
      delegationId: string;
      tasks: Array<{
        index: number;
        agent: string;
        status: "pending" | "running" | "completed" | "failed" | "aborted";
        task: string;
        title?: string;
        description?: string;
        prompt?: string;
      }>;
    }) => {
      if (!currentChatRef.current) return;
      if (data.chatId && data.chatId !== currentChatRef.current) return;
      // 事件流已接管(刷新后快照播种前的实时委派)——对账不再清除它
      liveDelegationIdsRef.current.add(data.delegationId);
      // 收到实时事件 → 取消该委派的对账待删(事件流接管,终态由自身收尾)
      const pend = pendingReconcileRef.current.get(data.delegationId);
      if (pend) { clearTimeout(pend); pendingReconcileRef.current.delete(data.delegationId); }
      // 初始化:delegationId 对应的全部任务行(pending);后续 progress 事件按 index 更新
      const tasks: DelegationTaskUi[] = data.tasks.map((t) => ({
        index: t.index,
        agent: t.agent,
        task: t.task,
        title: t.description || t.title,
        detail: t.prompt,
        status: "pending",
      }));
      const next: DelegationUiState = {
        delegationId: data.delegationId,
        chatId: data.chatId,
        triggerMsgId: undefined,
        tasks,
        finished: false,
        startedAt: Date.now(),
      };
      delegationsRef.current = { ...delegationsRef.current, [data.delegationId]: next };
      setDelegations(delegationsRef.current);
    });
    return unsubInit;
  }, []);

  // Mint ask_user 提问卡片：接收广播（按会话过滤，其他会话的提问不显示）+ 关闭
  useEffect(() => {
    const offReq = window.electronAPI.agent.onAskRequest((data) => {
      // 首条消息窗口期：广播已用真实 sid 而 sidRef 还是 __new_xxx——放行避免提问卡片丢失
      if (!data || data.sessionId !== sidRef.current) {
        if (!(pendingFirstTurnRef.current && sidRef.current?.startsWith("__new_"))) return;
      }
      useAskStore.getState().setAsk(data);
      askStatusRevisionRef.current++;
      statusRevisionRef.current++;
    });
    const offClosed = window.electronAPI.agent.onAskClosed((data) => {
      if (useAskStore.getState().asks[data.requestId]?.sessionId === sidRef.current) {
        askStatusRevisionRef.current++;
        statusRevisionRef.current++;
      }
      useAskStore.getState().clearAsk(data.requestId);
    });
    return () => { offReq(); offClosed(); };
  }, []);

  // 需用户即时确认的弹出（ask 提问卡片）出现时统一贴底：卡片挂在滚动区尾部
  // 文档流、virtualizer 不感知，用户滚离底部时会等一个视口外的卡片——统一走 scrollToBottom
  // （virtualizer.scrollToIndex 原生路径，比 DOM scrollTop 可靠：单次 rAF 会被后续测量重置）
  useEffect(() => {
    if (pendingAsk) scrollToBottom();
  }, [pendingAsk, scrollToBottom]);

  useEffect(() => {
    const unsub = window.electronAPI.agent.onDelegationProgress((data: DelegationProgressEvent) => {
      // 过滤:仅显示当前窗口 chat 的委派;currentChatRef 未初始化(非主会话 tab)→ 拒绝,
      // 否则 A 会话的委派进度穿透到所有打开的会话 tab(后台任务通知跨会话显示)
      if (!currentChatRef.current) return;
      if (data.chatId && data.chatId !== currentChatRef.current) return;
      // 事件流已接管(含快照播种后的实时进度)——对账不再清除它
      liveDelegationIdsRef.current.add(data.delegationId);
      // 收到实时事件 → 取消该委派的对账待删(事件流接管,终态由自身收尾)
      const pend = pendingReconcileRef.current.get(data.delegationId);
      if (pend) { clearTimeout(pend); pendingReconcileRef.current.delete(data.delegationId); }
      // 按 delegationId 取该委派自己的上一条状态（多委派并存时互不干扰）
      const prev = delegationsRef.current[data.delegationId];
      const task: DelegationTaskUi = {
        index: data.progress.index,
        agent: data.progress.agent,
        task: data.progress.task,
        // 折叠行显示原始 description(缺失回退 task 首行),展开显示原始 prompt
        title: data.progress.description || (data.progress.task.split("\n")[0] ?? "").replace(/^##\s*任务[:：]\s*/, "").slice(0, 60),
        detail: data.progress.prompt,
        status: data.progress.status,
        waitingFor: data.progress.waitingFor,
      };
      // 新委派(首次或 delegationId 变化):捕获触发委派的消息 id
      // (最后一条 AI 消息,含 task 工具调用),卡片固定附着在该消息下方;
      // 同一委派的进度更新沿用原 triggerMsgId(不随新气泡移动)
      const isNewDelegation = !prev;
      // triggerMsgId 缺失时补捕获(init 预初始化未设,首次 progress 补上附着点)。
      // 委派由 Mint 主动发起时消息可能未落盘——由下方 effect 监听消息流补捕获固定
      const needTriggerMsg = isNewDelegation || !prev?.triggerMsgId;
      let triggerMsgId: number | undefined;
      if (needTriggerMsg) {
        const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
        const lastAi = msgs.filter((m) => m.role === "ai").pop();
        triggerMsgId = lastAi?.id;
        if (isNewDelegation) scrollToBottom();
      }
      const tasks = prev ? [...prev.tasks] : [];
      const idx = tasks.findIndex((t) => t.index === task.index);
      if (idx >= 0) tasks[idx] = task; else tasks.push(task);
      const finished = tasks.length > 0 && tasks.every((t) =>
        t.status === "completed" || t.status === "failed" || t.status === "aborted");
      const next: DelegationUiState = {
        delegationId: data.delegationId,
        chatId: data.chatId,
        triggerMsgId: isNewDelegation ? triggerMsgId : prev?.triggerMsgId,
        tasks,
        finished,
        // 委派开始时间:首次事件记录,卡片计时用(同一委派沿用)
        startedAt: isNewDelegation ? Date.now() : prev?.startedAt ?? Date.now(),
      };
      // 信号按「是否还有任何进行中的委派」判断而非单个委派——多委派并存时
      // 不能因某一个结束就清掉状态栏常驻提示;按 running 的转换边沿 push/pop
      // (不是按「记录里有没有委派」——上一个委派刚完成、尚在 3s 收起窗口内时
      // 又来新委派,按记录判断会漏推常驻提示)
      const hadRunning = Object.values(delegationsRef.current).some((d) => !d.finished);
      delegationsRef.current = { ...delegationsRef.current, [data.delegationId]: next };
      const anyRunning = Object.values(delegationsRef.current).some((d) => !d.finished);
      // 副作用(事件回调内,合法):首个进行中的委派出现 → 常驻「调用 Agent」;
      // 最后一个进行中的委派结束 → 清除
      if (!hadRunning && anyRunning) {
        useStatusStore.getState().pushSignal(sidRef.current, "agent", uiText("ui.ChatPanel.callAgent"));
      } else if (hadRunning && !anyRunning) {
        useStatusStore.getState().popSignal(sidRef.current, "agent");
      }
      // taskId 关联:委派实时状态写 delegation-store(TaskPanel 行实时视图)
      if (projectPath && !isMlinChat && data.progress.taskId) {
        useDelegationStore.getState().setTaskExecution(projectPath, data.progress.taskId, {
          status: data.progress.status,
          durationMs: data.progress.durationMs,
        });
      }
      // 子会话 jsonl 路径回填(AgentBar 查看过程弹层定位;onDelegationCount 广播不含此字段)
      if (data.progress.sessionFile) {
        useDelegationStore.getState().setSessionFile(data.delegationId, data.progress.index, data.progress.sessionFile);
      }
      setDelegations(delegationsRef.current);
    });
    return unsub;
  }, [projectPath, isMlinChat]);

  // 委派/shell 状态订阅已移至 App.tsx 全局常驻(所有 tab 关闭时也要保持 store 新鲜);
  // 此处组件直接读 useDelegationStore 按会话过滤显示

  // 委派触发消息落盘后固定附着点：Mint 主动发起时回合未结束消息未落盘,
  // progress 事件捕获不到 triggerMsgId——消息流更新后补捕获并固定;
  // 委派完成/打断时 Mint 会追加新消息,但各委派 triggerMsgId 一旦固定不再漂移,
  // 合并卡的锚点仅在出现 triggerMsgId 更新的委派时才移动到其消息下
  useEffect(() => {
    const pending = Object.values(delegations).filter((d) => !d.triggerMsgId && !d.finished);
    if (pending.length === 0) return;
    const aiMsgs = messages.filter((m) => m.role === "ai");
    const lastAi = aiMsgs[aiMsgs.length - 1];
    if (!lastAi?.id) return;
    const next = { ...delegationsRef.current };
    for (const d of pending) next[d.delegationId] = { ...d, triggerMsgId: lastAi.id };
    delegationsRef.current = next;
    setDelegations(next);
  }, [messages, delegations]);

  // 每个委派完成后各自计时 3 秒收起（多委派并存时互不影响）：
  // 增量调度——只对「刚转 finished 且尚未开始倒计时」的委派建 timer,已有 timer 的不重置;
  // 未完成委派若带出已建的 timer(状态回跳)则取消;记录中已消失的委派清掉残留 timer
  useEffect(() => {
    const alive = new Set(Object.keys(delegations));
    const timers = collapseTimersRef.current;
    for (const [id, t] of timers) {
      if (!alive.has(id)) { clearTimeout(t); timers.delete(id); }
    }
    for (const d of Object.values(delegations)) {
      if (!d.finished) {
        const t = timers.get(d.delegationId);
        if (t) { clearTimeout(t); timers.delete(d.delegationId); }
        continue;
      }
      if (timers.has(d.delegationId)) continue;
      timers.set(d.delegationId, setTimeout(() => {
        timers.delete(d.delegationId);
        // 触发时委派可能已被其它路径清理——幂等跳过
        if (!(d.delegationId in delegationsRef.current)) return;
        const next = { ...delegationsRef.current };
        delete next[d.delegationId];
        delegationsRef.current = next;
        setDelegations(next);
      }, 3000));
    }
  }, [delegations]);

  // 组件卸载时清理未触发的收起计时器
  useEffect(() => {
    return () => {
      collapseTimersRef.current.forEach((t) => clearTimeout(t));
      collapseTimersRef.current.clear();
      pendingReconcileRef.current.forEach((t) => clearTimeout(t));
      pendingReconcileRef.current.clear();
    };
  }, []);

  // 快照播种:只补本地缺失的 delegationId(已存在的 key 以事件流为准——覆盖会把已完成
  // 委派打回 running,触发收起计时回跳/复活)。无 chatId 的委派无法按门卫过滤归属,不播种。
  // 返回快照中任一 chatId(供门卫绑定;全部已存在时也要返回以作绑定/一致性判断)
  const seedDelegationSnapshot = useCallback((snap: DelegationSnapshotItem[]): string | undefined => {
    const prevRunning = Object.values(delegationsRef.current).some((d) => !d.finished);
    const merged = { ...delegationsRef.current };
    let changed = false;
    let chatIdToBind: string | undefined;
    for (const d of snap) {
      if (!chatIdToBind && d.chatId) chatIdToBind = d.chatId;
      if (merged[d.delegationId]) continue;
      if (!d.chatId) continue;
      merged[d.delegationId] = {
        delegationId: d.delegationId,
        chatId: d.chatId,
        // 播种的委派缺 triggerMsgId:补捕获 effect 会锚到最后一条 AI 消息(非原触发消息),
        // 卡片可能漂移到历史尾部——可接受(1591e53 兜底挂载)
        triggerMsgId: undefined,
        tasks: d.tasks.map((t) => ({
          index: t.index,
          agent: t.agent,
          task: t.task,
          title: t.description || t.title,
          detail: t.prompt,
          status: t.status,
          waitingFor: t.waitingFor,
        })),
        finished: false,
        startedAt: d.startedAt || Date.now(),
      };
      changed = true;
    }
    if (changed) {
      delegationsRef.current = merged;
      setDelegations(merged);
      // 快照播种的委派未走 progress 事件,状态栏「调用 Agent」信号自行补推
      const nowRunning = Object.values(merged).some((d) => !d.finished);
      if (!prevRunning && nowRunning) useStatusStore.getState().pushSignal(sidRef.current, "agent", uiText("ui.ChatPanel.callAgent"));
    }
    return chatIdToBind;
  }, []);

  // 对账:清除本地已不存在于主进程的卡死委派记录。只清「快照播种后事件流从未接管」的
  // 委派(盲窗期完成,终态事件被丢弃)→ 事件流接管的委派走自身终态/3s 收起路径,不被删。
  // 延迟确认再删(见 pendingReconcileRef):count 广播先于同一终态迁移的 progress 事件,
  // 紧随其后的终态 progress 会标记 finished/接管事件流——待删到期复查跳过即可,
  // 不破坏 1591e53 的逐委派 3s 收起展示
  const dropReconciledDelegations = useCallback((alive: Set<string>) => {
    const local = delegationsRef.current;
    const live = liveDelegationIdsRef.current;
    const pending = pendingReconcileRef.current;
    // 委派重新出现在 count/快照(仍运行)→ 取消待删,避免误清存活委派
    for (const id of [...pending.keys()]) {
      if (!alive.has(id)) continue;
      const t = pending.get(id);
      if (t) clearTimeout(t);
      pending.delete(id);
    }
    for (const d of Object.values(local)) {
      if (d.finished) continue;
      if (alive.has(d.delegationId)) continue;
      if (live.has(d.delegationId)) continue;
      if (pending.has(d.delegationId)) continue; // 已在待删队列
      pending.set(d.delegationId, setTimeout(() => {
        pending.delete(d.delegationId);
        const cur = delegationsRef.current[d.delegationId];
        // 到期复查:期间收到终态 progress(finished/事件流接管)或卡片已被其它路径移除 → 跳过
        if (!cur || cur.finished) return;
        if (liveDelegationIdsRef.current.has(d.delegationId)) return;
        const prevRunning = Object.values(delegationsRef.current).some((x) => !x.finished);
        const next = { ...delegationsRef.current };
        delete next[d.delegationId];
        delegationsRef.current = next;
        setDelegations(next);
        // 卡死委派被清后若已无运行中委派,补弹状态栏常驻信号(与 progress 事件路径对齐)
        const nowRunning = Object.values(next).some((x) => !x.finished);
        if (prevRunning && !nowRunning) useStatusStore.getState().popSignal(sidRef.current, "agent");
      }, 1500));
    }
  }, []);

  // ── 刷新后委派恢复(#18) ─────────────────────────
  // 委派卡片状态只靠流式事件(onDelegationInit/Progress)实时构建,Cmd+R 后事件流断开即
  // 丢失(主进程任务仍在跑)——先订阅事件(上面已注册)、再拉主进程快照播种缺失卡片。
  // resume 不重播 agent:chat-session → 刷新后 currentChatRef 恒 null,委派事件全被 chatId
  // 门卫丢弃(只拉快照会得到永不更新的静态卡片)——快照 join 回 chatId,播种后回填绑定
  // 门卫,事件流恢复实时更新。2.5s 后复拉一次:兜住「拉取与绑定之间完成」的委派
  // (终态事件被门卫丢弃 → 卡死常驻),对账清除
  useEffect(() => {
    if (!existingSid) return;
    let cancelled = false;
    const pull = async (allowDrop: boolean) => {
      const s = sidRef.current;
      if (!s || cancelled) return;
      let snap: DelegationSnapshotItem[] = [];
      try {
        snap = await window.electronAPI.agent.getDelegations(s);
      } catch (e) {
        console.error("[ChatPanel] 拉取运行中委派快照失败:", e);
        return;
      }
      if (cancelled) return;
      const chatIdToBind = seedDelegationSnapshot(snap);
      if (chatIdToBind && !currentChatRef.current) {
        currentChatRef.current = chatIdToBind;
        setCurrentRunId(chatIdToBind);
      }
      if (allowDrop) dropReconciledDelegations(new Set(snap.map((d) => d.delegationId)));
    };
    void pull(true);
    const verify = setTimeout(() => { void pull(true); }, 2500);
    return () => { cancelled = true; clearTimeout(verify); };
  }, [existingSid, seedDelegationSnapshot, dropReconciledDelegations]);

  // 对账兜底(agent:delegation-count 全局常驻、不受 chatId 门卫限制):主进程每个委派
  // 状态迁移都广播——快照播种的卡死委派从计数中消失(主进程已无它)即清掉
  useEffect(() => {
    const unsub = window.electronAPI.agent.onDelegationCount((data: { count: number; tasks: Array<{ delegationId: string; index: number; title: string }> }) => {
      dropReconciledDelegations(new Set(data.tasks.map((t) => t.delegationId)));
    });
    return unsub;
  }, [dropReconciledDelegations]);

  useEffect(() => {
    if (!existingSid) { setSessionLoading(false); return; }
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setSessionLoading(true);
    setHistoryFailed(false);
    const projectDir = projectPath || getWorkspaceDir();
    // An evicted tab must revalidate from disk. A stale prefetch must not turn
    // an empty or newly-reset session into a false successful restore.
    const cachedRows = restoringHistory ? undefined : readSessionHistoryCache(existingSid, projectDir);
    if (cachedRows) {
      const mapped = mapSessionMessages(cachedRows, true);
      if (mapped.length || !restoringHistory) {
        useChatStore.getState().loadSession(existingSid, mapped, true);
        setSessionLoading(false);
      }
    }
    const loadHistory = async (attempt: number): Promise<void> => {
      try {
        const msgs = await window.electronAPI.conv.messages(existingSid, projectDir);
        if (cancelled) return;
        const mapped = mapSessionMessages(msgs, true);
        if (!msgs.length || (restoringHistory && !mapped.length)) {
          // 新会话可能还在落盘。已回收过的非空会话不能静默退回欢迎页。
          if (attempt < 3) {
            retry = setTimeout(() => { void loadHistory(attempt + 1); }, 400 * (attempt + 1));
            return;
          }
          setHistoryFailed(!!restoringHistory);
        } else {
          // 首次绑定真实会话时，组件状态仍可能是临时 ID，始终写入本次请求的会话。
          useChatStore.getState().loadSession(existingSid, mapped, true);
          if (pendingCtxRef.current != null) {
            useStatusStore.getState().setCtxPct(existingSid, pendingCtxRef.current);
            pendingCtxRef.current = null;
          }
        }
      } catch (error) {
        if (cancelled) return;
        if (attempt < 3) {
          retry = setTimeout(() => { void loadHistory(attempt + 1); }, 400 * (attempt + 1));
          return;
        }
        console.error("[chat] 加载聊天记录失败", error);
        setHistoryFailed(true);
      }
      setSessionLoading(false);
    };
    void (async () => {
      try {
        const buffered = await window.electronAPI.agent.getBufferedStream(existingSid);
        if (cancelled) return;
        for (const raw of buffered) {
          const ev = raw as StreamEvent;
          if (isHiddenMessage(ev)) continue;
          const entries = mergeConsecutiveText(piEventToEntries(ev));
          if (entries.length > 0) useChatStore.getState().replaceAiEntries(existingSid, entries);
        }
      } catch (error) {
        if (!cancelled) console.warn("[chat] 缓冲流读取失败，继续加载历史", error);
      }
      if (!cancelled) await loadHistory(0);
    })();
    return () => { cancelled = true; clearTimeout(retry); };
  }, [existingSid, projectPath, historyRetry, restoringHistory]);

  useEffect(() => {
    if (!existingSid) return;
    let cancelled = false;
    void (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const runRevision = runStatusRevisionRef.current;
        const signalRevision = statusRevisionRef.current;
        const askRevision = askStatusRevisionRef.current;
        const state = await window.electronAPI.agent.busyState(existingSid);
        if (cancelled || sidRef.current !== existingSid) return;
        if (runStatusRevisionRef.current !== runRevision) continue;
        if (state.chatId) { currentChatRef.current = state.chatId; setCurrentRunId(state.chatId); }
        busyRef.current = state.busy;
        setBusy(state.busy);
        manualCompactingRef.current = state.compacting && !state.running;
        // Content/tool events only guard their own signal class; pending asks recover independently.
        restorePiRunStatus(existingSid, state, {
          signals: statusRevisionRef.current === signalRevision,
          asks: askStatusRevisionRef.current === askRevision,
        });
        return;
      }
      console.warn("[chat] 会话状态连续变化，保留实时事件状态");
    })().catch(error => { console.error("[chat] 恢复会话状态失败:", error); });
    return () => { cancelled = true; };
  }, [existingSid]);

  useEffect(() => {
    const settleTurn = (outcome: NonNullable<ChatMessage["turnOutcome"]>, timestamp = Date.now()) => {
      const store = useChatStore.getState();
      const rows = store.messagesBySession[sidRef.current] ?? [];
      const latest = rows.slice().reverse().find(row => row.role === "ai"
        || row.role === "user" && (!row.customType || row.details?.startsExecution === true));
      if (latest?.role !== "ai") return;
      if (latest.turnOutcome === "cancelled" && outcome === "completed" && pendingSendRef.current?.continuation && !stoppedRef.current) {
        store.setMessageUsage(sidRef.current, latest.id, latest.usage, { silentContinuation: true });
      }
      if (latest.turnOutcome) return;
      const startedAt = outcome === "completed" ? undefined : runningTurnPosition(rows)?.startedAt;
      const turnDurationMs = startedAt === undefined ? undefined : Math.max(0, timestamp - startedAt);
      store.setMessageUsage(sidRef.current, latest.id, latest.usage, { turnOutcome: outcome, turnDurationMs });
    };
    const unsub = subscribeChatStream((event: StreamEvent) => {
      if (event.source === "worker" || isHiddenMessage(event) || event.type === "queue_dropped") return;
      // 用户消息由主进程确认后广播给其它终端。发送它的 tab 已做乐观追加，按 sourceTabId 跳过；
      // 其它窗口/手机发来的消息在这里补入，保证同一会话多终端一致。
      if (event.type === "user_message" && event.sessionId === sidRef.current) {
        runStatusRevisionRef.current++;
        statusRevisionRef.current++;
        if (typeof event.details?.sourceTabId === "string" && event.details.sourceTabId === tabId) return;
        const messageId = typeof event.details?.messageId === "string" ? event.details.messageId : undefined;
        const existing = useChatStore.getState().messagesBySession[sidRef.current] || [];
        if (messageId && existing.some((message) => message.sourceMessageId === messageId)) return;
        const queued = event.details?.queuedDraft as Pick<ChatQueueDraft, "attaches"> | undefined;
        const entryId = event.entryId;
        if (entryId && existing.some(message => message.entryId === entryId)) return;
        clearContinuation();
        const timestamp = event.timestamp ?? Date.now();
        const id = useChatStore.getState().insertUserMsgAt(sidRef.current, {
          role: "user",
          text: event.text ?? "",
          attaches: queued?.attaches?.map(historyAttachment),
          timestamp,
          streaming: true,
          sourceMessageId: messageId,
          details: queued ? { queueId: messageId } : undefined,
          entryId,
        }, timestamp);
        if (queued) {
          if (!entryId) pendingUserBubbleRef.current.push({ id, ts: timestamp });
          if (event.chatId) {
            currentChatRef.current = event.chatId;
            setCurrentRunId(event.chatId);
          }
          stoppedRef.current = false;
        }
        // 队列投递不决定输出身份，下一条 SDK turn_start / message_start 才会切换助手段落。
        if (!queued) latestAiIdRef.current = 0;
        busyRef.current = true;
        setBusy(true);
        useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.waitingForModel"));
        onActivity?.();
        return;
      }
      // 门卫读实时值（见 existingSidRef 声明处的说明），不看订阅时捕获的 existingSid
      if (!acceptStreamEvent({
        currentChatId: currentChatRef.current,
        ownSessionId: existingSidRef.current,
        eventRunId: event.runId,
        eventChatId: event.chatId,
        eventSessionId: event.sessionId,
      })) return;
      if (["turn_start", "turn_end", "compacting", "compaction_finished", "error"].includes(event.type)) {
        runStatusRevisionRef.current++;
        statusRevisionRef.current++;
      } else if (["waiting_user", "message_start", "message", "tool_progress", "tool_done", "retry_state"].includes(event.type)) statusRevisionRef.current++;
      if (event.type === "waiting_user" || event.type === "turn_end") applyPiRunStatus(sidRef.current, event, stoppedRef.current);
      if (event.type === "turn_end" && event.outcome) settleTurn(event.outcome, event.timestamp);
      if (event.type === "turn_start" || event.type === "turn_end" || event.type === "error") {
        const id = event.details?.predictionId;
        const enabled = useSettingsStore.getState().composerPredictions;
        if (typeof id === "string" && !enabled) logPredictionUi(sidRef.current, "disabled");
        setPrediction(event.type === "turn_end" && event.outcome === "completed" && typeof id === "string"
          && !stoppedRef.current && enabled
          ? { sid: sidRef.current, id } : undefined);
      }
      // 打断后:只丢弃被打断回合的残留帧;通知(新注入)正常渲染,新回合(turn_start)开始 → 恢复渲染。
      // (原实现 return 丢弃一切——打断通知/总结回合全被吞,磁盘有而 UI 无)
      // 但打断后 1.5s 内到的 turn_start 是**被打断回合自己的残留**(SDK 在回合内每个工具批次/续跑
      // 都会 emit turn_start)——不能让它把界面打回 busy「等待模型响应」
      if (stoppedRef.current) {
        if (event.type === "turn_start") {
          if (abortedRunPendingRef.current || Date.now() - interruptAtRef.current < 1500) return;
          stoppedRef.current = false;
        } else if (event.type !== "message" && event.type !== "message_start" && event.type !== "tool_result" && event.type !== "tool_done" && event.type !== "custom_event" && event.type !== "entry_appended" && event.type !== "compaction_finished") {
          // entry_appended 放行:重新生成后的提问即使立即打断也已落盘，气泡必须认领新条目 id。
          return;
        }
      }
      if (!currentChatRef.current) {
        const cid = event.chatId || event.runId;
        if (cid) { currentChatRef.current = cid; setCurrentRunId(cid); }
      }
      if (event.type !== "waiting_user" && event.type !== "turn_end") applyPiRunStatus(sidRef.current, event);
      // Only an actual run boundary can start a run. Late content/tool/metadata
      // events may still render, but cannot resurrect a settled or cancelled run.
      if (event.type === "turn_start") {
        // A genuinely new run invalidates a delayed abort acknowledgement.
        if (interruptAtRef.current) {
          stopGeneration.current++;
          interruptAtRef.current = 0;
        }
        const anchor = event.details?.continuationOfTurnId;
        const change = !event.forwarded ? readContinuationModelChange(event.details?.continuationModelChange) : undefined;
        if (change && lastContinuationModelChange.current !== change.id) {
          lastContinuationModelChange.current = change.id;
          const sessionId = sidRef.current;
          const chat = useChatStore.getState();
          const rows = chat.messagesBySession[sessionId] ?? [];
          const target = rows[modelChangeTarget(rows)];
          const timestamp = event.timestamp ?? Date.now();
          const step = { kind: "model_change" as const, change, timestamp };
          if (!rows.some((row: ChatMessage) => row.entries?.some(entry => entry.kind === "model_change" && entry.change.id === change.id))) {
            if (target) chat.appendAiStep(sessionId, target.id, step);
            else chat.appendUserMsg(sessionId, { role: "ai", entries: [step], timestamp });
          }
        }
        if (typeof anchor === "string" && turnRef.current.phase !== "resuming") {
          nextContinuation.current = anchor;
          transition({ phase: "resuming", sessionId: sidRef.current, turnId: anchor });
        }
        setBusy(true);
      }
      // 输出段块(assistant 消息)内容帧处理:无当前块 → 按消息对象创建时间戳插入新块,
      // 有当前块 → 全量替换内容(帧是累计全文快照)。块 piTs 固定于创建时刻,通知按
      // 各自 ts 插到块之间,UI 顺序 = jsonl 落盘顺序(不依赖广播到达顺序)
      const handleBlocks = (blocks: Array<{ type: string; text?: string; name?: string; id?: string; input?: Record<string, unknown>; content?: unknown; thinking?: string; phase?: "commentary" | "final_answer" }>, frameTs: number) => {
        const rawEntries = piBlocksToEntries(blocks);
        if (rawEntries.length === 0 && !event.details?.emptyReply) return;
        if (activeRef.current) sampleChatPaint(sidRef.current);
        const tail = rawEntries.at(-1);
        const activity = event.activity ?? (tail?.kind === "thinking" ? "thinking" : tail?.kind === "text" ? "text" : undefined);
        // 同一批文字的每个快照不必都更新状态栏。其他信号插入后仍重新确立请求顺序。
        if (busyRef.current && (activity === "text" || activity === "thinking" || activity === "tool")) {
          const status = useStatusStore.getState();
          const signals = status.bySession[sidRef.current]?.signals ?? [];
          const last = signals.reduce<(typeof signals)[number] | undefined>((latest, signal) =>
            !latest || signal.seq > latest.seq ? signal : latest, undefined);
          const label = uiText(activity === "text" ? "pi.responding" : activity === "thinking" ? "ui.ChatPanel.thinking" : "ui.ChatPanel.processing");
          const phase = activity === "text" ? "text" : undefined;
          if (last?.id !== "request" || last.text !== label || last.phase !== phase) {
            status.pushSignal(sidRef.current, "request", label, undefined, undefined, phase);
          }
        }
        const entries = mergeConsecutiveText(rawEntries);
        const pending = awaitingModel.current;
        if (!stoppedRef.current && pending && pending.sessionId === sidRef.current && event.model === pending.model &&
            (!pending.provider || event.provider === pending.provider) && !event.forwarded &&
            event.stopReason !== "error" && event.stopReason !== "aborted") {
          awaitingModel.current = null;
          const rows = useChatStore.getState().messagesBySession[pending.sessionId] ?? [];
          const index = latestAiIdRef.current ? rows.findIndex(row => row.id === latestAiIdRef.current) : rows.length;
          setModelSwitchNotice({
            sessionId: pending.sessionId, previous: pending.previous, target: pending.target,
            afterMessageId: rows[index - 1]?.id, timestamp: frameTs,
          });
        }
        if (latestAiIdRef.current) {
          useChatStore.getState().replaceAiEntriesById(sidRef.current, latestAiIdRef.current, entries);
        } else {
          latestAiIdRef.current = useChatStore.getState().insertUserMsgAt(sidRef.current, {
            role: "ai" as const, entries, timestamp: Date.now(), streaming: true, piTs: frameTs,
            ...(!event.forwarded && nextContinuation.current ? { continuationOfTurnId: nextContinuation.current } : {}),
            agentRole: event.agentRole, forwarded: event.forwarded, forwardedFrom: event.forwardedFrom,
          }, frameTs);
          if (!event.forwarded) nextContinuation.current = undefined;
        }
      };
      // Pi 新 assistant turn 开始 → 重置输出段块状态
      // (turn_start 不创建消息——磁盘上无空消息;首个内容帧才创建块)
      if (event.type === "turn_start") {
        useStatusStore.getState().popSignal(sidRef.current, "outcome");
        // 重试退避等待结束(新一次尝试真跑起来了) → 清重试态:退避窗口已过,
        // 留着会让「正在重试 1/3（约 2 秒后）」挂到本次尝试结束(甚至重试成功后)
        useStatusStore.getState().popSignal(sidRef.current, "retry");
        // 回合开始 → 保持「等待模型响应」(同 id 更新)——turn_start 在 SDK 发起 API 请求前 emit,
        // 至首个响应块到达前状态栏语义 = 等待 API 返回;收到 thinking 块才转「正在思考」
        useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.waitingForModel"));
        latestAiIdRef.current = 0;
        steeringRef.current = false;
      }
      // message_start = 新输出段消息(磁盘逐条 assistant)开始:下个内容帧创建新块;
      // 非流式消息(message_start 携带完整内容)直接渲染
      if (event.type === "message_start") {
        latestAiIdRef.current = 0;
        if (Array.isArray(event.blocks) && event.blocks.length > 0) {
          handleBlocks(event.blocks, event.timestamp ?? Date.now());
        }
      }
      // Pi SDK message_update/end:帧 = 当前输出段消息的累计全文快照(替换不拼接)。
      // 块 piTs = 消息对象创建时间戳 → 通知按 ts 插到块之间,UI 顺序 = jsonl 顺序
      if (event.type === "message" && Array.isArray(event.blocks)) {
        handleBlocks(event.blocks, event.timestamp ?? Date.now());
        // 回合完整消息（message_end，partial=false）携带 usage → 挂到本回合 AI 消息
        if (!event.partial && latestAiIdRef.current) {
          useChatStore.getState().setMessageUsage(sidRef.current, latestAiIdRef.current, event.usage, {
            durationMs: event.durationMs, provider: event.provider, model: event.model, stopReason: event.stopReason,
            ...(event.details?.emptyReply ? { emptyReply: true } : {}),
          });
        }
      }
      // entry_appended — 条目 id 回填(气泡 ↔ 会话条目 id 贯通):
      // 主进程在条目落盘后发出(SDK 不对普通 message 条目 emit entry_appended,见 event-bridge)。
      // assistant 气泡的 piTs 与落盘消息时间戳同源 → 精确匹配;
      // 本窗口发出去的 user 气泡时间戳是点击时刻(与落盘不等)→ 按发送队列认领(见 claimEntryBubble)。
      // 匹配不到就是正常降级(旧数据/其它终端发的消息/事件丢失):留空即可,由编辑入口置灰,
      // 不报错也不猜(猜错会让编辑撤回到错误的节点)
      if (event.type === "entry_appended" && event.entryId) {
        const store = useChatStore.getState();
        const msgs: ChatMessage[] = store.messagesBySession[sidRef.current] || [];
        const target = claimEntryBubble(msgs, event, pendingUserBubbleRef.current);
        if (target) store.setMessageEntryId(sidRef.current, target.id, event.entryId);
        else console.warn(`[chat] entry_appended 未认领到气泡(entry=${event.entryId} role=${event.entryRole} ts=${event.timestamp})——本窗口没发过这条消息(远端终端/旧数据)时属正常降级,该气泡入口置灰`);
      }
      // tool progress — 状态栏工具信号;shell 计数由后台命令事件驱动(agent:shell-count),
      // 不再按工具事件累加(前台瞬时工具不计入 shell•N)
      if (event.type === "tool_progress" && event.toolName) {
        const label = displayToolAction(event.toolName, event.toolArgs);
        // 开始执行工具 → 思考信号结束(否则 tool pop 后回退显示「正在思考」);
        // 按 toolCallId 区分信号——连续工具互不干扰(前一个 tool_done 不误 pop 后一个)
        useStatusStore.getState().popSignal(sidRef.current, "request");
        useStatusStore.getState().pushSignal(sidRef.current, `tool:${event.toolCallId ?? "?"}`, label, undefined, { name: event.toolName, args: event.toolArgs });
        // 命令实时输出(bash 增量):按 toolCallId 累积成 tool_output 条目,展开区显示
        if (event.toolCallId && event.deltaText) {
          const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
          const target = msgs.find((m) => m.id === latestAiIdRef.current);
          if (target && target.role === "ai") {
            const idx = target.entries.findIndex((e: { kind: string; toolUseId?: string }) => e.kind === "tool_output" && e.toolUseId === event.toolCallId);
            const prev = idx >= 0 ? String((target.entries[idx] as { text?: string }).text ?? "") : "";
            // 超长输出只留尾部:避免巨型字符串拖慢渲染(完整输出仍在模型上下文与日志)
            const text = (prev + event.deltaText).slice(-MAX_LIVE_OUTPUT_CHARS);
            const entry = { kind: "tool_output" as const, toolUseId: event.toolCallId, text, timestamp: event.timestamp ?? Date.now(), source: "chat" as const };
            const merged = idx >= 0
              ? target.entries.map((e: { kind: string; toolUseId?: string }, i: number) => (i === idx ? entry : e))
              : [...target.entries, entry];
            useChatStore.getState().replaceAiEntriesById(sidRef.current, target.id, merged);
          }
        }
      }
      // tool done — 工具执行结束,pop 自己的工具信号;
      // 回合仍在 → 显示「正在处理」(中性等待态,消除状态栏空档;
      // 下一步 turn_start 转「等待模型响应」/ thinking 帧转「正在思考」/ 文本帧 pop)
      if (event.type === "tool_done") {
        useStatusStore.getState().popSignal(sidRef.current, `tool:${event.toolCallId ?? "?"}`);
        useStatusStore.getState().popSignalsByPrefix(sidRef.current, `tool:${event.toolCallId ?? "?"}/`);
        if (busyRef.current) useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.processing"));
      }
      if (event.type === "nested_tool" && event.parentToolCallId) {
        const signalId = `tool:${event.parentToolCallId}/${event.toolCallId ?? "?"}`;
        if (event.nestedPhase === "end") useStatusStore.getState().popSignal(sidRef.current, signalId);
        else if (event.toolName) useStatusStore.getState().pushSignal(sidRef.current, signalId, displayToolAction(event.toolName, event.toolArgs), undefined, { name: event.toolName, args: event.toolArgs });
        const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
        for (const msg of msgs) {
          if (msg.role !== "ai" || !msg.entries) continue;
          const entries = applyNestedToolEvent(msg.entries, event);
          if (entries.some((entry, i) => entry !== msg.entries[i])) useChatStore.getState().replaceAiEntriesById(sidRef.current, msg.id, entries);
        }
      }
      // tool_result — 工具执行结果(主进程 event-bridge 转发 toolResult 消息):
      // 按 toolCallId 追加 tool_result entry,渲染时关联到对应工具块显示结果
      if (event.type === "tool_result" && event.toolCallId) {
        const resultEntry = toolResultEntry(event, "chat");
        const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
        const target = msgs.find((m) => m.id === latestAiIdRef.current);
        if (target && target.role === "ai") {
          // 幂等:同 toolUseId 已存在则替换(防重复到达导致重复追加)
          const existingIdx = target.entries.findIndex((e: { kind: string; toolUseId?: string }) => e.kind === "tool_result" && e.toolUseId === event.toolCallId);
          const merged = existingIdx >= 0
            ? target.entries.map((e: { kind: string; toolUseId?: string }, i: number) => i === existingIdx ? resultEntry : e)
            : [...target.entries, resultEntry];
          useChatStore.getState().replaceAiEntriesById(sidRef.current, target.id, merged);
        }
      }
      // 自动压缩在后台进行：只更新轻量状态，不打断输入、不弹确认。
      if (event.type === "compacting") {
        useTabStore.getState().setSessionRunning(sidRef.current, true);
        busyRef.current = true;
        useStatusStore.getState().setCompacting(sidRef.current, true);
        useStatusStore.getState().pushSignal(sidRef.current, "compact", uiText("ui.ChatPanel.contextNeedsCompactionCompacting"));
      }
      // 自动压缩属于正在执行的回合，结束不改变 busy；手动压缩空闲起跑，结束需恢复空闲。
      if (event.type === "compaction_finished") {
        if (manualCompactingRef.current) {
          manualCompactingRef.current = false;
          busyRef.current = false;
          setBusy(false);
          useStatusStore.getState().setCompacting(sidRef.current, false);
          useStatusStore.getState().popSignal(sidRef.current, "compact");
          useTabStore.getState().setSessionRunning(sidRef.current, false);
        }
        latestAiIdRef.current = 0;
      }
      // error — 回合级错误(agent_error / stopReason=error):回合已结束 → 清 busy
      // (否则 SDK 错误回合 turn_start 设的 busy 残留,如打断抛 AbortError 后 Mint 无输出、按钮卡打断态);
      // 后续新回合 turn_start 会重新设 busy。插播错误信号 8s 后自动消失
      if (event.type === "error") {
        const info = classifyApiError(event.message);
        // 错误卡可能比 turn_end 先到，先结算当前轮次，避免工具短暂散回聊天流。
        if (event.operation !== "compaction" && busyRef.current && info.code !== "stopped") settleTurn("failed", event.timestamp);
        if (event.operation !== "compaction") setBusy(false);
        useStatusStore.getState().popSignal(sidRef.current, "request");
        // 清重试态:重试耗尽的最终失败会同时带来 error(错误卡)与 auto_retry_end(SDK 源码里
        // agent_end 先于 auto_retry_end),两条都清一遍,别让"正在重试"留在信号栈里等到下一回合冒出来
        useStatusStore.getState().popSignal(sidRef.current, "retry");
        // 清工具信号:打断时 bash 工具执行信号("sleep 90" 等)残留栈里,
        // 不清理则提示消失后回退显示残留的工具信号
        useStatusStore.getState().popSignalsByPrefix(sidRef.current, "tool:");
        // 打断(abort)是主动操作,按钮状态变化即反馈——不显示提示;
        // 真实错误(503/429/超时)归一化后停留 8s(状态栏);同时写入消息流持久卡片可重试
        // 主进程有的路径已把 AbortError 归一化为「已停止」；按分类结果判定，
        // 否则英文原文被改写后反而会出现一张「已停止」错误卡。
        // Its inline receipt resumes from the tool results. The generic error
        // card would offer to resend the entire original request.
        if (info.code === "empty_reply" && useChatStore.getState().messagesBySession[sidRef.current]
          ?.some(row => row.id === latestAiIdRef.current && row.emptyReply)) return;
        if (info.code !== "stopped") {
          useStatusStore.getState().pushSignal(sidRef.current, "error", info.message, 8000);
          showFlowError(event.operation === "compaction" ? "system" : "round", info.message, { tone: info.tone, ...(info.hint ? { hint: info.hint } : {}), ...(event.operation !== "compaction" && info.kind ? { errorKind: info.kind } : {}) });
        }
      }
      // retry_state — 排队与重连共用一条状态栏信号。
      // 重试期间**不出失败卡**(那不是最终失败),状态栏显「正在重连 N/M · X 秒后重试」;
      //   start → 入栈重试信号(同一 id 反复 push 只换文本,不堆叠);
      //   end → 出栈:成功回「正在处理…」(回合仍在,后续 turn_start 会接上「等待模型响应」);
      //         重试耗尽时由 agent_end 触发错误卡，此处只清态;
      //         被用户打断取消(Retry cancelled)只清态——打断是主动操作,不出卡
      if (event.type === "retry_state") {
        if (event.retryPhase === "start") {
          useStatusStore.getState().pushSignal(sidRef.current, "retry",
            retryStatusText(event.retryAttempt ?? 1, event.retryMaxAttempts ?? 1, event.retryDelayMs ?? 0, event.retryReason, event.retryElapsedSeconds));
        } else {
          useStatusStore.getState().popSignal(sidRef.current, "retry");
          if (event.retrySuccess && busyRef.current) {
            useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.processing"));
          }
        }
      }
      // custom 系统消息(委派完成/后台 shell/流程指令)→ 独立即时显示:
      // triggerTurn: false 注入,立即落盘 + 立即事件(带 streaming 标记,
      // loadSession 时被磁盘版本替代,不重复)
      // compacted 带 text（摘要卡）走同一条插入路径：实时显示这一张，重开会话时由磁盘的 compaction
      // 条目重建（见主进程 session-service）——摘要卡不再注入进模型上下文，两处显示同一份摘要
      if ((event.type === "custom_event" || event.type === "compacted") && event.text) {
        // 幂等:多 tab 的 ChatPanel 同时挂载都处理此事件——同一条通知
        // (同 Pi 落盘时间戳 + 同文本)只插入一次,防重复渲染
        const sysTs = event.timestamp ?? Date.now();
        const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
        const dup = msgs.some((m) => m.customType === event.customType && m.text === event.text && m.sysTs === sysTs);
        if (!dup) {
          // 通知不开回合:仅当没有进行中的回合(无输出块)时恢复 idle——
          // 回合内到达的通知(用户消息触发的回合)保持 busy 不打断
          // A notification may arrive while the model is waiting for its first byte.
          // It carries no run boundary and must not clear the active prompt.
          // 按 Pi 落盘时间戳有序插入:通知插到其时间点之后的第一条消息前,
          // 与 jsonl 落盘顺序一致(广播到达顺序 ≠ 落盘顺序,不能 append)
          useChatStore.getState().insertUserMsgAt(sidRef.current, {
            role: "user" as const, text: event.text, timestamp: Date.now(), streaming: true,
            customType: event.customType, details: event.details, sysTs,
          }, sysTs);
        }
        // 贴底跟随由 virtualizer anchorTo: "end" 原生处理
      }
      // context usage update
      if (event.type === "context_usage") {
        useStatusStore.getState().setCtxPct(sidRef.current, event.percentage || 0);
      }
    });
    const unsubExit = window.electronAPI.agent.onExit(({ runId }: { runId: string }) => {
      if (pendingSendRef.current?.awaitingChatId) {
        // 同一会话不同回合会复用 chatId；回包前的 exit 可能属于旧回合，不能据此取消待补发的停止。
        return;
      }
      if (!currentChatRef.current) {
        return;
      }
      if (runId !== currentChatRef.current) return;
      runStatusRevisionRef.current++;
      statusRevisionRef.current++;
      // 被打断的回合已退场 → 后续事件按新回合对待（防 stoppedRef 卡住把真正的
      // 后续回合全吞掉）；下面的 1.5s 过滤只管「不重复清理界面状态」
      abortedRunPendingRef.current = false;
      stoppedRef.current = false;
      if (pendingSendRef.current && !pendingSendRef.current.awaitingChatId) pendingSendRef.current = null;
      if (Date.now() - interruptAtRef.current < 1500) {
        setBusy(false);
        return;
      }
      clearPiRunSignals(sidRef.current);
      latestAiIdRef.current = 0;
      busyRef.current = false; setBusy(false);
      useStatusStore.getState().popSignal(sidRef.current, "request");
      // 重试信号同样不能留给下一回合:回合异常收尾(如 launchPrompt 的兜底 error/exit)时
      // auto_retry_end 可能不再到达,残留文本会在下次 busy 时冒出来
      useStatusStore.getState().popSignal(sidRef.current, "retry");
      useStatusStore.getState().popSignal(sidRef.current, "dialog");
      useStatusStore.getState().popSignalsByPrefix(sidRef.current, "tool:");
      onActivity?.();
      // 回合中点了详情面板的压缩按钮 → 等本回合结束后再执行，避免空闲压缩竞态。
      const pendingManual = pendingManualCompactRef.current;
      if (pendingManual) {
        pendingManualCompactRef.current = null;
        void runManualCompact(pendingManual);
      }
    });
    let sandboxStatusRevision = 0;
    let sandboxSubscribed = true;
    const applySandboxStatus = (data: Parameters<Parameters<typeof window.electronAPI.agent.onSandboxPreparation>[0]>[0]) => {
      const result = acceptSandboxPreparation(sandboxSessionStatusRef.current, data, sidRef.current, tabId, pendingFirstTurnRef.current);
      if (!result.accepted) return;
      sandboxStatusRevision++;
      sandboxSessionStatusRef.current = result.current;
      if (data.state === "preparing" || data.state === "stopping") {
        useStatusStore.getState().pushSignal(sidRef.current, "sandbox-session", uiText(data.state === "preparing" ? "ui.ChatPanel.preparingSandbox" : "ui.ChatPanel.finishingSandbox"));
      } else {
        useStatusStore.getState().popSignal(sidRef.current, "sandbox-session");
        if (data.state === "failed") useStatusStore.getState().pushSignal(sidRef.current, "error", uiText("ui.ChatPanel.sandboxPreparationFailed", { v0: data.error ?? "" }), 8000);
      }
    };
    const unsubSandbox = window.electronAPI.agent.onSandboxPreparation?.(applySandboxStatus) ?? (() => {});
    if (existingSid && window.electronAPI.agent.getSandboxPreparation) {
      const revision = sandboxStatusRevision;
      void window.electronAPI.agent.getSandboxPreparation(existingSid).then(snapshot => {
        if (!sandboxSubscribed || sandboxStatusRevision !== revision || sidRef.current !== existingSid || !snapshot) return;
        if (snapshot.state === "preparing" || snapshot.state === "stopping") {
          applySandboxStatus({ ...snapshot, sessionId: existingSid, state: "preparing" });
          if (snapshot.state === "stopping") applySandboxStatus({ ...snapshot, sessionId: existingSid });
        }
      }).catch(() => {});
    }
    // 内存压力下后台面板可能比 SDK 会话存活得更久，旧 chatId 会挡住恢复后的跨端回合。
    const unsubClosed = window.electronAPI.agent.onChatClosed?.(({ sessionId }) => {
      if (sessionId !== sidRef.current) return;
      currentChatRef.current = null;
      setCurrentRunId(null);
    });
    const unsubSid = window.electronAPI.agent.onChatSession(({ sessionId: realSid, chatId: eventChatId }) => {
      if (currentChatRef.current && eventChatId !== currentChatRef.current) return;
      if (!currentChatRef.current && (!existingSid || realSid !== existingSid)) return;
      if (sidRef.current && sidRef.current !== realSid) {
        // Migrate messages from temp ID to real session ID, then evict temp
        const tempMsgs = useChatStore.getState().messagesBySession[sidRef.current];
        if (tempMsgs) {
          useChatStore.getState().loadSession(realSid, tempMsgs);
          useChatStore.getState().evictSession(sidRef.current);
        }
        // 便签跟随迁移（临时 sid → 真实 sid）；须在 sidRef.current 更新前调用
        usePinStore.getState().migrateSession(sidRef.current, realSid);
        migrateModelSwitchNotices(sidRef.current, realSid);
        // 状态信号跟随临时 sid 迁移：清掉旧 key，真实 key 先恢复等待模型，后续实时事件再精确更新。
        useStatusStore.getState().reset(sidRef.current);
        // 清掉临时 sid 的 busy 标记(发送时按 temp 设置),再挂到真实 sid
        useTabStore.getState().setSessionRunning(sidRef.current, false);
        setSid(realSid);
        sidRef.current = realSid;
        useTabStore.getState().setSessionRunning(realSid, true);
        useStatusStore.getState().pushSignal(realSid, "request", uiText("ui.ChatPanel.waitingForModel"));
        if (sandboxSessionStatusRef.current?.sessionId === realSid) {
          useStatusStore.getState().pushSignal(realSid, "sandbox-session", uiText(sandboxSessionStatusRef.current.state === "preparing" ? "ui.ChatPanel.preparingSandbox" : "ui.ChatPanel.finishingSandbox"));
        }
        // 新会话创建前的等级选择(sid 为空时写不进缓存)→ 现在补写持久化
        if (pendingThinkingLevelRef.current) {
          window.electronAPI.sessionCache.write(realSid, { thinkingLevel: pendingThinkingLevelRef.current }).catch(() => {});
          pendingThinkingLevelRef.current = null;
        }
        // 权限模式同样补写真实 sid（临时 sid 阶段切换只进了 state/临时缓存，主进程 canUseTool
        // 按真实 sid 读——不补写则重启后恢复不到、会话内切换也读不到）
        if (!isMlinChatRef.current && window.electronAPI.platform !== "win32") window.electronAPI.sessionCache.write(realSid, { permissionMode: permissionModeRef.current }).catch(() => {});
        // 新会话重新跟随全局默认思考等级:"手动切过不再跟随"只限本会话生命周期,
        // 否则长驻 tab 实例一旦手动改过,设置里更新全局默认永远不生效。
        // 会话创建前的选择(manualThinkingSidRef=null)属本会话,不覆盖。
        if (userChangedThinkingRef.current && manualThinkingSidRef.current !== null && manualThinkingSidRef.current !== realSid) {
          userChangedThinkingRef.current = false;
          const g = useSettingsStore.getState().chatThinkingLevel;
          if (g) applyLevel(g);
        }
        if (isMlinChat) reportMlinSession(realSid);
        else onSessionCreated?.(realSid);
      } else if (!sidRef.current) {
        sidRef.current = realSid;
        setSid(realSid);
        useTabStore.getState().setSessionRunning(realSid, true);
        if (pendingThinkingLevelRef.current) {
          window.electronAPI.sessionCache.write(realSid, { thinkingLevel: pendingThinkingLevelRef.current }).catch(() => {});
          pendingThinkingLevelRef.current = null;
        }
        // 补写权限模式（与分支 1 对齐，防 sidRef 为空路径的同类缺口）
        if (!isMlinChatRef.current && window.electronAPI.platform !== "win32") window.electronAPI.sessionCache.write(realSid, { permissionMode: permissionModeRef.current }).catch(() => {});
        if (userChangedThinkingRef.current && manualThinkingSidRef.current !== null && manualThinkingSidRef.current !== realSid) {
          userChangedThinkingRef.current = false;
          const g2 = useSettingsStore.getState().chatThinkingLevel;
          if (g2) applyLevel(g2);
        }
        if (isMlinChat) reportMlinSession(realSid);
        else onSessionCreated?.(realSid);
      }
      // 首条消息会话已建立 → 关闭首轮窗口（ask 广播按真实 sid 过滤即可，见订阅处）
      pendingFirstTurnRef.current = false;
    });
    // 只同步本会话的供应商和模型，其他窗口的同一会话也能收到。
    const unsubModel = window.electronAPI.agent.onModelChanged(({ sessionId: modelSid, model, provider }) => {
      if (sidRef.current === modelSid && model) bindChoice({ model, provider });
    });
    // 主进程回传实际生效的思考等级（切模型后 SDK 会按模型能力推导/clamp）→
    // 界面按真实值显示，避免"下拉显示最高、实际 off"
    const unsubLevel = window.electronAPI.agent.onThinkingLevelChanged(({ sessionId: lvlSid, level, available }) => {
      if (sidRef.current && sidRef.current !== lvlSid) return;
      if (!sidRef.current && existingSid && lvlSid !== existingSid) return;
      if (!level) return;
      if (available && available.length > 0) setThinkingLevels(available);
      // 与用户所选不同 = 被模型能力裁剪(或按模型设置覆盖),记录实际值供界面说明
      const desired = desiredThinkingRef.current ?? thinkingLevelRef.current;
      // A model switch can echo the previous run's effort after the user has
      // already chosen the next one. Adapt that choice to the new capabilities.
      if (turnRef.current.phase === "interrupted" && manualThinkingSidRef.current === lvlSid) {
        applyLevel(desired, available?.length ? available : undefined);
        return;
      }
      setCappedThinkingLevel(level === desired ? null : level);
      setThinkingLevel((prev) => (prev === level ? prev : level));
    });
    // 常规 SDK 广播只报告实际生效值。只有远程操作明确写入本会话后，才更新下次发送的选择。
    const unsubRemote = window.electronAPI.agent.onRemoteSettingsChanged?.(({ sessionId, revision, thinkingLevel: level, model, provider }) => {
      if (!sessionId || sidRef.current !== sessionId || !revision || (!level && !model)) return;
      const version = ++thinkingSelectionVersion.current;
      void window.electronAPI.sessionCache.read(sessionId).then(cache => {
        if (sidRef.current !== sessionId || version !== thinkingSelectionVersion.current || !cache?.thinkingLevel) return;
        // 后到的旧回执不得覆盖桌面手选。模型切换还要核对供应商，避免同名模型混淆。
        // contextUsage 等非档位字段也会推进缓存版本，因此校验下限与具体值。
        if (cache.updatedAt < revision || (level && cache.thinkingLevel !== level)) return;
        if (model && (cache.model !== model || cache.provider !== provider)) return;
        sessionThinkingOwnedRef.current = true;
        userChangedThinkingRef.current = true;
        manualThinkingSidRef.current = sessionId;
        desiredThinkingRef.current = thinkingLevelRef.current = cache.thinkingLevel;
        setCappedThinkingLevel(null);
        setThinkingLevel(cache.thinkingLevel);
      }).catch(() => {});
    });
    const unsubPermission = window.electronAPI.agent.onPermissionModeChanged(({ sessionId: permissionSid, mode }) => {
      if (isMlinChatRef.current) return;
      if (sidRef.current && sidRef.current !== permissionSid) return;
      if (!sidRef.current && existingSid && permissionSid !== existingSid) return;
      sessionPermissionOwnedRef.current = true;
      permissionModeRef.current = mode;
      setPermissionMode(mode);
    });
    const unsubCtxUsage = window.electronAPI.agent.onContextUsage(({ chatId: ctxChatId, percentage, maxTokens }) => {
      if (!currentChatRef.current) return;
      if (ctxChatId !== currentChatRef.current) return;
      // percentage: null = 压缩后尚无新回复(显示"—");undefined = 仅更新窗口,百分比保持原值
      const pct = percentage === undefined ? undefined : percentage === null ? null : Math.round(percentage);
      // maxTokens = 当前模型的上下文窗口(改模型参数后随之变化,hover 显示)
      useStatusStore.getState().setCtxPct(sidRef.current, pct, maxTokens ?? undefined);
      if (sidRef.current && !sidRef.current.startsWith("__new_")) {
        window.electronAPI.sessionCache.write(sidRef.current, { contextUsage: pct }).catch(() => {});
      }
    });
    return () => {
      thinkingSelectionVersion.current++;
      sandboxSubscribed = false; unsub(); unsubExit(); unsubSid(); unsubClosed?.(); unsubSandbox(); unsubModel(); unsubLevel(); unsubRemote?.(); unsubPermission(); unsubCtxUsage();
      // 仅清理临时会话或已空闲会话的运行态标记；若会话仍在主进程后台执行，不得卸载时误标为已停止
      if (sidRef.current && (sidRef.current.startsWith("__new_") || !busyRef.current)) {
        useTabStore.getState().setSessionRunning(sidRef.current, false);
      }
      useStatusStore.getState().reset(sidRef.current);
    };
  }, []);

  // 自动压缩状态兜底：只静默复位显示，不打断后台压缩，也不向用户弹错误。
  useEffect(() => {
    if (!compacting) return;
    const timer = setTimeout(() => {
      useStatusStore.getState().setCompacting(sidRef.current, false);
      useStatusStore.getState().popSignal(sidRef.current, "compact");
      console.warn("[ChatPanel] compaction status timed out after 120s");
    }, 120_000);
    return () => clearTimeout(timer);
  }, [compacting]);

  // 忙碌态兜底（O3）：busy 为真时每 5s 问一次主进程「这个会话还在占着吗」，连续 2 次报空闲才清
  //（≈10s 宽限，见 chat-utils.stepBusyProbe）。为什么需要它：界面 busy 全靠事件推演，丢一条
  // turn_end / agent_end 就卡在忙碌态（历史多次），而事件是没法补发的——只能拿主进程的登记去对账。
  // 清理动作与打断路径一致（busyRef + store + 回合信号）；**只清忙碌态这一项**，
  // abortedRunPendingRef/stoppedRef 等状态机字段各有主人，不在兜底职责内。
  // 临时 __new_* 会话不探测：主进程查不到这个 id（真实 id 在 SDK 侧生成），探测恒为空闲，
  // 查两次就会把「新会话首条消息正在跑」误清。退出条件是三个：非 busy（依赖变化即清理）、
  // 组件卸载、会话切换（sid 变化 → 依赖变化 → 清理重开，计数从头数）。
  useEffect(() => {
    if (!busy || sid.startsWith("__new_")) return;
    let consecutiveIdle = 0;
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => { stopped = true; if (timer !== null) clearInterval(timer); };
    // sdkIdle 只用于排查、不参与判定：主进程报忙而 SDK 报空闲的**持续**错配，是「本进程回合登记未清」
    // 那类的签名——本兜底清不了它（判定只看 busy），但至少让它在日志里看得见，而不是无声卡住。
    let mismatchStreak = 0;
    let mismatchLogged = false;
    const probe = async () => {
      let state: { busy: boolean; sdkIdle: boolean };
      try {
        state = await window.electronAPI.agent.busyState(sid);
      } catch (e) {
        // 查询失败不推进计数：IPC 异常不该被当成「主进程说空闲」
        console.error("[ChatPanel] 忙碌态兜底查询失败:", e);
        return;
      }
      if (stopped) return;
      const step = stepBusyProbe(consecutiveIdle, state.busy);
      consecutiveIdle = step.consecutiveIdle;
      // 同一个「连续 2 次」口径：单次错配可能只是状态切换的瞬间（主进程先登记、SDK 后置运行标志）
      mismatchStreak = state.busy && state.sdkIdle ? mismatchStreak + 1 : 0;
      if (!mismatchLogged && mismatchStreak >= BUSY_PROBE_CLEAR_STREAK) {
        mismatchLogged = true;
        console.warn(`[chat] 忙碌态错配：主进程报忙、SDK 报空闲（连续 ${mismatchStreak} 次探测）session=${sid}——回合登记未清那类，本兜底不清它（判定只看 busy），留日志供排查`);
      }
      if (!step.clear) return;
      // 清完立刻停：不等 busy 变假后依赖触发的清理，避免 "清理还没渲染、定时器又探一次" 重复记账
      stop();
      console.warn(`[chat] 忙碌态兜底触发：主进程连续 ${BUSY_PROBE_CLEAR_STREAK} 次报会话空闲，已清理界面忙碌态（session=${sid} sdkIdle=${state.sdkIdle}）——若频繁出现，说明有事件在丢失`);
      busyRef.current = false;
      setBusy(false);
      clearPiRunSignals(sid);
    };
    timer = setInterval(() => { void probe(); }, BUSY_PROBE_INTERVAL_MS);
    return stop;
  }, [busy, sid]);

  // 打开会话（0 → N 条）贴底：virtualizer.scrollToIndex 官方 API——
  // scrollState 在测量变化时持续校正对齐直到稳定(库原生处理估算→实测,正规手段)。
  // 流式跟随由 anchorTo: "end" 自动处理(在底部时内容增长保持贴底),不再手动贴底。
  // 依赖 scrollEl:首次渲染时 scrollEl 为 null,scrollToIndex 会 no-op(找不到滚动元素),
  // 等 attachScrollRef 绑定后(state 更新触发重渲染)再贴
  const prevMsgCountRef = useRef(0);
  useEffect(() => {
    if (messages.length > 0 && prevMsgCountRef.current === 0 && scrollEl) {
      // 打开会话:先滚到估算底,后续测量推进由上方 totalSize effect 自动贴底跟进
      // (每次 totalSize 变化都贴,测量多久都最终精确——不再等收敛/多点贴底)
      autoScrollRef.current = true;
      scrollEl.scrollTo({top:scrollEl.scrollHeight,behavior:"instant"});
      tailMotion.request();
      prevMsgCountRef.current = messages.length;
    }
    // scrollEl 未就绪时不更新 prevMsgCountRef——等就绪后 effect 重跑再贴底
  }, [messages, tailMotion, scrollEl]);

  // ── Session cache ────────────────────────────────
  useEffect(() => {
    // 切换会话：两个标记都重置——恢复完成前不写缓存（防未就绪值覆盖）、也不跟随全局
    permissionHydratedRef.current = false;
    sessionPermissionOwnedRef.current = false;
    sessionModelOwnedRef.current = !existingSid;
    sessionThinkingOwnedRef.current = !existingSid;
    if (!existingSid) { permissionHydratedRef.current = true; sessionHydrationRef.current = Promise.resolve(); return; }
    const beforeRead = choiceRef.current;
    const hydration = window.electronAPI.sessionCache.read(existingSid).then((cache) => {
      if (sidRef.current !== existingSid) return;
      if (cache) {
        // 保留旧只读限制。等待读取的首条消息可能先于 React 下一次渲染发出。
        if (!isMlinChatRef.current && cache.permissionMode) {
          sessionPermissionOwnedRef.current = true;
          const m = cache.permissionMode;
          const restored = m === "full" || m === "bypassPermissions" ? "full"
            : m === "auto-review" || m === "auto_review" ? "auto-review"
              : m === "readonly" || m === "restricted" || m === "sandbox" ? "readonly"
                : "standard";
          permissionModeRef.current = restored;
          setPermissionMode(restored);
        }
        if (cache.model && choiceRef.current === beforeRead) bindChoice({ model: cache.model, provider: cache.provider });
        if (cache.contextUsage !== null && cache.contextUsage > 0) pendingCtxRef.current = cache.contextUsage; // 暂存,消息加载完成后再应用
        // 恢复本会话持久化的思考等级:标为"已选过",全局设置不再覆盖;并按模型能力自适应显示
        if (cache.thinkingLevel && manualThinkingSidRef.current !== existingSid) {
          sessionThinkingOwnedRef.current = true;
          userChangedThinkingRef.current = true;
          desiredThinkingRef.current = cache.thinkingLevel;
          applyLevel(cache.thinkingLevel);
        }
      }
    }).catch(() => {}).finally(() => {
      permissionHydratedRef.current = true;
      // 恢复建议需核对会话模型，聊天记录无需等待它。
      if (sidRef.current === existingSid) setRestoringPrediction(false);
    });
    sessionHydrationRef.current = hydration;
    // 打开会话即同步「该模型支持的思考等级 + 当前生效等级」——广播只在切模型/发消息时触发,
    // 只靠广播的话刚打开会话、还没发消息前下拉仍是完整 7 档
    window.electronAPI.agent.getThinkingLevels(existingSid).then((info) => {
      if (!info || sidRef.current !== existingSid || choiceRef.current !== beforeRead) return;
      if (info.available && info.available.length > 0) setThinkingLevels(info.available);
      if (info.level && manualThinkingSidRef.current !== existingSid) setThinkingLevel((prev) => (prev === info.level ? prev : info.level!));
    }).catch(() => {});
  }, [existingSid]);

  useEffect(() => {
    permissionModeRef.current = permissionMode;
    if (isMlinChat || window.electronAPI.platform === "win32") return;
    // 恢复完成前不写：否则未就绪的初始值会把磁盘上的会话级权限覆盖掉（见 permissionHydratedRef）
    if (!permissionHydratedRef.current) return;
    // 仅真实会话 id 才写缓存：新会话在发首条消息前的 sid 是 __new_xxx 临时 id，
    // 写入临时 key 主进程读不到（真实 id 由 onChatSession 回绑时补写，见下）
    if (sidRef.current && !sidRef.current.startsWith("__new_")) {
      window.electronAPI.sessionCache.write(sidRef.current, { permissionMode }).catch(() => {});
    }
  }, [isMlinChat, permissionMode]);

  // 全局默认权限模式异步到达后，若本会话没有自己的持久化值则跟随（新建会话场景：
  // 首帧的 globalPermissionMode 可能还是 store 默认 standard，真实值到达后同步一次）
  useEffect(() => {
    if (isMlinChat) return;
    if (!permissionHydratedRef.current) return;
    if (sessionPermissionOwnedRef.current) return;
    if (!globalPermissionMode) return;
    setPermissionMode(globalPermissionMode);
  }, [isMlinChat, globalPermissionMode, existingSid]);

  useSandboxDraftPrewarm({ active: active && !isMlinChat && !deferSandboxPrewarm, projectPath, tabId, permissionMode, existingSid, sidRef, permissionModeRef, pendingFirstTurnRef, sessionHydrationRef, sandboxDraftTokenRef, permissionChangePendingRef });

  // 按当前模型同步「支持的思考等级」——不依赖会话是否创建(会话要等首条消息才存在),
  // 所以直接按模型 ID 查:新建会话、恢复会话、下拉切模型三种场景都能立即收敛档位列表
  const supportModelId = chatModel || storeModel;
  useEffect(() => {
    if (!supportModelId) return;
    let cancelled = false;
    window.electronAPI.agent.getModelThinkingSupport(supportModelId, providerId).then((levels) => {
      if (cancelled) return;
      const supported = levels && levels.length > 0 ? levels : null;
      setThinkingLevels(supported);
      if (!supported) return;
      // 关键：不只收敛选项，选中值也要自适应——否则全局设了模型不支持的档位时，
      // 下拉找不到对应中文名会直接显示英文原名（如 "minimal"）
      // 显式传入 supported：ref 此时还是旧值，传了才能保证页面加载时就完成自适应
      applyLevel(desiredThinkingRef.current ?? thinkingLevelRef.current, supported);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [supportModelId, providerId, applyLevel]);

  // ── Send ───────────────────────────────────────────

  /** 主进程确认无产出撤回后，把页面同步到该分支；新消息已开始时不覆盖它的乐观气泡。 */
  const applyStopRewind = useCallback(async (
    result: { rewound: boolean; stopTimedOut?: boolean; resumable?: boolean },
    sourceMsgId: number | undefined,
    stoppedSid: string,
    stopVersion: number,
    generation: number | undefined,
  ) => {
    if (sidRef.current !== stoppedSid || generation !== stopGeneration.current) return;
    if (!result.stopTimedOut) {
      stoppedRef.current = false;
      setBusy(false);
      setChatQueue(current => current?.sessionId === stoppedSid ? undefined : current);
    }
    if (result.stopTimedOut) {
      useStatusStore.getState().popSignal(stoppedSid, "stopping");
      busyRef.current = true;
      setBusy(true);
      useStatusStore.getState().pushSignal(stoppedSid, "error", uiText("ui.ChatPanel.stoppingIsNotCompleteThisSessionIs"), 10000);
      return;
    }
    if (useStatusStore.getState().bySession[stoppedSid]?.signals.some(signal => signal.id === "stopping")) {
      applyPiRunStatus(stoppedSid, { type: "turn_end", outcome: "cancelled" });
    }
    if (!result.rewound) {
      if (result.resumable && activeRef.current && !busyRef.current) {
        const rows = useChatStore.getState().messagesBySession[stoppedSid] ?? [];
        transition({ phase: "interrupted", sessionId: stoppedSid, turnId: interruptedAssistant(rows) });
      }
      return;
    }
    const store = useChatStore.getState();
    if ((store.msgIdBySession[stoppedSid] ?? 0) > stopVersion) return;
    if (sourceMsgId != null) {
      store.truncateFrom(stoppedSid, sourceMsgId);
      pendingUserBubbleRef.current = pendingUserBubbleRef.current.filter((item) => item.id < sourceMsgId);
      return;
    }
    // 本窗口没有发送气泡（例如恢复运行中的会话后按停止）：从磁盘读取真实分支。
    try {
      const history = await window.electronAPI.conv.messages(stoppedSid, projectPath || getWorkspaceDir());
      if (sidRef.current !== stoppedSid || (useChatStore.getState().msgIdBySession[stoppedSid] ?? 0) > stopVersion) return;
      useChatStore.getState().evictSession(stoppedSid);
      useChatStore.getState().loadSession(stoppedSid, mapSessionMessages(history));
    } catch (e) {
      console.error("[chat] 打断撤回后重载页面失败:", e);
    }
  }, [projectPath]);

  const dismissTurnPrompts = useCallback((sessionId: string) => {
    for (const [id, ask] of Object.entries(useAskStore.getState().asks)) {
      if (ask.sessionId === sessionId) {
        window.electronAPI.agent.respondAsk(id, null);
        useAskStore.getState().clearAsk(id);
      }
    }
  }, []);

  // Common Pi transport. Only sendText owns user bubbles, drafts, attachments and FIFO.
  const launchTurn = useLaunchTurn({
    projectPath,
    projectId,
    thinkingLevel,
    chatModel,
    providerId,
    tabId,
    isMlinChat,
    reportMlinSession,
    onFirstSendReceipt,
    applyStopRewind,
    transition,
    setBusy,
    setCurrentRunId,
    showFlowError,
    pendingSendRef,
    pendingManualCompactRef,
    sidRef,
    runStatusRevisionRef,
    statusRevisionRef,
    busyRef,
    pendingFirstTurnRef,
    currentChatRef,
    pendingModel,
    permissionChangePendingRef,
    sessionHydrationRef,
    memoryHydration,
    activeRef,
    choiceRef,
    sessionModelOwnedRef,
    sessionThinkingOwnedRef,
    permissionModeRef,
    awaitingModel,
    memoryModeRef,
    abortedRunPendingRef,
    stoppedRef,
    nextContinuation,
    desiredThinkingRef,
    thinkingLevelRef,
  });

  const resumeTurn = (emptyReplyId?: number) => {
    const state = turnRef.current;
    if (!activeRef.current || busyRef.current || state.phase === "resuming" || sidRef.current !== sid) return;
    const interrupted = state.phase === "interrupted" && state.sessionId === sid;
    const rows: ChatMessage[] = useChatStore.getState().messagesBySession[sid] ?? [];
    const fromEmpty = emptyReplyId !== undefined && rows.at(-1)?.id === emptyReplyId && rows.at(-1)?.emptyReply;
    if (emptyReplyId !== undefined ? !fromEmpty : !interrupted && !recoverableCheckpoint) return;
    // A checkpoint from an earlier task must never hijack a new main-thread answer.
    let start = rows.length - 1;
    for (; start >= 0; start--) {
      const row = rows[start]!;
      if (row.role === "user" && (!row.customType || row.details?.startsExecution)) break;
    }
    const currentTask = checkpoint && checkpoint.updated >= (rows[start]?.timestamp ?? 0) &&
      rows.slice(start + 1).some(row => row.entries?.some(entry => entry.kind === "tool_use" && entry.name === "task"));
    const turnId = fromEmpty ? interruptedAssistant(rows) : interrupted ? state.turnId : currentTask ? interruptedAssistant(rows) : undefined;
    transition({ phase: "resuming", sessionId: sid, turnId });
    nextContinuation.current = turnId;
    latestAiIdRef.current = 0;
    interruptAtRef.current = 0;
    stoppedRef.current = false;
    autoScrollRef.current = true;
    scrollToBottom(true);
    void launchTurn(sid, "", [], null, { skipAppend: true }, {
      ...(turnId ? { continuationOfTurnId: turnId } : {}),
      ...(!fromEmpty && (!interrupted || currentTask) && recoverableCheckpoint ? { taskCheckpointId: recoverableCheckpoint } : {}),
    });
  };

  const sendText = useCallback(async (text: string, opts?: { skipAppend?: boolean; sourceMsgId?: number; afterRewind?: boolean; forceNewTurn?: boolean; omitImages?: boolean; onAccepted?: () => void; queueWhenBusy?: boolean }) => {
    // 上一次发送尚未拿到 chatId（或正补发停止）时先排队；回包后按实时 busyRef 决定插话/新回合。
    // 直接 return 会吞掉用户刚发的消息。
    const previousPending = pendingSendRef.current;
    const initialSid = sidRef.current;
    if (previousPending?.awaitingChatId) await previousPending.ready;
    while (permissionChangePendingRef.current) await permissionChangePendingRef.current;
    if (sidRef.current !== initialSid && sidRef.current !== previousPending?.resolvedSessionId) return;
    const sendSessionId = resolveSendSessionId(existingSid, previousPending?.resolvedSessionId, sidRef.current);
    // 错误卡片重试(sourceMsgId):原文与附件以失败消息气泡为准——此时输入框可能已清空/改写,
    // 重发必须还原当时的附件(图片 dataUrl 等)
    let retryMsg: ChatMessage | null = null;
    if (opts?.sourceMsgId != null) {
      const stored = useChatStore.getState().messagesBySession[sidRef.current] || [];
      retryMsg = stored.find((m) => m.id === opts.sourceMsgId && m.role === "user") || null;
      if (!retryMsg) {
        // 气泡已被会话切换/裁剪移除；不能误用当前输入框的内容与附件。
        useStatusStore.getState().pushSignal(sidRef.current, "error", uiText("ui.ChatPanel.theOriginalPromptChangedReopenThisSession"), 8000);
        return;
      }
    }
    const msg = (retryMsg ? (retryMsg.text ?? "") : text).trim();
    const activeAttaches = retryMsg ? (retryMsg.attaches ?? []).map(file => ({ ...file })) : attaches;
    if (retryMsg && !opts?.omitImages) {
      for (const file of activeAttaches) {
        if (file.kind !== "image" || file.dataUrl || !file.path) continue;
        file.dataUrl = await window.electronAPI.file.readUpload(file.path).catch(() => null) ?? "";
        if (sidRef.current !== initialSid || !useChatStore.getState().messagesBySession[initialSid]?.includes(retryMsg)) return;
      }
    }
    if (!msg && activeAttaches.length === 0) return;

    // 只有成功编码的图片才作为图像传给模型；其余图片保留路径并明确提示模型按需读取。
    // SVG 的 image/svg+xml 不符合当前图像编码格式，不能只显示路径标签却漏掉读取提示。
    const { images, imageCount } = encodeAttachedImages(activeAttaches, opts?.omitImages);
    const hasPathOnlyImage = imageCount > images.length;

    // Build agent message with numbered markers
    const parts: string[] = [];
    activeAttaches.forEach((a, i) => {
      const tag = a.kind === "image" ? "Image" : "File";
      parts.push(`[${tag} #${i + 1}: ${a.path}]`);
    });
    if (hasPathOnlyImage) {
      parts.push(images.length === 0 ? IMAGE_PATH_ONLY_NOTE : IMAGE_PARTIAL_PATH_NOTE);
    }
    if (msg) parts.push(msg);
    const agentText = parts.join("\n");

    if (opts?.queueWhenBusy && sendSessionId && (busyRef.current || busy || pendingQueue.length > 0)) {
      const id = crypto.randomUUID();
      const item: PendingChatMessage = {
        id, text: msg, filenames: activeAttaches.map(file => file.name),
        attaches: activeAttaches.map(historyAttachment), submitting: true,
      };
      setChatQueue(current => ({
        sessionId: sendSessionId,
        items: [...(current?.sessionId === sendSessionId ? current.items : EMPTY_QUEUE), item],
      }));
      scrollToBottom(true);
      try {
        if (await window.electronAPI.agent.queueMessage(sendSessionId, {
          text, prompt: agentText, attaches: activeAttaches, images: images.length ? images : undefined,
        }, id)) {
          if (sidRef.current === sendSessionId || sidRef.current === initialSid) {
            setAttaches(current => current.filter(file => !activeAttaches.includes(file)));
          }
          opts.onAccepted?.();
          return;
        }
      } catch (error) {
        console.warn("[chat] 无法加入待发消息", error);
      }
      setChatQueue(current => current?.sessionId === sendSessionId
        ? { ...current, items: current.items.filter(item => item.id !== id) } : current);
      toast(uiText("ui.ChatInput.queueSendFailed"));
      return;
    }
    // 新会话已在发送首条消息时，只允许同一会话接收后续消息。
    if (busyRef.current && !sendSessionId) return;
    let firstWorkspaceKey:string|undefined;
    if (!sendSessionId && projectId && workspaceChoice.kind!=="local") {
      if(workspacePreparing.current)return;
      const signature=JSON.stringify(workspaceChoice);
      workspacePreparing.current=true;setPreparingWorkspace(true);
      try {
        const cached=preparedWorkspace.current;
        if(cached?.scope===workspaceDraftScope && cached.signature===signature)firstWorkspaceKey=cached.key;
        else {
          if(workspaceRequest.current?.scope!==workspaceDraftScope||workspaceRequest.current.signature!==signature)workspaceRequest.current={scope:workspaceDraftScope,signature,id:crypto.randomUUID()};
          const target=await window.electronAPI.project.workspacePrepare(projectId,workspaceChoice,workspaceRequest.current.id);
          if(workspaceScope.current!==workspaceDraftScope||sidRef.current!==initialSid||!activeRef.current)return;
          if(!target.key)throw Error("Workspace unavailable");
          firstWorkspaceKey=target.key;
          preparedWorkspace.current={scope:workspaceDraftScope,signature,key:target.key};
        }
      } catch(error){toast(error instanceof Error?error.message:String(error));return}
      finally {workspacePreparing.current=false;setPreparingWorkspace(false)}
    }
    clearContinuation();
    if (recoverableCheckpoint) setDismissedCheckpoint({ sessionId: sidRef.current, id: recoverableCheckpoint });
    interruptAtRef.current = 0;
    dismissTurnPrompts(sidRef.current);

    const ts = Date.now();
    // 编辑重发/错误重试(skipAppend):气泡已存在,不再 append 新气泡
    let sentMsgId: number | null = null;
    if (!opts?.skipAppend) {
      sentMsgId = useChatStore.getState().appendUserMsg(sidRef.current, { role: "user", text: msg || undefined, attaches: activeAttaches.map(historyAttachment), timestamp: ts });
      opts?.onAccepted?.();
    } else if (retryMsg) {
      sentMsgId = retryMsg.id;
    }
    // 入队 + 清旧 id:复用的气泡(编辑重发/错误重试)身上可能挂着**上一条**条目的 id——
    // 那条条目随重发已失效(被撤回、或重发后不在当前分支上),留着会让第二次编辑撤到旧节点而报
    // 「目标消息不在当前对话分支上」。清空后气泡回到「未认领」,本次新条目落盘后重新认领它
    // (见 chat-utils.claimEntryBubble)。
    if (sentMsgId != null) {
      if (opts?.skipAppend) useChatStore.getState().setMessageEntryId(sidRef.current, sentMsgId, undefined);
      pendingUserBubbleRef.current.push({ id: sentMsgId, ts });
    }
    // 首条消息:输入卡片从居中平滑下移到底部(FLIP)
    if (!messages.length && !sendSessionId) {
      startCardLeave();
    }
    // 新用户消息 → 重置输出段块状态(steer 插话不触发 turn_start 时兜底)
    latestAiIdRef.current = 0;
    if (!opts?.skipAppend) {
      setAttaches([]);
    }
    // 复用旧提问气泡（编辑、重新生成、错误重试）也是真实的新发送：解除上轮停止门卫、
    // 更新会话活动时间并滚到新回答位置，随后走同一套 busy/状态栏/流式事件流程。
    onActivity?.();
    stoppedRef.current = false; autoScrollRef.current = true; scrollToBottom(true);

    if (sentMsgId != null && imageCount > 0) {
      useChatStore.getState().setImagesPathOnly(sidRef.current, sentMsgId, images.length === 0);
    }

    // Mint 输出期间发送消息 → steer 插话，不需新建会话
    if (sendSessionId && shouldSteerSend({ forceNewTurn: opts?.afterRewind || opts?.forceNewTurn, busy: busyRef.current, chatId: currentChatRef.current, existingSession: true })) {
      steeringRef.current = true;
      try {
        await window.electronAPI.agent.steer(sendSessionId, agentText, images.length > 0 ? images : undefined, tabId);
      } catch {
        steeringRef.current = false;
        const errText = uiText("ui.ChatPanel.sendFailedCheckYourConnectionAndTry");
        useStatusStore.getState().pushSignal(sidRef.current, "error", errText, 8000);
        if (sentMsgId != null) showFlowError("send", errText, { sourceMsgId: sentMsgId, anchorMsgId: sentMsgId, tone: "warn" });
      }
      return;
    }

    await launchTurn(sendSessionId, agentText, images, sentMsgId, opts, undefined, firstWorkspaceKey);
  }, [busy, attaches, existingSid, projectId,workspaceChoice,workspaceDraftScope, dismissTurnPrompts, pendingQueue.length, scrollToBottom, recoverableCheckpoint, launchTurn, clearContinuation]);


  const restoreQueuedDraft = useRef<((draft: ChatQueueDraft) => void) | null>(null);
  const pendingQueueActions = useRef(new Set<string>());
  const handleQueueAction = useCallback(async (id: string, action: ChatQueueAction) => {
    if (pendingQueueActions.current.has(id)) return;
    const sessionId = sidRef.current;
    pendingQueueActions.current.add(id);
    try {
      const result = await window.electronAPI.agent.actOnChatQueue(sessionId, id, action);
      if (sidRef.current !== sessionId) return;
      if (result === false && action !== "guide") toast(uiText("ui.ChatInput.queueActionFailed"));
      if (action === "edit" && typeof result === "object") restoreQueuedDraft.current?.(result);
      if (action === "guide" && result === true) dismissTurnPrompts(sessionId);
    } catch {
      toast(uiText("ui.ChatInput.queueActionFailed"));
    } finally {
      pendingQueueActions.current.delete(id);
    }
  }, [dismissTurnPrompts]);

  // ── 消息流错误卡片操作(3.5) ──────────────────────────
  const handleDismissError = useCallback((card: FlowErrorCard) => {
    useChatStore.getState().dismissFlowError(sidRef.current, card.id);
  }, []);
  // 重试 = 重发卡片锚定的用户消息(原文本+附件;skipAppend 不新增气泡);
  // 卡片先移除——重发若再次失败,showFlowError 会重新落一张卡
  const handleRetryError = useCallback((card: FlowErrorCard) => {
    useChatStore.getState().dismissFlowError(sidRef.current, card.id);
    if (card.sourceMsgId == null) return;
    sendText("", { skipAppend: true, sourceMsgId: card.sourceMsgId, forceNewTurn: true, afterRewind: card.afterRewind });
  }, [sendText]);

  const handleRecoverImages = useCallback(async (card: FlowErrorCard) => {
    const source = (useChatStore.getState().messagesBySession[sidRef.current] || []).find((msg) => msg.id === card.sourceMsgId && msg.role === "user");
    if (!source?.entryId) {
      showFlowError("system", uiText("ui.ChatPanel.couldNotLocateTheFailedPromptReopen"), { anchorMsgId: card.anchorMsgId });
      return;
    }
    try {
      const result = await window.electronAPI.agent.imageRetryCandidates(sidRef.current, source.entryId, projectPath || getWorkspaceDir());
      if (!result.ok) throw new Error(result.error || uiText("ui.ChatPanel.couldNotReadHistoricalImages"));
      const currentImageCount = (source.attaches ?? []).filter((attachment: AttachItem) => attachment.kind === "image").length;
      if (!result.candidates?.length && currentImageCount === 0) {
        showFlowError("system", uiText("ui.ChatPanel.noHistoricalImagesToCleanUpReduce"), { anchorMsgId: card.anchorMsgId });
        return;
      }
      setImageRecovery({ mode: "retry", card, candidates: result.candidates ?? [], currentImageCount });
    } catch (error) {
      showFlowError("system", error instanceof Error ? error.message : uiText("ui.ChatPanel.couldNotReadHistoricalImages"), { anchorMsgId: card.anchorMsgId });
    }
  }, [projectPath, showFlowError]);

  const reloadAfterImageMutationFailure = useCallback(async (message: string): Promise<null> => {
    const activeSid = sidRef.current;
    try {
      const history = await window.electronAPI.conv.messages(activeSid, projectPath || getWorkspaceDir());
      if (sidRef.current === activeSid && history.length > 0) {
        useChatStore.getState().evictSession(activeSid);
        useChatStore.getState().loadSession(activeSid, mapSessionMessages(history));
      }
    } catch (error) {
      console.error("[chat] 图片整理失败后重新加载会话也失败:", error);
    }
    setImageRecovery(null);
    useStatusStore.getState().pushSignal(activeSid, "error", uiText("ui.ChatPanel.reopenThisSessionBeforeSendingAgain", { v0: appMessage(message) }), 10000);
    return null;
  }, [projectPath]);

  const confirmImageRecovery = useCallback(async (entryIds: string[], omitCurrentImages: boolean): Promise<string | null> => {
    const recovery = imageRecovery;
    if (!recovery) return uiText("ui.ChatPanel.imageCleanupDialogClosed");
    const source = (useChatStore.getState().messagesBySession[sidRef.current] || []).find((msg) => msg.id === recovery.card.sourceMsgId && msg.role === "user");
    if (!source?.entryId) return uiText("ui.ChatPanel.theFailedPromptChangedReopenThisSession");
    const result = await window.electronAPI.agent.prepareImageRetry(sidRef.current, source.entryId, entryIds, omitCurrentImages, projectPath || getWorkspaceDir());
    if (!result.ok) return result.reloadRequired ? reloadAfterImageMutationFailure(result.error || uiText("ui.ChatPanel.cleanupFailed")) : result.error || uiText("ui.ChatPanel.cleanupFailedTryAgain");
    useChatStore.getState().markImagesStripped(sidRef.current, entryIds);
    useChatStore.getState().truncateAfter(sidRef.current, source.id);
    useChatStore.getState().dismissFlowError(sidRef.current, recovery.card.id);
    setImageRecovery(null);
    void sendText("", { skipAppend: true, sourceMsgId: source.id, forceNewTurn: true, afterRewind: true, omitImages: omitCurrentImages });
    return null;
  }, [imageRecovery, projectPath, reloadAfterImageMutationFailure, sendText]);

  // 新建会话空态欢迎语：按会话 ID 稳定随机抽取（1B / 2C / 3A），同一会话内不抖动
  const emptyGreetingIdx = useMemo(() => Math.floor(Math.random() * 3), [sid]);
  const emptyGreeting = useMemo(() => {
    const projectName = projectPath ? projectPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : "";
    if (emptyGreetingIdx === 0 && projectName) {
      return uiText("ui.ChatPanel.emptyGreetingProject", { v0: projectName });
    }
    if (emptyGreetingIdx === 1 || (emptyGreetingIdx === 0 && !projectName)) {
      return uiText("ui.ChatPanel.emptyGreetingMomentum");
    }
    return uiText("ui.ChatPanel.emptyGreetingHey");
  }, [emptyGreetingIdx, projectPath, locale]);

  // ── 用户消息编辑重发(任意一条 user 气泡 → 级联撤回后重发) ──────────────
  // 铅笔常驻在每条 user 气泡下(用户已确认);可用性判据见 chat-utils.editUnavailableReason
  // (回合进行中 / 该气泡没认领到条目 id)——不可用时置灰并把原因放进 title
  // 编辑态状态(提升到 ChatPanel:嵌套 UserBubble 无 hooks,避免重挂载丢状态)
  const [editingMsg, setEditingMsg] = useState<{ id: number; draft: string } | null>(null);
  // 行休眠和整面板回收共用保护条件，只有面板本身知道哪些内容还不能重建。
  const [sleeping, setSleeping] = useState(false);
  const evictMs = useSettingsStore(s => s.performanceProfile.chatIdleEvictMs);
  const idleSince = useRef<number | undefined>(undefined);
  const backgroundWork = useDelegationStore(s => s.agentTasks.some(t => t.sessionId === sid)
    || s.shellTasks.some(t => t.sessionId === sid));
  const hasUnfinishedInput = !!(editingMsg || pendingAsk || attaches.length || uploading || hasDraft
    || pendingQueue.length || imageRecovery || squadReference.selected || replyQuote || sentAttachment);
  useUiPatchBlocker(hasUnfinishedInput || busy || sessionLoading || compacting || preparingWorkspace);
  const predictionsEnabled = useSettingsStore(s => s.composerPredictions);
  const predictionAllowed = predictionsEnabled && !isMlinChat && !hasUnfinishedInput
    && !historyFailed && !preparingWorkspace && phase !== "interrupted";
  const predictionReady = !busy && !sessionLoading && !restoringPrediction;
  const offeredPrediction = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (predictionCache && (!predictionAllowed || prediction?.sid !== sid || predictionCache.current?.id !== prediction.id)) {
      predictionCache.current = undefined;
    }
    if (!prediction) return;
    if (predictionAllowed && prediction.sid === sid) {
      if (predictionReady) offeredPrediction.current = prediction.id;
      return;
    }
    // 只记录最初未交给输入框的原因。接受建议产生的草稿不算跳过。
    if (offeredPrediction.current !== prediction.id) {
      logPredictionUi(prediction.sid, prediction.sid !== sid ? "changed"
        : hasDraft || editingMsg ? "draft" : pendingQueue.length ? "queued" : pendingAsk ? "waiting"
        : attaches.length || uploading ? "attachment" : "blocked");
    }
    setPrediction(undefined);
  }, [prediction, predictionAllowed, predictionCache, sid, predictionReady, hasDraft, editingMsg, pendingQueue.length, pendingAsk, attaches.length, uploading]);
  const hasPreview = useCallback(() => !!contentRef.current?.querySelector("iframe, webview, video, audio"), []);
  useLayoutEffect(() => {
    if (!tabId || !onIdleEvict) return;
    return registerTabRetention(tabId, () => hasUnfinishedInput || !!predictionCache?.current || hasPreview());
  }, [tabId, onIdleEvict, hasUnfinishedInput, hasPreview, predictionCache]);
  const canSleep = !active && !busy && !sessionLoading && !backgroundWork && !compacting
    && !hasUnfinishedInput && !sessionErrors.length && !showNewMsg;
  useLayoutEffect(() => {
    if (!canSleep) {
      idleSince.current = undefined;
      setSleeping(false);
      return;
    }
    idleSince.current ??= Date.now();
    const elapsed = Date.now() - idleSince.current;
    let previewObserver: MutationObserver | undefined;
    let evictDue = false;
    const release = () => {
      const state = useTabStore.getState();
      if (activeRef.current || sidRef.current !== sid || state.runningSessions.has(sid)
        || (tabId && state.activeTabId === tabId)
        || Object.values(useAskStore.getState().asks).some(ask => ask.sessionId === sid)) return;
      if (hasPreview() && contentRef.current) {
        // 预览也可能由内嵌组件自行关闭，只在它挡住回收时观察移除事件。
        if (!previewObserver) {
          previewObserver = new MutationObserver(() => {
            if (hasPreview()) return;
            previewObserver?.disconnect();
            previewObserver = undefined;
            release();
          });
          previewObserver.observe(contentRef.current, { childList: true, subtree: true });
        }
        return;
      }
      if (!evictDue) setSleeping(true);
      else if (useSettingsStore.getState().performanceProfile.chatIdleEvictMs === evictMs) onIdleEvict?.();
    };
    const sleep = setTimeout(release, Math.max(0, 60_000 - elapsed));
    const evict = existingSid === sid && onIdleEvict && evictMs !== null ? setTimeout(() => {
      evictDue = true;
      release();
    }, Math.max(0, evictMs - elapsed)) : undefined;
    return () => { clearTimeout(sleep); clearTimeout(evict); previewObserver?.disconnect(); };
  }, [canSleep, sid, existingSid, tabId, evictMs, onIdleEvict, hasPreview]);
  const startEdit = useCallback((msg: ChatMessage) => {
    setEditingMsg({ id: msg.id, draft: msg.text ?? "" });
  }, []);
  const cancelEdit = useCallback((id: number) => {
    setEditingMsg(current => current?.id === id ? null : current);
  }, []);
  /** 气泡级动作失败的统一出口（撤回链路与「移出/恢复上下文」共用）：状态栏提示 + 锚在操作位置的错误
   *  卡片，hint 说明「这一步没生效」的后果——四个动作都是「改上下文失败」，失败可见性完全同构。 */
  const reportMsgActionFailure = useCallback((msg: ChatMessage, action: MsgAction, detail: string) => {
    console.error(`[chat] ${action}失败：session=${sidRef.current} entry=${msg.entryId ?? "?"} ${detail}`);
    const errText = detail ? uiText("ui.ChatPanel.failed", { v0: appMessage(action), v1: appMessage(detail) }) : uiText("ui.ChatPanel.failedTryAgain", { v0: appMessage(action) });
    useStatusStore.getState().pushSignal(sidRef.current, "error", errText, 8000);
    showFlowError("system", errText, { anchorMsgId: msg.id, hint: MSG_ACTION_HINTS[action] });
  }, [showFlowError]);
  /**
   * 调 main 侧撤回（编辑 / 重新生成共用）：失败（返回 ok:false 或 IPC 抛错）走同一条可见提示并返回 null。
   *
   * IPC 这一层必须 try/catch——它抛错以前是静默 unhandled rejection（编辑框已关、无任何提示，
   * 用户只看到「点了发送没反应」）。
   */
  const rewindNode = useCallback(async (
    entryId: string,
    msg: ChatMessage,
    action: "修改" | "重新生成",
    target?: "prompt",
  ): Promise<{ promptEntryId?: string } | null> => {
    let res: { ok: boolean; error?: string; promptEntryId?: string };
    try {
      res = await window.electronAPI.agent.rewindToNode(sidRef.current, entryId, target, projectPath || getWorkspaceDir());
    } catch (e) {
      reportMsgActionFailure(msg, action, e instanceof Error ? e.message : String(e));
      return null;
    }
    if (!res.ok) {
      reportMsgActionFailure(msg, action, res.error ?? "");
      return null;
    }
    return res;
  }, [reportMsgActionFailure, projectPath]);
  /**
   * 单条消息移出 / 恢复模型上下文（轻档，消息右键菜单入口）。
   *
   * 与「修改」的差别（菜单文案点明）：轻档只把这一条从模型视野里拿掉，**不重来它之后的对话**——
   * main 侧只追加一条 context_edit（不截断分支、不裁剪本地列表），所以不弹确认框；而「修改」是级联撤回。
   * 两者都常驻同一个右键菜单，靠 contextEditAction 决定给哪个入口（没条目 id / 已被撤回掉就不给）。
   *
   * 失败可见（同撤回链路，不静默）：状态栏提示 + 锚在这条消息下方的错误卡片；IPC 抛错也走同一条。
   * 成功后只改这一个气泡的标记：摘掉→打「已退出上下文」（可恢复），恢复→清掉这组标记。
   */
  const setEntryInContext = useCallback(async (msg: ChatMessage, inContext: boolean) => {
    const entryId = msg.entryId;
    if (!entryId) return; // 没条目 id 时菜单根本不出入口（见 contextEditAction），兜底
    const action: MsgAction = inContext ? "恢复进上下文" : "移出上下文";
    let res: { ok: boolean; error?: string };
    try {
      res = await window.electronAPI.agent.setEntryInContext(sidRef.current, entryId, inContext, projectPath || getWorkspaceDir());
    } catch (e) {
      reportMsgActionFailure(msg, action, e instanceof Error ? e.message : String(e));
      return;
    }
    if (!res.ok) {
      reportMsgActionFailure(msg, action, res.error ?? "");
      return;
    }
    const store = useChatStore.getState();
    if (inContext) store.restoreIntoContext(sidRef.current, msg.id);
    else store.markDroppedFromContext(sidRef.current, msg.id);
  }, [reportMsgActionFailure, projectPath]);
  /**
   * 编辑重发:**级联撤回 → 本地替换气泡文本 → 用新文本重发**。
   *
   * 撤回目标是这条消息**自身**的条目 id——SDK 对 user 目标会把 leaf 落到它的父节点,于是这条消息
   * 及其之后的全部内容都退出上下文。不提供「只改这一条、后面留着」的行为(那是单条移出上下文的轻量档)。
   * 因此它之后还有内容时先确认(判据见 chat-utils.needsEditConfirm)。
   *
   * 顺序:撤回落点用的是**清空前**的条目 id,所以必须「先撤回、后 sendText」——sendText 复用气泡时
   * 会清掉旧 id 并重新入队(见 sendText 内注释),先发就会拿不到撤回目标。
   * 撤回失败:提示且**不发**新文本(否则旧版仍在上下文里、新版又发出去,两版并存);
   * 本地气泡文本也不动——就地改成新文本会让人以为已经生效。
   * 确认框取消:草稿放回编辑态(编辑框重新打开),不静默丢掉用户刚写的字。
   * 注意:原文未修改也照常发送(不改字重发 = 重新触发回复,不静默吞)。
   */
  const handleEditSubmit = useCallback(async (msg: ChatMessage, newText: string) => {
    const entryId = msg.entryId;
    if (!entryId || busyRef.current) return; // 入口已置灰,兜底
    setEditingMsg(null);
    const stored = useChatStore.getState().messagesBySession[sidRef.current] || [];
    if (needsEditConfirm(stored, msg.id)) {
      const ok = await confirmDialog({
        title: uiText("ui.ChatPanel.resendThisMessage"),
        message: uiText("ui.ChatPanel.laterResponsesSystemCardsAndDelegatedResults"),
        confirmText: uiText("ui.ChatPanel.resend"),
      });
      // 取消 = 什么都没发生（包括刚才关掉的编辑框）：草稿放回去，用户接着改
      if (!ok) { setEditingMsg({ id: msg.id, draft: newText }); return; }
    }
    const res = await rewindNode(entryId, msg, "修改");
    if (!res) return;
    // 磁盘分支已经截断：同步裁掉页面上的后续旧气泡，仅保留将复用重发的提问。
    useChatStore.getState().truncateAfter(sidRef.current, msg.id);
    // 本地替换该气泡文本(不新增气泡;未修改时文本不变,无副作用)
    useChatStore.getState().updateUserMsgText(sidRef.current, msg.id, newText);
    // 委托 sendText 重发:传 sourceMsgId → 走「复用气泡」路径(跳过 append + 清旧条目 id + 重新入队),
    // 本次新条目落盘后回填新 id。不传则这条消息认领不到新条目(气泡带着已失效的旧 id,
    // 第二次编辑直接报「不在当前分支」)。sendText 有 sourceMsgId 时以 store 里的气泡文本为准,
    // 所以上一步的本地替换必须先做。
    sendText(newText, { skipAppend: true, sourceMsgId: msg.id, afterRewind: true });
  }, [sendText, rewindNode]);

  // ── 重新生成某条回答（撤回它的提问 → 用原文重发） ───────────────
  /**
   * 重新生成：先撤回这条回答**所属的提问**（沿 parentId 向上找的第一条 user 条目），再用原文重发。
   * 会话树只有 main 侧有，所以定位由 main 完成（rewindToNode 的 target:"prompt"），返回 promptEntryId。
   *
   * 语义与编辑同为级联：提问及其之后的全部内容退出上下文（这条回答本身也被新回答替掉）。
   * 因此回答之后还有内容时先确认（判据同编辑），它就是最后一条时无需确认。
   * 顺序同编辑：**先撤回、成功后才发送**——撤回失败就不发（否则新旧两版答案并存），只给可见提示。
   *
   * 重发复用那条提问的气泡（skipAppend + sourceMsgId）：气泡里就是原文与附件，不必再读一次会话
   * 记录；sendText 的复用路径会清掉气泡上已失效的旧条目 id，本次新条目落盘后重新认领（见 chat-utils）。
   * 本窗口找不到那条提问的气泡（提问来自手机/其他窗口，或它没认领到条目 id）时不重发：拿不到原件
   * 就重发等于猜——附件会丢、暂存在输入框里的附件会被错带，只给可见提示。
   */
  const handleRegenerate = useCallback(async (msg: ChatMessage) => {
    const entryId = msg.entryId;
    if (!entryId) return; // 入口已置灰,兜底
    const stored = useChatStore.getState().messagesBySession[sidRef.current] || [];
    if (needsEditConfirm(stored, msg.id)) {
      const ok = await confirmDialog({
        title: uiText("ui.ChatPanel.regenerateThisResponse"),
        message: uiText("ui.ChatPanel.laterResponsesSystemCardsAndDelegatedResults2"),
        confirmText: uiText("ui.ChatBubbleActions.regenerate"),
      });
      if (!ok) return;
    }
    // 撤回成功后提问本身也不在上下文里了，所以才能用「原文重发」——撤回前发就是两版并存
    const res = await rewindNode(entryId, msg, "重新生成", "prompt");
    if (!res) return;
    const promptBubble = stored.find((m) => m.role === "user" && m.entryId != null && m.entryId === res.promptEntryId);
    if (!promptBubble) {
      console.error(`[chat] 重新生成未重发：本窗口没有这条提问的气泡（session=${sidRef.current} prompt=${res.promptEntryId ?? "?"}）`);
      // 撤回已经落盘，不能继续展示已退出分支的旧回答。此分支没有可复用的提问气泡，
      // 因而不存在发送队列/条目认领竞态；直接从磁盘重建页面与当前分支同步。
      const rewindSid = sidRef.current;
      try {
        const history = await window.electronAPI.conv.messages(rewindSid, projectPath || getWorkspaceDir());
        if (sidRef.current === rewindSid) {
          useChatStore.getState().evictSession(rewindSid);
          useChatStore.getState().loadSession(rewindSid, mapSessionMessages(history));
        }
      } catch (e) {
        console.error("[chat] 撤回后重载会话历史失败:", e);
        if (sidRef.current === rewindSid) useChatStore.getState().evictSession(rewindSid);
      }
      if (sidRef.current !== rewindSid) return;
      const errText = uiText("ui.ChatPanel.couldNotResendThePrompt");
      useStatusStore.getState().pushSignal(sidRef.current, "error", errText, 8000);
      showFlowError("system", errText, { hint: uiText("ui.ChatPanel.thisWindowHasNoRecordOfThat") });
      return;
    }
    // 与磁盘撤回后的当前分支同步；旧回答立即从页面消失，重发进入普通发送状态机。
    useChatStore.getState().truncateAfter(sidRef.current, promptBubble.id);
    // 文本与附件以那条提问气泡为准（sendText 有 sourceMsgId 时以此为准，同编辑路径；附件只在这里能保住）
    sendText(promptBubble.text ?? "", { skipAppend: true, sourceMsgId: promptBubble.id, afterRewind: true });
  }, [sendText, rewindNode, projectPath, showFlowError]);

  // ── Render user bubble ─────────────────────────────

  const userBubble = useCallback((msg: ChatMessage, actions: UserBubbleActionProps) => {
    const isEditingThis = !actions.pending && editingMsg?.id === msg.id;
    return (<>
      <UserBubble
        active={active}
        msg={msg}
        editDisabledReason={rewindUnavailableReason(msg, busy, "修改")}
        editing={isEditingThis}
        draft={isEditingThis ? editingMsg!.draft : undefined}
        onStartEdit={() => startEdit(msg)}
        onDraftChange={(v) => setEditingMsg((cur) => (cur ? { ...cur, draft: v } : cur))}
        onCommit={text => { void handleEditSubmit(msg, text); }}
        onCancel={() => cancelEdit(msg.id)}
        onViewImage={openViewer}
        onPreviewAttachment={openSentAttachment}
        actions={actions}
        cleanMlin={isMlinChat}
      />
    </>);
  }, [active, isMlinChat, busy, editingMsg, startEdit, cancelEdit, handleEditSubmit, openViewer, openSentAttachment]);

  const handlePin = useCallback((text: string) => {
    usePinStore.getState().addPin(sidRef.current, text);
  }, []);

  const [ctxMenu, setCtxMenu] = useState<ContextMenuData | null>(null);
  const captureTodo = useRef<((text: string) => void) | null>(null);
  const todoProjectPath = useSettingsStore(s => projectPath || (projectId ? "" : getWorkspaceDir(s.defaultProjectDir)));
  const menuKeyboardOrigin = useRef<HTMLElement | null>(null);
  const closeMenu = useCallback(() => {
    setCtxMenu(null);
    if (menuKeyboardOrigin.current?.isConnected) menuKeyboardOrigin.current.focus({preventScroll:true});
    menuKeyboardOrigin.current = null;
  }, []);
  const forkInProgress = useRef(false);
  const forkFromMessage = useCallback(async (entryId: string) => {
    if (forkInProgress.current) return;
    const sourceId = sidRef.current;
    forkInProgress.current = true;
    try {
      const result = await window.electronAPI.conv.fork(sourceId, entryId);
      if (!result.ok) {
        toast(result.reason === "invalid-point"
          ? uiText("sessions.branchPointUnavailable")
          : uiText("sessions.branchSourceUnavailable"));
        return;
      }
      sessionListActions.refresh();
      const tabs = useTabStore.getState();
      if (tabs.activeTabId === tabId && tabs.tabs.some(tab => tab.id === tabId && tab.sessionId === sourceId)) {
        tabs.openTab({ id: "", type: "chat", sessionId: result.sessionId, title: result.title, isDesigner: result.isDesigner });
      }
      toast(uiText("sessions.branchCreated"), "branch");
    } catch (error) {
      console.error("[chat] 派生会话失败", error);
      toast(uiText("sessions.branchFailed"));
    } finally {
      forkInProgress.current = false;
    }
  }, [tabId]);

  // 消息右键菜单：有选区时复制/钉住选区（markdown 还原），无选区时复制/钉住全文
  const handleMsgContextMenu = useCallback((msg: ChatMessage, e: React.MouseEvent) => {
    // Only actual content opens a menu. Process rows retain context controls; text actions belong to conclusions.
    if (!(e.target as HTMLElement).closest(".msg-bubble-user, .msg-conclusion, .msg-process-stack")) return;
    const textActions = !msg.customType && !!(e.target as HTMLElement).closest(".msg-bubble-user, .msg-conclusion");
    e.preventDefault();
    const container = e.currentTarget as HTMLElement;
    const sel = window.getSelection();
    const hasSel = !!sel && !sel.isCollapsed && !!sel.toString().trim();
    const textContainer = (e.target as HTMLElement).closest(".msg-conclusion, .msg-bubble-user") ?? container;
    const selInMsg = hasSel && sel.rangeCount > 0 && textContainer.contains(sel.getRangeAt(0).commonAncestorContainer);
    const selText = selInMsg ? sel!.toString() : "";
    const copyText = getMsgCopyText(msg);
    // 选区快照：菜单打开期间用户可能改变选区（如 Ctrl+A），钉住用快照而非重读 live Selection
    const pinRange = selInMsg ? sel.getRangeAt(0).cloneRange() : null;

    if (isMlinChat) {
      if (!textActions) return;
      const role = msg.role === "user" ? "user" : "ai";
      // Assistant callers supply only the selected conclusion entries, not the backing transcript.
      const body = role === "user" ? (readMlinQuote(copyText)?.body ?? copyText) : copyText;
      const selected = selInMsg ? selText : body;
      if (!selected.trim()) return;
      const origin = sidRef.current;
      const items:ContextMenuItem[] = [
        {label:uiText("common.copy"),onClick:()=>void navigator.clipboard.writeText(selected).catch(()=>toast(uiText("mlin.quote.copyFailed")))},
        {label:uiText("mlin.quote.reply"),onClick:()=>{
          if (sidRef.current!==origin) return;
          setReplyQuote({sid:origin,role,text:excerpt(selected)});
          requestAnimationFrame(()=>inputWrapRef.current?.querySelector<HTMLTextAreaElement>("textarea.chat-input")?.focus({preventScroll:true}));
        }},
      ];
      setCtxMenu({x:e.clientX,y:e.clientY,items});
      return;
    }
    const items: ContextMenuItem[] = textActions ? [
      { label: uiText("common.copy"), onClick: () => { navigator.clipboard.writeText(selInMsg ? selText : copyText).catch((err: unknown) => console.error("[copy]", err)); } },
      { label: uiText("ui.ChatPanel.selectAll"), onClick: () => {
        const bubbleEl = container.querySelector(".msg-bubble-agent, .msg-bubble-user");
        if (!bubbleEl) return;
        const range = document.createRange();
        range.selectNodeContents(bubbleEl);
        const s = window.getSelection();
        s?.removeAllRanges();
        s?.addRange(range);
      } },
      { label: uiText("ui.ChatPanel.pin"), onClick: () => {
        let ok: boolean;
        if (pinRange) {
          ok = usePinStore.getState().addPin(sidRef.current, blocksToMarkdown(selectionToBlocks(pinRange)));
          window.getSelection()?.removeAllRanges();
        } else {
          ok = usePinStore.getState().addPin(sidRef.current, copyText);
        }
        if (!ok) toast(uiText("ui.ChatPanel.thisContentIsAlreadyPinned"));
      } },
    ] : [];
    const todoText = (selInMsg ? selText : copyText).trim();
    if (textActions && todoText && todoProjectPath) {
      items.push({ label: uiText("ui.TodoButton.capture"), onClick: () => captureTodo.current?.(todoText) });
    }
    const forkPoint = forkPointForMessage(msg);
    if (textActions && forkPoint) {
      items.push({ label: uiText("ui.ChatPanel.branchFromHere"), onClick: () => { void forkFromMessage(forkPoint); } });
    }
    // 轻档入口（与「修改」的级联重推同级不同档）：只把这一条从模型视野里拿掉，它之后的对话照旧——
    // 文案必须点明这条差别，否则与铅笔的「修改」看着是一件事而实际差很多（那个会把后面的对话全部重来）。
    // 已摘掉的给「恢复」：再追加一条带原内容的编辑（见 main 的 setEntryInContext），等于撤销。
    // 两者都不弹确认框：虽然会落盘（重开会话仍生效），但随时可恢复，不构成不可逆操作。
    const ctxAction = contextEditAction(msg);
    if (ctxAction === "drop") {
      items.push({ label: uiText("ui.ChatPanel.removeFromContextKeepLaterConversation"), onClick: () => { void setEntryInContext(msg, false); } });
    } else if (ctxAction === "restore") {
      items.push({ label: uiText("ui.ChatPanel.restoreToContext"), onClick: () => { void setEntryInContext(msg, true); } });
    }
    if (msg.imageStripped && msg.entryId && !msg.outOfContext) {
      items.push({ label: uiText("ui.ChatPanel.restoreOriginalImageToContext"), onClick: () => { void setEntryInContext(msg, true); } });
    }
    if (items.length) setCtxMenu({ x: e.clientX, y: e.clientY, items });
  }, [forkFromMessage, setEntryInContext, isMlinChat, todoProjectPath]);
  useEffect(()=>setCtxMenu(null),[sid,active,todoProjectPath]);

  // 输入卡片(空态与非空态共用同一实例,仅外层容器不同)——包裹层做 FLIP 位移测量
  const inputWrapRef = useRef<HTMLDivElement>(null);
  const sendComposerText = async (text:string, accepted:(()=>void)|undefined) => {
    const q=composerQuote;
    if (!text.trim() && !attaches.length) return;
    const attached = squadReference.selected ? await squadReference.attach(text) : text;
    if (attached === undefined || squadReference.selected && sidRef.current !== sid) return;
    return sendText(withMlinQuote(attached,q,sid),{queueWhenBusy:true,onAccepted:()=>{
      if (squadReference.selected) squadReference.clear();
      if(q) setReplyQuote(current=>current===q ? undefined : current);
      accepted?.();
    }});
  };
  const renderChatInput = (
    <div ref={inputWrapRef} className="relative z-10">
      {squadReference.selected && <aside className="mlin-reply-preview">
        <div className="min-w-0"><strong>{uiText("squad.reference", { version: squadReference.selected.revision })}</strong>
          <span className="mlin-reply-excerpt">{squadReference.selected.result}</span></div>
        <button type="button" aria-label={uiText("squad.unquote")} onClick={squadReference.clear}>×</button>
      </aside>}
      {composerQuote && <aside data-mlin-reply-preview className="mlin-reply-preview">
        <div className="min-w-0"><strong>{uiText("mlin.quote.to",{v0:composerQuote.role==="ai" ? mlinName : uiText("mlin.quote.you")})}</strong>
        <span className="mlin-reply-excerpt">{composerQuote.text}</span></div>
        <button type="button" data-mlin-reply-cancel aria-label={uiText("mlin.quote.cancel")} title={uiText("mlin.quote.cancel")}
          onClick={()=>{setReplyQuote(undefined); inputWrapRef.current?.querySelector<HTMLTextAreaElement>("textarea.chat-input")?.focus();}}>×</button>
      </aside>}
      {/* 执行步骤条（Mint 执行追踪，用户只读）——todo_write 广播实时更新 */}
      {!isMlinChat && <TodoStrip key={sid} sessionId={sid} running={busy} />}
      {active && !isMlinChat && projectId && <ProjectWorktreeAction root={projectPath} projectId={projectId} sessionId={sid.startsWith("__new_")?undefined:sid} choice={workspaceChoice} busy={busy||preparingWorkspace} onManage={onManageWorkspaces} onChoose={choice=>{if(!workspacePreparing.current){preparedWorkspace.current=undefined;workspaceRequest.current=undefined;setWorkspaceDraft({scope:workspaceDraftScope,choice})}}} />}
      <ChatInput
        predictionId={predictionAllowed && predictionReady && prediction?.sid === sid ? prediction.id : undefined}
        predictionCache={predictionCache}
        active={active}
        waiting={!!pendingAsk}
        showUserTodo={!isMlinChat && !!todoProjectPath}
        showPermissionPicker={!isMlinChat}
        showBackgroundTasks={!isMlinChat}
        projectPath={todoProjectPath}
        captureTodo={captureTodo}
        draftKey={existingSid ? `session:${existingSid}` : newConversationDraftKey}
        newConversationDraftKey={newConversationDraftKey}
        onDraftPresenceChange={setHasDraft}
        phase={phase}
        hasMessages={messages.length > 0}
        attaches={attaches}
        setAttaches={setAttaches}
        onSend={(text, onAccepted) => sendComposerText(text,onAccepted)}
        restoreQueuedDraft={restoreQueuedDraft}
        onContinue={phase === "interrupted" ? resumeTurn : undefined}
        onStop={() => {
          if (abortedRunPendingRef.current) return;
          clearContinuation();
          const generation = stopGeneration.current;
          runStatusRevisionRef.current++;
          statusRevisionRef.current++;
          stoppedRef.current = true;
          interruptAtRef.current = Date.now();
          const stoppedSid = sidRef.current;
          const stopVersion = useChatStore.getState().msgIdBySession[stoppedSid] ?? 0;
          const pendingSend = pendingSendRef.current;
          const target = stopTarget(currentChatRef.current, pendingSend);
          const rid = target.chatId;
          if (pendingSend) {
            pendingSend.stopRequested = true;
            pendingSend.stopSid = stoppedSid;
            pendingSend.stopVersion = stopVersion;
            pendingSend.generation = generation;
          }
          if (rid) {
            // 已进入 Pi 的提问留给接续使用，只有未提交的普通新提问才允许撤回。
            if (pendingSend) pendingSend.abortIssued = true;
            void window.electronAPI.agent.abort(rid, { clearQueue: true, allowContinue: true, rewind: target.rewind })
              .then((result) => applyStopRewind(result, pendingSend?.sourceMsgId, stoppedSid, stopVersion, generation))
              .catch((e) => {
                console.error("[chat] 打断失败:", e);
                if (sidRef.current !== stoppedSid) return;
                useStatusStore.getState().popSignal(stoppedSid, "stopping");
                setBusy(true);
                useStatusStore.getState().pushSignal(stoppedSid, "error", uiText("ui.ChatPanel.stoppingIsNotCompleteThisSessionIs"), 10000);
              })
              .finally(() => {
                if (pendingSendRef.current !== pendingSend) return;
                pendingSendRef.current = null;
                abortedRunPendingRef.current = false;
                stoppedRef.current = false;
              });
          }
          if (!rid && !pendingSend) setBusy(false);
          pendingManualCompactRef.current = null;
          abortedRunPendingRef.current = !!(rid || pendingSend); // 无 chatId 时回包后补 abort
          clearPiRunSignals(stoppedSid);
          useStatusStore.getState().popSignal(stoppedSid, "outcome");
          if (rid || pendingSend) useStatusStore.getState().pushSignal(stoppedSid, "stopping", uiText("pi.stopping"));
        }}
        onPaste={handlePaste}
        imgInputRef={imgInputRef}
        docInputRef={docInputRef}
        onImgChange={handleImgChange}
        onDocChange={handleDocChange}
        onPreviewImage={openViewer}
        permissionMode={permissionMode}
        onPermissionModeChange={handlePermissionModeChange}
        chatModel={chatModel || storeModel}
        providerId={providerId}
        onModelChange={handleModelChange}
        thinkingLevel={thinkingLevel}
        thinkingCapped={cappedThinkingLevel}
        thinkingLevels={thinkingLevels}
        onThinkingLevelChange={handleThinkingLevelChange}
        sessionId={sidRef.current}
        onStatsClick={() => setShowStats(true)}
      />
    </div>
  );

  const renderSystemMessage = useCallback((message: ChatMessage) => isMlinChat ? null : workView && message.details?.kind === "human-action"
    ? <WorkHumanAction /> : (
    <MemoChatMessage msg={message} streaming={false} busy={busy} userBubble={userBubble}
      onPin={handlePin} onRegenerate={handleRegenerate} onContextMenu={handleMsgContextMenu} sid={sid} cleanMlin={isMlinChat} />
  ), [isMlinChat, workView, busy, userBubble, handlePin, handleRegenerate, handleMsgContextMenu, sid]);

  const liveReplyTail = (
    <>
        {/* Mint 提问卡片：独立于消息列表（空态也显示），渲染在滚动区尾部；宽度与输入卡片一致。
            key=requestId：同一时刻可能有多条挂起请求排队（模型一批并行调用），一次只显示第一条；
            前一条被响应后组件若被复用（无 key），后一条会继承前一条的本地 state——已置 true 的
            submitting 让确认/取消永久点不动，编辑中的正文也会串到下一条上。key 保证换请求即重挂载。 */}
        {pendingAsk && (
          <div className="ml-[var(--chat-content-inset)] mr-[var(--chat-content-inset-right)] pt-1 pb-2">
            <AskUserCard key={pendingAsk.requestId} request={pendingAsk} />
          </div>
        )}
        <div ref={tailRef} className="chat-live-tail" data-writing={writingAtTail || undefined}>
          {!isMlinChat && (workView ? <WorkLiveProgress key={activeTurnFirst} activities={liveWorkSteps} sid={sid} busy={busy} hasLiveReply={hasLiveReply} waiting={!!pendingAsk} settledPhase={busy ? undefined : workHistory?.latestSettled} /> : liveProcess && <div className="execution-live-process">
            <ExecutionProcess key={liveProcess.key} id={`${sid}:${liveProcess.key}`} chunks={liveProcess.chunks!} active liveStatusSessionId={sidRef.current} liveSummary={liveSummary} onInspect={inspectProcess} onContextMenu={handleMsgContextMenu} />
          </div>)}
          {!isMlinChat && !workView && (!liveProcess || liveSummary) && (!compactExecution || !workingDetail) && (
            <StatusBar sessionId={sidRef.current} showCompletedOutcome={false} />
          )}
          {/* 新版代码视图由底部头像旁的状态行显示当前动作。 */}
          {!isMlinChat && !compacting && (hasMessages || busy || !!pendingAsk) && (
            <div className="chat-live-identity"><AssistantIdentity motionSid={active ? sid : undefined} waiting={!!pendingAsk} live={busy && !stoppedRef.current} label={workingLabel} detail={workingDetail} /></div>
          )}
        </div>
    </>
  );

  const openInlineFile = useChatFileLinks(projectPath, sid, active, onOpenInlineFile);
  return (
    <ChatFileLinkContext.Provider value={openInlineFile}>
    <WorkView.Provider value={workPresentation}><WorkAnswers.Provider value={askResults}>
    <MlinIdentity.Provider value={isMlinChat ? mlinName : undefined}><div className="chat-workspace absolute inset-0 flex flex-col" data-mlin-chat={isMlinChat || undefined} data-chat-view={workView ? "work" : "code"} data-chat-presentation={isMlinChat ? "mlin" : workView ? "work" : "code"}
      onContextMenuCapture={event => {
        if (!active || !openInlineFile) return;
        const menu = chatFileMenu(event, openInlineFile);
        if (!menu) return;
        event.preventDefault();
        event.stopPropagation();
        menuKeyboardOrigin.current = event.target instanceof HTMLElement && event.target.matches(":focus-visible") ? event.target : null;
        setCtxMenu(menu);
      }}
      onKeyDownCapture={e=>{
        if (!isMlinChat || !(e.key==="ContextMenu" || (e.shiftKey && e.key==="F10"))) return;
        const target = e.target as HTMLElement;
        const bubble=target.closest<HTMLElement>(".msg-conclusion,.msg-bubble-user") ?? target.closest(".user-message-frame")?.querySelector<HTMLElement>(".msg-bubble-user");
        if (!bubble || !e.currentTarget.contains(bubble)) return;
        e.preventDefault(); e.stopPropagation();
        const pane=e.currentTarget; const rect=bubble.getBoundingClientRect();
        menuKeyboardOrigin.current = target;
        bubble.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:rect.left+8,clientY:rect.top+8}));
        requestAnimationFrame(()=>pane.querySelector<HTMLButtonElement>("[data-context-menu] button")?.focus({preventScroll:true}));
      }} onDragOver={handleDragOver} onDrop={handleDrop}>
      {isMlinChat && <CatStage model={chatModel || storeModel} popout={mlinPopout} sid={sid} busy={busy} waiting={!!pendingAsk} active={active} />}
      {hasMessages && <div className="chat-top-blur-mask" aria-hidden="true" />}
      <div
        ref={attachScrollRef}
        onScroll={handleScroll}
        tabIndex={0}
        onWheel={e=>{if(e.deltaY!==0)readerInput(e.deltaY<0 || (tailMotion.moving && awayFromBottomRef.current));}}
        onTouchMove={()=>readerInput(true)}
        onPointerDown={()=>{readerInput(tailMotion.moving && awayFromBottomRef.current);pointerDownRef.current=true;tailMotion.cancel();}}
        onKeyDown={e=>{
          if(e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey ||
            (e.target instanceof Element && e.target.closest("input,textarea,select,button,a,[contenteditable=true],[role=button]"))) return;
          if(e.key==="End"){ e.preventDefault();scrollToBottom(true);return; }
          if(["PageUp","PageDown","Home","ArrowUp","ArrowDown"," "].includes(e.key))
            readerInput(["PageUp","Home","ArrowUp"].includes(e.key) || e.key===" " && e.shiftKey || tailMotion.moving && awayFromBottomRef.current);
        }}
        className="chat-messages relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
        style={{ fontSize: "var(--text-body)", paddingBottom: CHAT_DOCK_FADE_PX }}
      >
        {!isMlinChat && <WelcomeStage
          visible={!hasMessages && !sessionLoading && !historyFailed && !pendingAsk && !liveProcess && !busy}
          sent={messages[0]?.role === "user"} active={active} inset={CHAT_DOCK_FADE_PX}
          session={welcomeRevision && sid.startsWith("__new_") ? `${sid}:${welcomeRevision}` : sid}
          text={onNewProject ? uiText("creation.welcome.title") : emptyGreeting}
          onNewProject={onNewProject}
        />}
        {!hasMessages ? (
          // 空态:无消息时居中展示品牌炫光标志（类似参考图，对话框沉在底部）
          sessionLoading ? (
            <div className="flex items-center justify-center h-full text-xs text-text-muted gap-2">
              <svg className="animate-spin text-text-muted" width="14" height="14" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" opacity="0.25" />
                <path d="M14 8a6 6 0 00-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
              {uiText("ui.ChatPanel.loadingSession")}</div>
          ) : historyFailed ? (
            <div role="alert" className="flex items-center justify-center h-full text-sm text-text-secondary gap-2">
              {uiText("ui.ChatPanel.historyLoadFailed")}
              <button type="button" className="btn-accent px-3 py-1" onClick={() => setHistoryRetry(value => value + 1)}>
                {uiText("ui.ChatPanel.retry")}
              </button>
            </div>
          ) : isMlinChat && !pendingAsk && !liveProcess ? (
            <div className="chat-empty-brand-stage" style={{ paddingBottom: CHAT_DOCK_FADE_PX }}>
              <TypewriterGreeting text={uiText("mlin.cat.greeting", { v0: mlinName })} />
            </div>
          ) : null
        ) : (
          <div ref={contentRef} className="chat-message-content">
            {/* 虚拟化消息列表：absolute 定位 + translateY，测量高度撑起滚动空间 */}
            <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {!(canSleep && sleeping) && virtualizer.getVirtualItems().map((vi) => {
                if (queueHasLiveRow && vi.index === messages.length) {
                  return (
                    <div key={vi.key} ref={virtualizer.measureElement} data-index={vi.index}
                      className="chat-queued-live-row" style={{ transform: `translateY(${vi.start}px)` }}>
                      {liveReplyTail}
                    </div>
                  );
                }
                const pending = pendingQueue[vi.index - queueStart];
                const msg = messages[vi.index] ?? {
                  id: -1, role: "user" as const, timestamp: 0, text: pending?.text, attaches: pending?.attaches,
                };
                const turn = turnPresentations.get(vi.index);
                const hidden = isProcessHidden(vi.index);
                const mlinInterruptedNote = isMlinChat && isVisibleMlinInterruptedNote(msg);
                const humanAction = workView && msg.customType === "system_message" && msg.details?.kind === "human-action";
                const header = turn?.first === vi.index && (!isMlinChat || hasMlinReplay(messages, turn));
                return (
                  <div
                    key={vi.key}
                    data-reader-row={pending ? undefined : msg.id}
                    data-reader-key={vi.key}
                    data-highlighted={msg.id === highlightMsgId || undefined}
                    data-writing={writingAtTail && vi.index === streamIndex || undefined}
                    data-index={vi.index}
                    ref={virtualizer.measureElement}
                    style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vi.start}px)` }}
                    // Identity owns animation lifetime independently of this virtual row.
                    // 行间距跟随折叠判定：折叠行若仍挂着交付卡片等补充内容（不在 hiddenRows 里），
                    // 必须保留 chat-flow-row，否则卡片会和下一条消息贴在一起。
                    className={!hiddenRows.has(rowKeys.at(vi.index)) ? "chat-flow-row" : undefined}
                  >
                    {vi.index === 0 && modelSwitchesByAnchor.get(undefined) && <ModelSwitchNoticeView notice={modelSwitchesByAnchor.get(undefined)!} />}
                    {msg.role === "ai" && (header || vi.index === activeTurnFirst || !turn && !hidden && !!msg.entries?.length && startsMessageIdentity(messages, vi.index)) && (
                      <AssistantIdentity msg={msg} waiting={!!pendingAsk} live={busy && vi.index === activeTurnFirst} />
                    )}
                    {!isMlinChat && vi.index === activeTurnFirst && !liveSummary && (
                      <div className="execution-time-heading"><ExecutionTimer startedAt={turnTimings.get(vi.index)!.startedAt} /></div>
                    )}
                    {!isMlinChat && header && turn?.preserveSegments && !turn.active && (
                      <div className="execution-time-heading">{turn.durationMs !== undefined ? executionLabel(turn.durationMs, locale.startsWith("en"), true) : uiText("ui.ChatPanel.elapsedUnknown")}</div>
                    )}
                    {!isMlinChat && header && turn && !turn.active && !turn.preserveSegments && (
                      <div className="execution-process-completed">
                        <CompletedExecution id={`${sid}:${turn.key}`} sessionId={sid} durationMs={turn.durationMs} interrupted={turn.interrupted} compact={compactExecution} messages={messages} turn={turn} renderSystemMessage={renderSystemMessage} onInspect={inspectProcess} onContextMenu={handleMsgContextMenu} />
                      </div>
                    )}
                    {!isMlinChat && !turn && !turnTimings.get(vi.index)?.active && turnTimings.get(vi.index)?.first === vi.index && (
                      <div className="execution-process-completed"><CompletedExecution id={`${sid}:plain:${msg.id}`} sessionId={sid} durationMs={turnTimings.get(vi.index)?.durationMs} messages={messages} renderSystemMessage={renderSystemMessage} /></div>
                    )}
                    {workHistory?.rows.has(vi.index) && <WorkProgress phase={workHistory.rows.get(vi.index)!} />}
                    {humanAction && (!hidden || workHumanActions?.has(vi.index)) && <WorkHumanAction text={msg.text} active={workHumanActions?.has(vi.index)} />}
                    {!hidden && !humanAction && !(isMlinChat && shouldHideMlinSystemMessage(msg)) && <MemoChatMessage
                      cleanMlin={isMlinChat}
                      conclusionsOnly={!mlinInterruptedNote && !!turn && !turn.active && !turn.preserveSegments}
                      msg={msg}
                      runningSlices={!isMlinChat && (turn?.active || turn?.preserveSegments) ? runningSlices.get(vi.index) : undefined}
                      omitProcessKey={turn?.active ? liveProcess?.key : undefined}
                      processActive={!!turn?.active}
                      processInterrupted={!!turn?.interrupted}
                      onInspectProcess={inspectProcess}
                      failedVisibleEntries={failedVisibleEntries.get(vi.index)}
                      conclusions={mlinInterruptedNote ? undefined : (failedVisibleEntries.has(vi.index) ? undefined : finalAnswerEntries.get(vi.index) ?? legacyFinals?.get(vi.index))}
                      streaming={active && busy && vi.index === streamIndex}
                      userBubble={userBubble}
                      onPin={handlePin}
                      onRegenerate={handleRegenerate}
                      onFork={forkFromMessage}
                      busy={busy}
                      pendingQueueItem={pending}
                      onQueueAction={handleQueueAction}
                      onContextMenu={handleMsgContextMenu}
                      sid={sid}
                    />}
                    {msg.role === "user" && msg.entryId && squadReceipts.get(msg.entryId)?.map(item => (
                      <SquadCard key={item.id} item={item} onReference={selected => {
                        squadReference.choose(selected);
                        inputWrapRef.current?.querySelector<HTMLTextAreaElement>("textarea.chat-input")?.focus();
                      }} />
                    ))}
                    {!isMlinChat && deliveries.has(vi.index) && <ChatDelivery root={projectPath} sessionId={sid.startsWith("__new_")?undefined:sid} row={deliveries.get(vi.index)!} onPreview={onOpenFile}
                      onContinue={!busy && msg.emptyReply && vi.index === messages.length - 1 ? () => resumeTurn(msg.id) : undefined} />}
                    {!isMlinChat && fileChangeCards.get(vi.index)?.map(record => (
                      <TurnFileChangesCard key={record.id} projectId={projectId} root={projectPath} sessionId={sid} record={record}
                        summaryOnly={workView} onOpenFile={onOpenFile} />
                    ))}
                    {/* 委派进度卡片：任意时刻最多一张(跨批次合并,含所有委派的任务行),
                        固定在「最新 triggerMsgId」对应消息下方(左对齐气泡)；全部委派缺
                        triggerMsgId(委派由 Mint 主动发起,消息未落盘时捕获不到)时
                        挂在最后一条 AI 消息下兜底 */}
                    {!isMlinChat && delegationList.length > 0
                      && (anchorMsgId === msg.id
                        || (anchorMsgId === undefined && vi.index === messages.length - 1 && msg.role === "ai")) ? (
                      <div className="flex gap-4 items-start" style={{ padding: "0 calc(var(--s8) + var(--s4))" }}>
                        <DelegationProgress delegations={delegationList} />
                      </div>
                    ) : null}
                    {/* 持久错误卡片(3.5):锚定消息行下方;可重试(重发原消息)/手动关闭,
                        不随状态栏 8s 提示消失 */}
                    {(() => {
                      const cards = errorsByAnchor.get(msg.id);
                      if (!cards || cards.length === 0) return null;
                      return (
                        <div className="flex gap-4 items-start mt-1" style={{ padding: "0 calc(var(--s8) + var(--s4))" }}>
                            <div className="min-w-0 space-y-1">
                            {cards.map((card) => (
                              <FlowErrorCardView key={`flow-err-${card.id}`} card={card} onRetry={handleRetryError} onRecoverImages={(item) => { void handleRecoverImages(item); }} onDismiss={handleDismissError} />
                            ))}
                          </div>
                        </div>
                      );
                    })()}
                    {modelSwitchesByAnchor.get(msg.id) && <ModelSwitchNoticeView notice={modelSwitchesByAnchor.get(msg.id)!} />}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {!hasMessages && modelSwitchesByAnchor.has(undefined) && (
          <div className="absolute inset-x-0 bottom-5">
            {modelSwitchesByAnchor.get(undefined) && <ModelSwitchNoticeView notice={modelSwitchesByAnchor.get(undefined)!} />}
          </div>
        )}
        {!queueHasLiveRow && liveReplyTail}
        <div
          ref={runwayRef}
          className={`chat-execution-runway${showExecutionRunway ? " is-active" : ""}`}
          aria-hidden="true"
        />
      </div>

      {/* 输入区占据独立的实际布局空间，渐隐与回底按钮仍悬浮在其上沿。 */}
      <div ref={composerDockRef} className="chat-composer-dock">
        {renderChatInput}
        {/* 回底/新消息气泡:悬浮在输入卡片上方居中,不属于卡片 DOM。按实际离底距离显示。
            三态(data-state):idle 静止=圆形箭头;running 运动中(思考/执行)=箭头+引力波;unread=「新消息」胶囊带箭头。
            出现/收起由上面的 useLayoutEffect 驱动(从输入卡片后面弹出、回底缩回),箭头的上下微浮由 WAAPI effect 接管。 */}
        {hasMessages && bubblePresent && (
          <button
            ref={bubbleRef}
            className={`new-msg-bubble${showNewMsg ? "" : " new-msg-bubble--icon"}`}
            data-state={bubbleState}
            data-leaving={awayFromBottom ? undefined : ""}
            onClick={() => scrollToBottom(true)}
            onPointerEnter={() => setBubbleHovered(true)}
            onPointerLeave={() => setBubbleHovered(false)}
            aria-label={showNewMsg ? uiText("ui.ChatPanel.newMessages") : uiText("ui.ChatPanel.latestMessage")}
          >
            <span className="new-msg-bubble-wave" aria-hidden="true">
              <svg viewBox="-28 -28 56 56" fill="none"><defs><linearGradient id="new-msg-wave-arc" x1="0" y1="0" x2="1" y2="0"><stop stopColor="var(--color-wave-from)"/><stop offset="1" stopColor="var(--color-wave-to)"/></linearGradient></defs><path d="M -17 0 A 17 17 0 0 0 17 0" stroke="url(#new-msg-wave-arc)" strokeWidth="1"/></svg>
            </span>
            <span className="new-msg-bubble-label">{uiText("ui.ChatPanel.newMessages")}</span>
            <span className="new-msg-bubble-arrow" ref={bubbleArrowRef} aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3v9M4.5 8.5L8 12l3.5-3.5"/></svg>
              <svg className="new-msg-bubble-arrow-accent" width="16" height="16" viewBox="0 0 16 16" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><defs><linearGradient id="new-msg-wave-arrow" x1="0" y1="0" x2="1" y2="1"><stop stopColor="var(--color-wave-from)"/><stop offset="1" stopColor="var(--color-wave-to)"/></linearGradient></defs><path d="M8 3v9M4.5 8.5L8 12l3.5-3.5" stroke="url(#new-msg-wave-arrow)"/></svg>
            </span>
          </button>
        )}
      </div>
      {showStats && (
        <SessionStatsPopup
          sessionId={sidRef.current}
          projectPath={projectPath || getWorkspaceDir()}
          onClose={() => setShowStats(false)}
          onCompress={handleManualCompact}
          compactDisabled={compacting || manualCompactingRef.current}
        />
      )}
      {imageRecovery && (
        <ImageRecoveryDialog
          key={imageRecovery.card.id}
          mode={imageRecovery.mode}
          candidates={imageRecovery.candidates}
          currentImageCount={imageRecovery.currentImageCount}
          onCancel={() => setImageRecovery(null)}
          onConfirm={confirmImageRecovery}
        />
      )}
      {/* 内容便签悬浮层：仅当前会话可见，随 tab 显隐 */}
      <PinLayer sessionId={sid} />
      {active && sentAttachment?.sid === sid && (
        <SentAttachmentPreview key={sentAttachment.file.path} file={sentAttachment.file} onClose={() => setSentAttachment(undefined)} />
      )}
      {/* 用户历史提问：宽屏右侧条形导航 / 窄屏右上角按钮 + 搜索抽屉 */}
      <QuestionHistory action={historyAction} sessionId={sid} messages={messages} scrollContainer={scrollEl} onJump={jumpToMessage} />
      <ContextMenu menu={ctxMenu} onClose={closeMenu} />
    </div></MlinIdentity.Provider>
    </WorkAnswers.Provider></WorkView.Provider>
    </ChatFileLinkContext.Provider>
  );
}

/** 「已退出上下文」标记（状态标签徽章·胶囊规格）：单条移出上下文后仍显示历史气泡，用它显式说明
 *  这条已不在模型视野里；重开会话后仍会按磁盘 context_edit 条目显示此标记。
 *  默认样式压住 .msg-from 的继承（大写 + 字间距是那个标题栏的，不是徽章的）。 */
function OutOfContextTag({ className = "" }: { className?: string }): JSX.Element {
  useUiLocale();
  return (
    <span className={`inline-block shrink-0 px-1.5 py-0.5 rounded-full bg-surface-alt text-text-secondary text-[length:var(--text-3xs)] font-normal normal-case tracking-normal align-middle ${className}`}>
      {uiText("ui.ChatPanel.removedFromContext")}</span>
  );
}

function ImageStrippedTag({ className = "" }: { className?: string }): JSX.Element {
  useUiLocale();
  return <span className={`inline-block shrink-0 px-1.5 py-0.5 rounded-full bg-surface-alt text-text-secondary text-[length:var(--text-3xs)] font-normal normal-case tracking-normal align-middle ${className}`}>{uiText("ui.ChatPanel.historicalImagesCleanedUp")}</span>;
}

function ImagePathOnlyTag(): JSX.Element {
  useUiLocale();
  return <span className="inline-block shrink-0 px-1.5 py-0.5 rounded-full bg-surface-alt text-text-secondary text-[length:var(--text-3xs)] font-normal normal-case tracking-normal align-middle">{uiText("ui.ChatPanel.imagesSentAsPathsOnly")}</span>;
}

function SessionAvatar({ sid, live, waiting }: { sid: string; live: boolean; waiting: boolean }) {
  const motion = useActivityMotion(sid, live, waiting);
  return <MintAvatar size={28} motion={motion} idleMotion={!live && !waiting} />;
}

export function AssistantIdentity({ msg, live, motionSid, waiting = false, label, detail }: {
  msg?: ChatMessage; live: boolean; motionSid?: string; waiting?: boolean; label?: string; detail?: WorkingIndicatorDetail;
}): JSX.Element | null {
  useUiLocale();
  const role = msg?.agentRole;
  const mlinName = useMlinIdentity();
  if (mlinName !== undefined && !role) {
    if (!msg?.outOfContext && !msg?.imageStripped) return null;
    return <div className="msg-system-row">{msg.outOfContext ? <OutOfContextTag /> : <ImageStrippedTag />}</div>;
  }
  // 底部 xMo 指示器：头像 + 可选工作状态标签（空闲时不显示文字，对齐 Kimi Code WorkingIndicator）。
  if (!msg && !role) {
    return <div className={`msg-in msg-assistant-identity${live ? " mint-live" : ""}`}>
      {motionSid ? <SessionAvatar sid={motionSid} live={live} waiting={waiting} /> : <MintAvatar size={28} />}
      <LiveStatusText text={(detail?.text || label) ?? ""} fullText={detail?.fullText} serif={!detail} />
    </div>;
  }
  // 逐条消息只保留委派角色标题与上下文标记。
  if (!role && !msg!.outOfContext && !msg!.imageStripped) return null;
  return <div className={`msg-in msg-assistant-identity${live ? " mint-live" : ""}`}>
    {role && <div className="msg-avatar agent" style={{ backgroundColor: roleColor(role), color: "#fff" }}>{role.charAt(0).toUpperCase()}</div>}
    {role && <span>{role}</span>}
    {msg?.outOfContext && <OutOfContextTag />}
    {msg?.imageStripped && !msg.outOfContext && <ImageStrippedTag />}
    {role && msg?.forwarded && <span className="text-text-secondary">{msg.forwardedFrom ? uiText("ui.ChatPanel.from", { v0: msg.forwardedFrom }) : uiText("ui.ChatPanel.forwarded")}</span>}
  </div>;
}

// ── Memo message item: avoids re-rendering all messages on each stream event ──

function forkPointForMessage(msg: ChatMessage): string | undefined {
  if (msg.customType || (msg.outOfContext && !msg.contextDropped)) return undefined;
  if (msg.role === "ai" && (
    msg.turnOutcome === "cancelled" || msg.turnOutcome === "failed" ||
    ["aborted", "error", "toolUse"].includes(msg.stopReason ?? "") ||
    msg.entries?.some(entry => entry.kind === "tool_use")
  )) return undefined;
  return msg.entryId;
}

interface MemoChatMessageProps {
  cleanMlin?: boolean;
  conclusionsOnly?: boolean;
  msg: ChatMessage;
  runningSlices?: RunningProcessSlice[];
  omitProcessKey?: string;
  onInspectProcess?: () => void;
  processActive?: boolean;
  processInterrupted?: boolean;
  conclusions?: StreamEntry[];
  failedVisibleEntries?: StreamEntry[];
  /** 本条消息是否正在增长（只有末尾那条为真）——驱动流式 markdown 与思考块的流式态 */
  streaming: boolean;
  /** 本会话是否处于回合中（重新生成入口的临时不可用判据，与编辑入口同一套） */
  busy: boolean;
  pendingQueueItem?: PendingChatMessage;
  onQueueAction?: (id: string, action: ChatQueueAction) => void;
  userBubble: (msg: ChatMessage, actions: UserBubbleActionProps) => JSX.Element;
  onPin: (text: string) => void;
  /** 重新生成这条回答（撤回它的提问后用原文重发） */
  onRegenerate: (msg: ChatMessage) => void;
  onFork?: (entryId: string) => void;
  onContextMenu: (msg: ChatMessage, e: React.MouseEvent) => void;
  sid: string;
}

/** 独立管理悬浮/焦点操作条显隐，避免 showActions 闭包与 MemoChatMessage 的 onRegenerate 共享 V8 Context 而钉住历史 ChatPanel 作用域 */
function useHoverActions() {
  const [actionsVisible, setActionsVisible] = useState(false);
  const hideTimerRef = useRef<number | null>(null);
  const [actionsFocused, setActionsFocused] = useState(false);
  const showActions = useCallback(() => {
    if (hideTimerRef.current) { clearTimeout(hideTimerRef.current); hideTimerRef.current = null; }
    setActionsVisible(true);
  }, []);
  const scheduleHideActions = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setActionsVisible(false), 1000);
  }, []);
  const onFocusCapture = useCallback(() => setActionsFocused(true), []);
  const onBlurCapture = useCallback((event: React.FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setActionsFocused(false);
  }, []);
  useEffect(() => () => { if (hideTimerRef.current) clearTimeout(hideTimerRef.current); }, []);
  return {
    visible: actionsVisible || actionsFocused,
    showActions,
    scheduleHideActions,
    actionFocusProps: { tabIndex: 0, onFocusCapture, onBlurCapture },
  };
}

export const MemoChatMessage = memo(function MemoChatMessage({ cleanMlin = false, msg: row, conclusionsOnly, runningSlices, omitProcessKey, onInspectProcess, processActive, processInterrupted, conclusions, failedVisibleEntries, streaming, busy, pendingQueueItem, onQueueAction, userBubble, onPin, onRegenerate, onFork, onContextMenu, sid }: MemoChatMessageProps) {
  useUiLocale();
  const mlinDisplayName = useMlinIdentity();
  const subscribeToText = streaming && isStreamingProse(row);
  const latest: ChatMessage | undefined = useChatStore(state => subscribeToText ? state.messagesBySession[sid]?.at(-1) : undefined);
  let msg = latest?.id === row.id && isStreamingProse(latest) ? latest : row;
  const first = msg.entries?.[0];
  if (msg !== row && row.continuationPrefix && first?.kind === "text") {
    msg = { ...row, entries: [{ ...first, text: row.continuationPrefix + first.text }] };
  }
  useLayoutEffect(() => {
    if (msg.role === "ai" && streaming) recordChatCommit(sid);
  }, [msg, sid, streaming]);
  const mainNickname = "xMo";
  // 指令型系统消息的展开/收起（事件型不折叠——无此 state 参与）
  const [sysExpanded, setSysExpanded] = useState(false);
  // Mlin 展示白名单：彻底剥离系统卡片、工具、思考、日志路径与技术展开标记。
  const filteredMlinMsg = useMemo(() => cleanMlin ? filterMlinMessage(msg) : msg, [cleanMlin, msg]);
  // 已折叠轮次只渲染结论，保留原消息引用和分支锚点。
  const rawVisible = (conclusionsOnly ? failedVisibleEntries ?? conclusions : (filteredMlinMsg ?? msg).entries) ?? [];
  const visible = useMemo(() => cleanMlin ? filterMlinEntries(rawVisible) : rawVisible, [cleanMlin, rawVisible]);
  const filteredConclusions = useMemo(() => cleanMlin ? filterMlinEntries(conclusions) : conclusions, [cleanMlin, conclusions]);
  if (cleanMlin && filteredMlinMsg) msg = filteredMlinMsg;

  // 工具 input 查找表(toolUseId → input):隐藏工具调用时,tool-result-only 块仍能取 file_path 做语言高亮
  const toolInputs = useMemo(() => {
    if (cleanMlin) return new Map<string, Record<string, unknown>>();
    const m = new Map<string, Record<string, unknown>>();
    for (const e of msg.entries ?? []) {
      if (e.kind === "tool_use" && e.id) {
        const input = typeof e.input === "object" && e.input !== null ? e.input as Record<string, unknown> : undefined;
        if (input) m.set(e.id, input);
      }
    }
    return m;
  }, [cleanMlin, msg.entries]);

  const hasConclusion = !!filteredConclusions?.length;
  const conclusionMessage = useMemo(() => ({ ...msg, entries: filteredConclusions ?? [] }), [msg, filteredConclusions]);
  const copyText = useMemo(() => getMsgCopyText(msg.role === "ai" ? conclusionMessage : msg), [msg, conclusionMessage]);

  // 操作条显隐：hover 消息立即显示；离开消息后 1s 缓冲（期间鼠标移到按钮上则继续显示）
  const { visible: actionsShown, showActions, scheduleHideActions, actionFocusProps } = useHoverActions();

  if (cleanMlin && !filteredMlinMsg) return null;

  if (msg.role === "user") {
    // 系统消息:统一左侧系统卡片(系统图标 + kind 标签 + 内容),
    // 区别于 assistant(Mint 头像气泡)与 user(右侧气泡)
    const text = typeof msg.text === "string" ? msg.text : "";
    const kind = msg.customType === "system_message" ? String(msg.details?.kind || "unknown") : undefined;
    if (kind) {
      const body = text
        .replace(/^\[系统消息\](-\[[^\]]*\])?\s*/, "");
      // 委派/后台 shell 结果:状态/时长上标题栏,默认折叠,展开看完整内容(6 行封顶滚动);
      // 摘要:内容是 markdown,展开时走 prose 渲染 + 限高滚动;其他 kind:纯文本
      const isResult = kind === "delegation" || kind === "shell" || kind === "human-action";
      const isSummary = kind === "summary";
      const lines = isResult ? body.split("\n") : [];
      const rows = lines.filter((l) => l.startsWith("⏺ "));
      // 标题栏状态取首个 ⏺ 行(多子任务时各任务状态在展开区看全貌)
      const first = rows[0]?.match(/^⏺ (.+?) [-—] (完成|失败|中止|已由用户中断|已由用户中止|已中止|已随权限切换中止|等待你操作)(?: · (\d+)s)?$/);
      const headStatus = first?.[2];
      const headDur = first?.[3];
      // 首个 ⏺ 行的状态/时长已上标题栏,展开内容里跳过该行避免重复
      const firstDotIdx = lines.findIndex((l) => l.startsWith("⏺ "));
      // 主动中止=黄,失败=意外中断(红),完成=绿;「等待你操作」同为黄——它不是结果,只是等人
      const statusColor = (s?: string): string =>
        (s === "中止" || s === "已由用户中断" || s === "已由用户中止" || s === "已中止" || s === "已随权限切换中止" || s === "等待你操作") ? "text-interrupt" : s === "失败" ? "text-fail" : s ? "text-done" : "";
      // 结果型(委派/后台命令)与指令型一样默认折叠——完整内容展开看
      // Every system type is collapsed, including future/legacy kinds.
      const collapsible = true;
      const collapsed = collapsible && !sysExpanded;
      return (
        <div
          className="msg-system-row"
          onContextMenu={(e) => onContextMenu(msg, e)}
        >
          <div className="relative min-w-0 my-1" {...actionFocusProps} onMouseEnter={showActions} onMouseLeave={scheduleHideActions}>
            {/* 无描边(用户 2026-09-15):本气泡无投影,靠 bg-surface-elevated 与聊天区底色的层差分区 */}
            <div className="msg-system-flow msg-bubble-system overflow-hidden">
              {/* 头部:系统图标 + kind 标签(区别于 assistant 的 Mint 头像气泡);指令型整行可点展开/收起 */}
              <button
                type="button"
                className={`flex items-center gap-1.5 px-[14px] pt-1.5 pb-2 w-full text-left text-[length:var(--text-11)] text-text-secondary transition-colors ${collapsible ? "group cursor-pointer select-none hover:text-text-primary" : ""}`}
                onClick={collapsible ? () => setSysExpanded((v) => !v) : undefined}
                aria-expanded={!collapsed}
                
              >
                {/* 头部图标按 kind:委派=bot、后台命令=终端,其余保持感叹号;颜色对齐工具标题(中性灰,不用蓝) */}
                {kind === "delegation" ? (
                  <SubagentIcon size={14} className="text-[var(--color-tool-title)]" />
                ) : kind === "shell" ? (
                  <svg className="shrink-0 text-[var(--color-tool-title)]" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m7 11 2-2-2-2" /><path d="M11 13h4" /><rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
                  </svg>
                ) : (
                  <svg className="shrink-0 text-[var(--color-tool-title)]" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                    <circle cx="8" cy="8" r="6.5" />
                    <path d="M8 7.5V11" />
                    <path d="M8 5h.01" />
                  </svg>
                )}
                <span>{SYSTEM_KIND_LABELS[kind] ?? uiText("ui.ChatPanel.systemMessage")}</span>
                {/* 系统卡片（委派结果 / 后台命令 / 摘要）也会随撤回一并退出上下文 */}
                {msg.outOfContext ? <OutOfContextTag /> : null}
                {msg.imageStripped && !msg.outOfContext ? <ImageStrippedTag /> : null}
                {/* 状态和时长来自首条摘要，只保留文字。 */}
                {headStatus && (
                  <span className="font-semibold" style={{ fontSize: "var(--text-11)" }}>
                    - <span className={statusColor(headStatus)}>{appText(headStatus)}</span>
                    {headDur ? ` · ${headDur}s` : ""}
                  </span>
                )}
                {collapsible && (
                  /* 折叠符号与工具卡一致:右箭头,折叠态 hover 才出现,展开态旋转 90° 常显 */
                  <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={`w-2.5 h-2.5 shrink-0 motion-surface ${collapsed ? "opacity-0 group-hover:opacity-100" : "rotate-90 opacity-100"}`}>
                    <path d="M3.5 2l3 3-3 3" />
                  </svg>
                )}
              </button>
              {/* 内容区（折叠时省略;结果型展开后限高滚动,⏺ 行着色、其余行原文;min-h 兜底空内容也有一行高） */}
              {!collapsed && <div className="px-[14px] pb-1.5 leading-[1.55] min-h-[1.625em]">
                {isResult ? (
                  <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: RESULT_BODY_MAX_HEIGHT }}>
                    {lines.map((row, i) => {
                      if (i === firstDotIdx) return null; // 已上标题栏,不重复显示
                      if (!row.startsWith("⏺ ")) {
                        // 后台命令的日志路径行 → 可点击在文件夹中显示(全量输出按需查看)
                        const logMatch = /^完整输出:\s*(\S.*)$/.exec(row);
                        if (logMatch) {
                          const logPath = logMatch[1]!.trim();
                          return (
                            <button
                              key={i}
                              type="button"
                              onClick={(e) => { e.stopPropagation(); window.electronAPI.shell.revealInFolder(logPath); }}
                              title={uiText("ui.ChatPanel.showInFolder")}
                              className="flex items-center gap-1 max-w-full text-left text-[var(--color-link)] hover:underline transition-colors"
                            >
                              <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" /></svg>
                              <span className="truncate font-mono">{logPath}</span>
                            </button>
                          );
                        }
                        // 「等待你操作」卡片里的授权链接 → 与正文链接同一形制（蓝链 + 新窗口），
                        // 点击由主进程 setWindowOpenHandler 转系统浏览器。不另开 IPC：
                        // 外链通道只该有一条（markdown.ts 的 safeHref 白名单 + 窗口拦截）。
                        // 只认这一种行，不把卡片里所有 URL 都变成链接。
                        const authLink = /^(授权链接|可能相关的链接):\s*(https?:\/\/\S+)$/.exec(row);
                        if (authLink) {
                          const url = authLink[2]!;
                          return (
                            <div key={i} className="flex items-start gap-1 py-0.5">
                              <span className="text-text-secondary shrink-0">{authLink[1]}: </span>
                              <a
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                                title={url}
                                className="flex items-center gap-1 min-w-0 text-[var(--color-link)] hover:underline transition-colors"
                              >
                                <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><path d="M15 3h6v6" /><path d="M10 14 21 3" /></svg>
                                <span className="truncate">{url}</span>
                              </a>
                            </div>
                          );
                        }
                        return row.trim() === "" ? null : (
                          <div key={i} className="text-text-secondary whitespace-pre-wrap [overflow-wrap:anywhere]">{row}</div>
                        );
                      }
                      // 兼容新旧分隔符:新数据用连字符 `-`,存量/旧版主进程仍发 em-dash `—`——两者都解析
                      const m = row.match(/^⏺ (.+?) [-—] (完成|失败|中止|已由用户中断|已由用户中止|已中止|等待你操作)(?: · (\d+)s)?$/);
                      const stateColor = statusColor(m?.[2]);
                      return (
                        // 普通文本流而非 flex:flex 项间的源码换行在选择复制时会作为真实换行保留
                        // (复制结果断行);inline 布局换行折叠为空格,复制文本与视觉一致
                        <div key={i} className="py-0.5 leading-[1.55]">
                            {m ? (
                            <><span className="text-text-primary">{m[1]}</span><span className="text-[length:var(--text-caption)] font-semibold"> - <span className={stateColor}>{appText(m[2])}</span></span>{m[3] && <span className="text-text-secondary/70 text-[length:var(--text-caption)] tabular-nums"> • {m[3]}s</span>}</>
                          ) : (
                            <span className="text-text-secondary">{row.slice(2)}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : isSummary ? (
                  /* leading-relaxed 必须与 prose 同值：上面 maxHeight 的 lh 以本元素行高为准 */
                  <div className="overflow-y-auto overscroll-contain leading-relaxed" style={{ maxHeight: SUMMARY_BODY_MAX_HEIGHT }}>
                    <SystemMarkdown content={displayCompactionSummary(body)} />
                  </div>
                ) : (
                  <div className="whitespace-pre-wrap [overflow-wrap:anywhere] text-text-primary">{body}</div>
                )}
              </div>}
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="msg-in msg-in-user" onContextMenu={pendingQueueItem ? undefined : (e) => onContextMenu(msg, e)}>
        <div className="flex justify-end">
          {/* shrink-0：flex 子项不被压缩（中文 min-content 是单字，压缩会逐字换行）；
             max-w-[60%]：超长文本钳制宽度后由内部 overflow-wrap 换行 */}
          <div className="user-message-frame relative shrink-0 max-w-[60%] min-w-0" {...actionFocusProps} onMouseEnter={showActions} onMouseLeave={scheduleHideActions}>
            {userBubble(msg, {
              text: copyText, visible: actionsShown, pending: pendingQueueItem,
              onQueueAction: pendingQueueItem && !pendingQueueItem.submitting && onQueueAction
                ? action => onQueueAction(pendingQueueItem.id, action) : undefined,
            })}
          </div>
        </div>
      </div>
    );
  }

  if (visible.length === 0) return null;

  // 纯正文保持同一棵 Markdown 子树。结算只变更操作栏与样式，已展开的代码、
  // HTML 预览和键盘焦点不会被执行态切换重置。
  const proseOnly = runningSlices?.length === 1 && !runningSlices[0]!.key
    && runningSlices[0]!.entries.length === visible.length && visible.every(entry => entry.kind === "text");
  const forkPoint = streaming ? undefined : forkPointForMessage(msg);
  const fork = forkPoint && onFork ? () => onFork(forkPoint) : undefined;
  // 群聊消息:按 agentRole 标注角色(头像首字符 + 角色名 + 转发来源标记)
  const role = msg.agentRole;
  const displayName = role ?? mlinDisplayName ?? mainNickname;

  return (
    <div className={`msg-in msg-ai-flow${!mlinDisplayName && hasConclusion && (msg.durationMs !== undefined || msg.usage) ? " msg-with-output-meta" : ""}`} onContextMenu={(e) => onContextMenu((e.target as HTMLElement).closest(".msg-conclusion") ? conclusionMessage : msg, e)} aria-label={displayName}>
      <div className="msg-agent-row">
        <div className="msg-agent-content min-w-0 relative">
          {!cleanMlin && runningSlices && !proseOnly ? <RunningAssistantContent slices={runningSlices} omitProcessKey={omitProcessKey} sessionId={sid} messageId={String(msg.id)} toolInputs={toolInputs} streaming={streaming} active={processActive} interrupted={processInterrupted} onInspect={onInspectProcess} onContextMenu={onContextMenu} /> : <AssistantContent entries={visible} conclusions={filteredConclusions ?? []} messageId={String(msg.id)} toolInputs={toolInputs}
            streaming={streaming}
            actionEvents={{ ...actionFocusProps, onMouseEnter: showActions, onMouseLeave: scheduleHideActions }}
            actions={!mlinDisplayName && hasConclusion && <BubbleActions
            text={copyText}
            pin={{ onPin, sid }}
            visible={actionsShown}
            fork={fork}
            metadata={(msg.durationMs !== undefined || msg.usage) && (
              <div className="msg-output-meta flex flex-wrap items-center gap-x-2 text-[length:var(--text-2xs)] text-text-muted tabular-nums">
                {msg.durationMs !== undefined && <span>{(msg.durationMs / 1000).toFixed(1)}s</span>}
                {msg.usage && (() => {
                  const total = (msg.usage.inputTokens || 0) + (msg.usage.cacheReadTokens || 0) + (msg.usage.cacheWriteTokens || 0);
                  const read = msg.usage.cacheReadTokens || 0;
                  return <span className="break-words">
                    {uiText("ui.ChatPanel.input")}{formatTokenCount(total)}
                    {" · "}{uiText("ui.ChatPanel.output")}{formatTokenCount(msg.usage.outputTokens || 0)}
                    {/* 0% 也要显示：这一行是用户找「哪一轮没命中缓存」的唯一入口，
                        隐藏 0 会让最该看的那几行凭空消失，还会被当成数据缺失
                        （2026-10-30 用户按 41.28% 的平均值反查时正是卡在这里） */}
                    {total > 0 ? uiText("ui.ChatPanel.cacheHit", { v0: ((read / total) * 100).toFixed(2) }) : ""}
                  </span>;
                })()}
              </div>
            )}
            regenerate={{ disabledReason: rewindUnavailableReason(msg, busy, "重新生成"), onClick: () => onRegenerate(msg) }}
          />} />}
        </div>
      </div>
    </div>
  );
});

// 用户消息气泡(模块级稳定组件——嵌套定义每次渲染重建类型会致整棵 remount,输入/按钮事件丢失)
interface UserBubbleActionProps {
  pending?: PendingChatMessage;
  onQueueAction?: (action: ChatQueueAction) => void;
  text: string;
  visible: boolean;
}

function UserBubble({ active, msg, editing, draft, editDisabledReason, onStartEdit, onDraftChange, onCommit, onCancel, onViewImage, onPreviewAttachment, actions, cleanMlin = false }: {
  active: boolean;
  msg: ChatMessage;
  /** 有值 = 编辑入口置灰（原因为 title，如回合进行中 / 气泡未认领到条目 id） */
  editDisabledReason?: string;
  editing: boolean;
  draft?: string;
  onStartEdit: () => void;
  onDraftChange: (v: string) => void;
  onCommit: (text: string) => void;
  onCancel: () => void;
  onViewImage?: (src: string, name: string, source?: HTMLElement) => void;
  onPreviewAttachment: (file: AttachItem) => void;
  actions: UserBubbleActionProps;
  cleanMlin?: boolean;
}): JSX.Element {
  useUiLocale();
  const bubbleRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLElement | null>(null);
  const editOrigin = useRef<MessageEditOrigin>(undefined);
  const [, refreshReceipt] = useState(0);
  const receiptExpiresAt = msg.timestamp + 2500;
  useEffect(() => {
    if (actions.pending || !msg.details?.queueId) return;
    const remaining = receiptExpiresAt - Date.now();
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => refreshReceipt(value => value + 1), remaining);
    return () => window.clearTimeout(timer);
  }, [actions.pending, msg.details?.queueId, receiptExpiresAt]);
  const startEditAtBubble = () => {
    const bubble = bubbleRef.current;
    frameRef.current = bubble?.closest<HTMLElement>(".user-message-frame") ?? null;
    editOrigin.current = undefined;
    if (bubble && motionAllowed(bubble)) {
      const { width, height } = bubble.getBoundingClientRect();
      const { borderRadius, backgroundColor } = getComputedStyle(bubble);
      editOrigin.current = { width, height, borderRadius, backgroundColor };
    }
    onStartEdit();
  };
  const quoted = cleanMlin && msg.text ? readMlinQuote(msg.text) : undefined;
  const queued = !!actions.pending || (!!msg.details?.queueId && Date.now() < receiptExpiresAt);
  const attachmentSurface = editing ? "bg-surface-alt" : "bg-white/10";
  const attachments = msg.attaches && msg.attaches.length > 0 && (
    <div className="flex gap-1.5 mb-2 flex-wrap">
      {msg.attaches.map((a, i) => (
        a.kind === "image" ? (
          a.dataUrl ? (
            /* max-w 必须是**固定长度**：写成 min(260px,100%) 会让「百分比依赖气泡宽度、气泡宽度又取决于图片」
               形成循环依赖——算固有宽度时百分比按 auto 处理，图片按原始宽度撑气泡（宽图把气泡顶到外层
               60% 上限，图片自己却仍被压回 260px，右边空一大块）。min-w-0 保证窄窗口下仍能被 flex 收缩 */
            <button key={`img-${i}`} type="button" disabled={!onViewImage}
              className="md-transform-origin min-w-0 cursor-zoom-in overflow-hidden"
              onClick={event => onViewImage?.(a.dataUrl!, a.name, event.currentTarget)}>
              <img src={a.dataUrl} alt={a.name} className="max-w-[260px] max-h-[220px] object-contain" />
            </button>
          ) : (
            <HistoryImage key={a.path + i} active={active} file={a} open={onViewImage} preview={onPreviewAttachment} />
          )
        ) : (
          <button type="button" title={a.name} onClick={() => onPreviewAttachment(a)} key={`udoc-${i}`} className={`flex items-center gap-1.5 px-2 py-1 rounded-full max-w-[200px] focus-visible:outline ${attachmentSurface}`}>
            <DocIcon name={a.name} />
            <span className="text-[length:var(--text-11)] truncate">{a.name}</span>
          </button>
        )
      ))}
    </div>
  );
  if (editing) {
    const cancelEditAtBubble = () => {
      const frame = frameRef.current;
      if (frame?.contains(document.activeElement)) frame.focus({ preventScroll: true });
      onCancel();
    };
    return (
      <MessageEditComposer draft={draft ?? ""} onDraftChange={onDraftChange} onSubmit={onCommit}
        onCancel={cancelEditAtBubble} disabledReason={editDisabledReason} origin={editOrigin.current}>
        {attachments}
      </MessageEditComposer>
    );
  }

  return (
    <div className="flex gap-4 items-start">
      <div className="min-w-0">
        <div ref={bubbleRef} className={`msg-bubble-user px-[15px] py-[9px] leading-[1.55] overflow-hidden min-w-0 [overflow-wrap:anywhere]${queued ? " ml-auto w-fit max-w-full" : ""}`}>
          {attachments}
          {!attachments && actions.pending?.filenames.map((name, index) => (
            <div key={index} className="flex items-center gap-1.5 text-xs"><DocIcon name={name} />{name}</div>
          ))}
          {quoted && <div className="mlin-sent-quote" data-mlin-sent-quote>{quoted.snippet}</div>}
          {msg.text ? <UserMessageText text={quoted?.body ?? msg.text} /> : null}
        </div>
        {queued && <div className="flex flex-wrap items-center justify-end gap-x-2 mt-0.5 min-h-[26px]">
          <span role="status" className="text-xs text-text-muted">
            {uiText(actions.pending ? "ui.ChatInput.queueWaiting" : "ui.ChatInput.queueReceived")}
          </span>
          {actions.onQueueAction && <QueuedChatActions onAction={actions.onQueueAction} />}
        </div>}
        {!actions.pending && (!cleanMlin || msg.outOfContext || msg.imageStripped || msg.imagesPathOnly) && <div className="flex items-center justify-between gap-1 mt-0.5 min-h-6">
          {!cleanMlin && <BubbleActions text={actions.text} visible={actions.visible} edit={{ disabledReason: editDisabledReason, onClick: startEditAtBubble }} inline />}
          {msg.outOfContext ? <OutOfContextTag /> : null}
          {msg.imageStripped && !msg.outOfContext ? <ImageStrippedTag /> : null}
          {msg.imagesPathOnly ? <ImagePathOnlyTag /> : null}
        </div>}
      </div>
    </div>
  );
}
