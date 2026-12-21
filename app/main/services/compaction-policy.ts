/**
 * Momentum 的自动上下文压缩策略：不提供手动压缩与用户可调阈值，统一由模型窗口决定触发点。
 *
 * 预留区同时承担两件事：在窗口约 80% 处触发，给摘要调用和下一轮输出留出余地；
 * 小窗口模型至少保留 Pi 默认的 16K 安全余量，避免压缩请求本身溢出。
 */
export const AUTO_COMPACTION_TRIGGER_RATIO = 0.8;
export const MIN_AUTO_COMPACTION_RESERVE_TOKENS = 16_384;
export const MAX_AUTO_COMPACTION_KEEP_RECENT_TOKENS = 20_000;

export interface CompactionSettingsLike {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
}

/** Pi 以 `contextTokens > contextWindow - reserveTokens` 判定压缩，这里返回对应的触发 token 数。 */
export function autoCompactionTriggerTokens(contextWindow: number): number {
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 1) return 0;
  const target = Math.floor(contextWindow * AUTO_COMPACTION_TRIGGER_RATIO);
  const reserve = Math.min(Math.max(MIN_AUTO_COMPACTION_RESERVE_TOKENS, contextWindow - target), contextWindow - 1);
  return contextWindow - reserve;
}

/** 把固定策略套到用户/导入的 Pi 设置上：自动压缩始终开启，导入的更大预留区继续生效。 */
export function applyAutoCompactionPolicy(settings: CompactionSettingsLike, contextWindow: number | undefined): CompactionSettingsLike {
  if (!contextWindow || !Number.isSafeInteger(contextWindow) || contextWindow <= 1) {
    return { ...settings, enabled: true };
  }
  const trigger = autoCompactionTriggerTokens(contextWindow);
  const reserveTokens = Math.max(settings.reserveTokens, contextWindow - trigger);
  const effectiveTrigger = contextWindow - reserveTokens;
  const keepRecentTokens = Math.min(
    settings.keepRecentTokens,
    MAX_AUTO_COMPACTION_KEEP_RECENT_TOKENS,
    Math.max(1, Math.floor(effectiveTrigger / 3)),
  );
  return { ...settings, enabled: true, reserveTokens, keepRecentTokens };
}
