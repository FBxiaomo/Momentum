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

    @Test fun desktopDotWaveIsContinuousAndMatchesCssKeyframes() {
        assertEquals(0f, sessionDotLift(0f), .00001f)
        assertEquals(1f, sessionDotLift(.26f), .00001f)
        assertEquals(0f, sessionDotLift(.54f), .00001f)
        assertEquals(0f, sessionDotLift(1f), .00001f)
        assertTrue(sessionDotLift(.13f) in .45f..0.55f)
        assertTrue(sessionDotLift(.40f) in .45f..0.55f)
    }
}
