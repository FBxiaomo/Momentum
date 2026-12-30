package com.momentum.mobile

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class HistoryWindowTest {
    private fun rows(vararg keys: String) = keys.map { PcLine(false, "正文 $it", stableKey = it) }

    @Test fun prependDoesNotDropANewReplyOrDuplicateTheAnchor() {
        val combined = prependHistoryPage(rows("b","c","d"), "b", rows("a","b"))
        assertEquals(rows("a","b","c","d"), combined)
        assertNull(prependHistoryPage(rows("c"), "b", rows("a")))
    }

    @Test fun changingTailKeepsTheLoadedPrefixOnlyOnTheSameBranch() {
        val old = rows("a","b","c")
        val incoming = rows("b","c","d").map { if (it.stableKey == "c") it.copy(text = "更新") else it }
        assertEquals(rows("a") + incoming, mergeHistoryWindow(old, incoming))
        assertNull(mergeHistoryWindow(old, rows("other")))
        assertNull(mergeHistoryWindow(old, emptyList()))
    }

    @Test fun onlyAnExplicitBudgetRejectionCanRetryARead() = runBlocking {
        val calls = mutableListOf<Int>()
        val result = readHistoryWithinBudget(48) {
            calls += it
            if (it > 6) throw LinkError("过大", "HISTORY_TOO_LARGE")
            "已读取"
        }
        assertEquals(6 to "已读取", result)
        assertEquals(listOf(48, 24, 12, 6), calls)
        calls.clear()
        try {
            readHistoryWithinBudget<Unit>(48) { calls += it; throw LinkInterrupted() }
            fail("Cannot retry a disconnected channel")
        } catch (_: LinkInterrupted) {
            assertEquals(listOf(48), calls)
        }
    }
}
