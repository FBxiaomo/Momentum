import type { ContextComposition, LastModelRequest } from "@shared/context-composition";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { useChatStore } from "../stores/chat-store";
import { formatNumber } from "../lib/locale-format";
import { uiText, useUiLocale } from "../lib/i18n";
import { useState, useEffect, useMemo } from "react";
import { Modal } from "./ui/Modal";
import { formatTokenWindow, formatTokenCount } from "../lib/token-format";

/**
 * 会话统计弹窗。
 *
 * 两条硬约束（用户 2026-10-29）：
 * 1. **空会话也要有完整骨架**：没有数字就只显示数据项名称，不写 0、也不退化成「暂无数据」；
 * 2. **账户信息与会话分离**：余额与套餐额度统一由输入卡片的供应商账户入口展示。
 *
 * 费用估算已移除（那个数字既不是实付、也与账单对不上，摆在这里只会误导）。
 */

interface SessionStats {
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  totalMessages: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  contextComposition?: ContextComposition;
  contextUsage?: { percent: number | null; tokens: number; contextWindow: number };
  lastModelRequest?: LastModelRequest;
}

function bytes(size: number) {
  if (size >= 1_000_000) return (size / 1_000_000).toFixed(2) + " MB";
  if (size >= 1000) return (size / 1000).toFixed(1) + " KB";
  return size + " B";
}

function duration(ms: number) {
  return ms >= 1000 ? (ms / 1000).toFixed(2) + " s" : (ms < 1 ? "<1" : Math.round(ms)) + " ms";
}

const contextBuckets = [
  ["rules", "bg-accent"], ["conversation", "bg-success"], ["toolResults", "bg-warning"],
  ["memory", "bg-link"], ["summary", "bg-text-muted"],
] as const;

/** 一行「名称 —— 数值」：没有值就只留名称（空会话的形态） */
function Row({ label, value, title }: { label: string; value?: string; title?: string }): JSX.Element {
  return (
    <div className="flex justify-between gap-3" title={value ? title : undefined}>
      <span className="text-text-secondary">{label}</span>
      {value ? <span className="text-text-primary tabular-nums text-right">{value}</span> : null}
    </div>
  );
}

export function SessionStatsPopup({ sessionId, projectPath, onClose, onCompress, compactDisabled }: {
  sessionId: string; projectPath: string; onClose: () => void; onCompress?: () => void; compactDisabled?: boolean;
}) {
  useUiLocale();
  const [stats, setStats] = useState<SessionStats | null>(null);
  const sessionMessages = useChatStore(state => state.messagesBySession[sessionId]);
  // Keep the original main-session metric: cache reads / all input, including cold starts.
  const cacheRate = useMemo(() => {
    let read = 0, input = 0, write = 0;
    for (const message of sessionMessages ?? []) {
      const usage = message.usage;
      read += usage?.cacheReadTokens ?? 0;
      input += usage?.inputTokens ?? 0;
      write += usage?.cacheWriteTokens ?? 0;
    }
    const total = read + input + write;
    return total > 0 ? ((read / total) * 100).toFixed(2) : null;
  }, [sessionMessages]);

  useEffect(() => {
    let cancelled = false;
    setStats(null);
    window.electronAPI.agent.sessionStats(sessionId, projectPath).then((data) => {
      if (cancelled || !data) return;
      setStats(data as unknown as SessionStats);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [sessionId, projectPath]);

  const fmtPct = (p: number) => p > 0 ? `${p.toFixed(2)}%` : "<0.01%";
  // 0 与「还没数据」在这里是同一种表达：留空，不写 0
  const count = (n: number | undefined) => (n ? formatNumber(n) : undefined);
  const tokens = (n: number | undefined) => (n ? formatTokenCount(n) : undefined);
  const last = stats?.lastModelRequest;
  const route = last?.route === "direct" ? uiText("context.direct") : last?.route === "proxy" ? uiText("context.proxy") : undefined;
  const response = [
    last?.localEndpoint && uiText("context.localEndpoint"),
    last?.httpStatus && `HTTP ${last.httpStatus}`,
    last?.interrupted && uiText("context.interrupted"),
  ].filter(Boolean).join(" · ");

  return (
    <Modal overlayClassName="bg-black/40" onClose={onClose}>
      <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] p-5 max-w-sm w-full max-h-[90vh] flex flex-col shadow-2xl mx-4">
        <div className="flex shrink-0 items-center justify-between mb-4">
          <span className="text-sm font-medium text-text-primary">{uiText("ui.SessionStatsPopup.sessionStatistics")}</span>
          <DialogCloseButton onClick={onClose} />
        </div>

        <div className="space-y-3 text-xs min-h-0 overflow-y-auto -mr-2 pr-2">
          <div className="grid grid-cols-2 gap-2">
            {[
              { label: uiText("ui.SessionStatsPopup.userMessages"), value: count(stats?.userMessages) },
              { label: uiText("ui.SessionStatsPopup.aiResponses"), value: count(stats?.assistantMessages) },
              { label: uiText("ui.SessionStatsPopup.toolCalls"), value: count(stats?.toolCalls) },
              { label: uiText("ui.SessionStatsPopup.totalMessages"), value: count(stats?.totalMessages) },
            ].map(({ label, value }) => (
              <div key={label} className="flex items-baseline justify-between gap-2 bg-surface-alt rounded-[var(--radius-lg)] px-2.5 py-2">
                <span className="text-text-secondary">{label}</span>
                {value ? <span className="text-text-primary font-medium tabular-nums">{value}</span> : null}
              </div>
            ))}
          </div>

          <div className="border-t border-border pt-3">
            <div className="text-text-secondary mb-2">{uiText("ui.SessionStatsPopup.tokenUsage")}</div>
            <div className="space-y-1">
              <Row label={uiText("ui.SessionStatsPopup.input")} value={tokens(stats?.tokens.input)} />
              <Row label={uiText("ui.ChatPanel.output")} value={tokens(stats?.tokens.output)} />
              {!!stats?.tokens.cacheRead && <Row label={uiText("ui.SessionStatsPopup.cacheRead")} value={tokens(stats.tokens.cacheRead)} />}
              {!!stats?.tokens.cacheWrite && <Row label={uiText("ui.SessionStatsPopup.cacheWrite")} value={tokens(stats.tokens.cacheWrite)} />}
              {/* 子分割线：比段落分割线更淡，表示「这是上面这一组的合计」 */}
              <div className="flex justify-between border-t border-border/50 pt-1 mt-1">
                <span className="text-text-secondary">{uiText("ui.SessionStatsPopup.total")}</span>
                {stats?.tokens.total ? (
                  <span className="text-text-primary font-medium tabular-nums">{formatTokenCount(stats.tokens.total)}</span>
                ) : null}
              </div>
            </div>
          </div>

          {stats?.contextUsage && (() => {
            const { percent, tokens: used, contextWindow } = stats.contextUsage;
            const pct = percent == null ? null : Math.max(0, Math.min(100, percent));
            const fill = pct === null ? undefined : pct >= 88 ? "bg-danger" : pct >= 75 ? "bg-warning" : "bg-accent";
            const usedText = tokens(used);
            const limitText = formatTokenWindow(contextWindow);
            const summary = [
              usedText && limitText ? `${usedText} / ${limitText}` : usedText ?? limitText,
              percent == null ? undefined : fmtPct(percent),
            ].filter(Boolean).join(" · ");
            return (
              <div className="border-t border-border pt-3 space-y-1.5">
                <div className="text-text-secondary">{uiText("ui.SessionStatsPopup.contextUsage")}</div>
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full bg-surface-alt"
                  role="progressbar" aria-label={uiText("ui.SessionStatsPopup.contextUsage")}
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct === null ? undefined : Math.round(pct * 100) / 100}
                >
                  {fill && <div className={`h-full rounded-full ${fill}`} style={{ width: `${pct}%` }} />}
                </div>
                {summary ? <div className="text-text-primary tabular-nums">{summary}</div> : null}
              </div>
            );
          })()}
          {last && (route || response || last.requestBytes != null || last.foldedToolResults > 0 || last.firstOutputMs != null || last.waitForHeadersMs != null || last.lastGatewayStatus) && (
            <div className="border-t border-border pt-3 space-y-1">
              <p className="text-text-secondary mb-1">{uiText("context.lastRequest")}</p>
              {response && <Row label={uiText("context.response")} value={response} />}
              {route && <Row label={uiText("context.route")} value={route} title={uiText("context.routeHint")} />}
              {last.lastGatewayStatus && last.lastGatewayStatus !== last.httpStatus &&
                <Row label={uiText("context.lastGateway")} value={`HTTP ${last.lastGatewayStatus}`} />}
              {last.requestBytes != null && <Row label={uiText("context.bodySize")}
                value={[bytes(last.requestBytes), last.requestEncoding].filter(Boolean).join(" · ")} />}
              {last.uploadMs != null && <Row label={uiText("context.upload")} value={duration(last.uploadMs)} title={uiText("context.uploadHint")} />}
              {last.waitForHeadersMs != null && <Row label={uiText("context.waitHeaders")} value={duration(last.waitForHeadersMs)} title={uiText("context.waitHint")} />}
              {last.firstOutputMs != null && <Row label={uiText("context.firstOutput")} value={duration(last.firstOutputMs)} title={uiText("context.firstOutputHint")} />}
              {last.foldedToolResults > 0 && <Row label={uiText("context.shortenedTools")} value={count(last.foldedToolResults)} />}
              {last.foldedImages > 0 && <Row label={uiText("context.omittedImages")} value={count(last.foldedImages)} />}
              {last.toolBytesSaved > 0 && <Row label={uiText("context.toolSavings")} value={bytes(last.toolBytesSaved)} title={uiText("context.toolSavingsHint")} />}
            </div>
          )}

          {stats?.contextComposition && Object.values(stats.contextComposition).some(Boolean) && (
            <div className="border-t border-border pt-3 space-y-1">
              <p className="text-text-secondary">{uiText("context.parts")}</p>
              <p className="text-text-muted">{uiText("context.estimate")}</p>
              {contextBuckets.some(([key]) => stats.contextComposition![key] > 0) && (
                <div className="flex h-1.5 w-full overflow-hidden rounded-full" aria-hidden="true">
                  {contextBuckets.map(([key, color]) => {
                    const value = stats.contextComposition![key];
                    return value ? <span key={key} className={color} style={{ flex: value }} /> : null;
                  })}
                </div>
              )}
              {([...contextBuckets.map(([key]) => key), "images"] as const).map(key => {
                const value = stats.contextComposition![key];
                return value ? <Row key={key} label={uiText("context." + key)} value={key === "images" ? count(value) : tokens(value)} /> : null;
              })}
            </div>
          )}
          <div className="border-t border-border pt-3">
            <Row
              label={uiText("ui.ChatInput.averageCacheHitRate").trim()}
              value={cacheRate !== null ? `${cacheRate}%` : undefined}
              title={uiText("ui.ChatInput.includesColdStartTurnsProviderCachesMay")}
            />
          </div>

        </div>
        {onCompress && (
          <div className="border-t border-border pt-3 mt-3 flex shrink-0 justify-end">
            <button type="button" onClick={onCompress} disabled={compactDisabled} className="update-install-btn">
              {uiText("ui.SessionStatsPopup.compactSession")}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
