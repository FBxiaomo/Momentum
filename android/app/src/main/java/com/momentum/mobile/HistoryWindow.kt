package com.momentum.mobile

// 新电脑只发送当前阅读锚点以前的内容。旧电脑仍按原窗口扩展。
internal const val INITIAL_HISTORY = 48

internal suspend fun <T> readHistoryWithinBudget(requested: Int, read: suspend (Int) -> T): Pair<Int, T> {
    var limit = requested.coerceAtLeast(1)
    while (true) {
        try { return limit to read(limit) }
        catch (error: LinkError) {
            if (error.code != "HISTORY_TOO_LARGE" || limit == 1) throw error
            limit = (limit / 2).coerceAtLeast(1)
        }
    }
}

/** 仅按服务器稳定消息 ID 合并。锚点消失时用最新窗口重建，避免拼出两个分支。 */
internal fun mergeHistoryWindow(previous: List<PcLine>, fresh: List<PcLine>): List<PcLine>? {
    val first = fresh.firstOrNull()?.stableKey?.takeIf { it.isNotEmpty() && !it.startsWith("legacy:") } ?: return null
    val index = previous.indexOfFirst { it.stableKey == first }
    if (index < 0) return null
    if (index == 0) return fresh
    val keys = fresh.mapTo(hashSetOf()) { it.stableKey }
    return previous.take(index).filterNot { it.stableKey in keys } + fresh
}

internal fun prependHistoryPage(current: List<PcLine>, before: String, older: List<PcLine>): List<PcLine>? {
    if (current.firstOrNull()?.stableKey != before || before.isBlank()) return null
    val seen = current.mapTo(hashSetOf()) { it.stableKey }
    val extra = older.filter { it.stableKey.isNotEmpty() && seen.add(it.stableKey) }
    return if (extra.isEmpty() && older.isNotEmpty()) null else extra + current
}
