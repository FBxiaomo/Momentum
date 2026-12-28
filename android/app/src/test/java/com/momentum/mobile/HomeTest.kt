package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class HomeTest {
    @Test fun greetingUsesLocalHourAndHolidayPriority() {
        assertTrue(homeGreeting(12, 25, 1).first.contains("Merry Christmas"))
        assertTrue(homeGreeting(12, 24, 18).first.contains("平安夜"))
        assertTrue(homeGreeting(1, 1, 2).first.contains("新年快乐"))
        assertTrue(homeGreeting(2, 17, 1, 1, 1).first.contains("春节"))
        assertFalse(homeGreeting(2, 17, 1, 1, 1, true).first.contains("春节"))
        assertTrue(homeGreeting(7, 14, 2).first.contains("夜行"))
        assertTrue(homeGreeting(7, 14, 7).first.contains("早上"))
    }

    @Test fun overviewSeparatesAwaitingInputRunningAndKnownRecentActivity() {
        val p = PcItem("project", "项目")
        fun s(id: String, running: Boolean, updated: Long, waiting: Boolean = false) =
            HomeSession(p, PcItem(id, id, running = running, updatedAt = updated, awaitingInput = waiting))
        val result = homeOverview(listOf(s("older", false, 10), s("newer", false, 20),
            s("unknown", false, 0), s("running", true, 30), s("waiting", true, 40, true),
            s("", false, 100)))
        assertEquals(listOf("waiting"), result.waiting.map { it.session.id })
        assertEquals(listOf("running"), result.running.map { it.session.id })
        assertEquals(listOf("newer", "older"), result.recent.map { it.session.id })
    }
}
