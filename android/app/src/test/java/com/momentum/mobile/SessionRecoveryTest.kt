package com.momentum.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionRecoveryTest {
    @Test fun navigationIsIndependentOfDesktopWindows() {
        assertEquals("session.snapshot", conversationReadCommand("existing"))
        assertEquals("session.create", conversationReadCommand(""))
        val legacy = LinkError("项目未打开", "PROJECT_NOT_OPEN")
        assertTrue(legacy.unavailable)
        assertTrue(legacy.detail.contains("更新电脑端"))
        assertTrue(LinkError("", "PROJECT_NOT_FOUND").unavailable)
        assertTrue(LinkError("", "SESSION_NOT_FOUND").unavailable)
        assertEquals(false, LinkError("超时").unavailable)
    }

    @Test fun expandingAndCollapsingFoldersAreIndependentOfOneAnother() {
        var opened = toggleExpandedProject(emptySet(), "first")
        opened = toggleExpandedProject(opened, "second")
        assertEquals(setOf("first", "second"), opened)
        opened = toggleExpandedProject(opened, "first")
        assertEquals(setOf("second"), opened)
        assertEquals(setOf("second", "first"), toggleExpandedProject(opened, "first"))
        assertEquals(emptySet<String>(), toggleExpandedProject(opened, "second"))
    }

    @Test fun retryIsBoundedAndNeverDisappearsAfterManyFailures() {
        assertEquals(listOf(1000L, 2000L, 4000L, 8000L, 16000L, 30000L, 30000L),
            (0..6).map(::reconnectDelayMillis))
        assertEquals(30000L, reconnectDelayMillis(Int.MAX_VALUE))
        assertEquals(1000L, reconnectDelayMillis(-1))
    }

    @Test fun unstableHandshakesDoNotEraseBackoffUntilTwoHeartbeatsHavePassed() {
        val waits = ConnectionBackoff()
        assertEquals(1000L, waits.interrupted(100))
        waits.connected(2500)
        assertEquals(2000L, waits.interrupted(2800))
        waits.connected(4900)
        assertEquals(4000L, waits.interrupted(5000))
        waits.connected(10000)
        assertEquals(1000L, waits.interrupted(40000))
    }

    @Test fun queueOverflowIsRejectedBeforeTheSocketCanCancelItself() {
        val limit = 16L * 1024 * 1024
        assertTrue(fitsSocketQueue(limit, 0))
        assertEquals(false, fitsSocketQueue(limit + 1, 0))
        assertEquals(false, fitsSocketQueue(8192, limit - 8191))
        assertTrue(fitsSocketQueue(8192, limit - 8192))
    }

    @Test fun keepNewEditsAndPrioritizeActiveProjectWithoutChangingTheSourceList() {
        assertEquals("下条", remainingDraft("上一条", "上一条下条"))
        assertEquals("重写", remainingDraft("上一条", "重写"))
        assertEquals("", remainingDraft("已发", "已发"))
        val rows = listOf(PcItem("a", "甲"), PcItem("b", "乙"), PcItem("c", "丙"))
        assertEquals(listOf("c","a","b"), prioritizeDrawerProject(rows, "c").map { it.id })
        assertEquals(rows, prioritizeDrawerProject(rows, null))
        assertEquals("a", rows.first().id)
    }

    @Test fun aSlowCommandDoesNotCancelThePollingLoop() = kotlinx.coroutines.runBlocking {
        val slow = kotlinx.coroutines.CompletableDeferred<String>()
        try {
            awaitDesktopResult(slow, 10L)
            org.junit.Assert.fail("A timeout must be surfaced")
        } catch (_: java.net.SocketTimeoutException) {
            assertTrue(slow.isActive)
        }
        assertEquals("later", awaitDesktopResult(kotlinx.coroutines.CompletableDeferred("later")))
    }

    @Test fun runningMetadataRefreshDoesNotEraseTheLatestUnpersistedReply() {
        assertTrue(retainPartial(true, true, false, "片段 320", null))
        assertEquals(false, retainPartial(true, true, true, "片段 320", null))
        assertEquals(false, retainPartial(true, true, false, "片段 320", "片段 320"))
        assertEquals(false, retainPartial(false, true, false, "片段 320", null))
        assertEquals(false, retainPartial(true, false, false, "片段 320", "正文"))
    }

    @Test fun desktopDotWaveIsContinuousAndMatchesCssKeyframes() {
        assertEquals(0f, sessionDotLift(0f), .00001f)
        assertEquals(1f, sessionDotLift(.26f), .00001f)
        assertEquals(0f, sessionDotLift(.54f), .00001f)
        assertEquals(0f, sessionDotLift(1f), .00001f)
        assertTrue(sessionDotLift(.13f) in .45f..0.55f)
        assertTrue(sessionDotLift(.40f) in .45f..0.55f)
    }
}
