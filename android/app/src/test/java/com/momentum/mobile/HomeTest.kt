package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class HomeTest {
    @Test fun periodicSyncDoesNotChangeTheOnlineMarkerOrObserveEveryRefresh() {
        assertTrue(showHomeSync(connecting = true, initialSummary = false) { false })
        assertTrue(showHomeSync(connecting = false, initialSummary = true) { true })
        assertFalse(showHomeSync(connecting = false, initialSummary = true) { false })
        assertFalse(showHomeSync(connecting = false, initialSummary = false) { error("Unexpected refresh observation") })
    }

    @Test fun greetingUsesLocalHourAndHolidayPriority() {
        assertTrue(homeGreeting(12, 25, 1).first.contains("Merry Christmas"))
        assertTrue(homeGreeting(12, 24, 18).first.contains("平安夜"))
        assertTrue(homeGreeting(1, 1, 2).first.contains("新年快乐"))
        assertTrue(homeGreeting(2, 17, 1, 1, 1).first.contains("春节"))
        assertFalse(homeGreeting(2, 17, 1, 1, 1, true).first.contains("春节"))
        assertTrue(homeGreeting(7, 14, 2).first.contains("夜行"))
        assertTrue(homeGreeting(7, 14, 7).first.contains("早上"))
    }

    @Test fun greetingsVaryWithoutRequiringAnyPersonalHistory() {
        for (hour in 0..23) {
            val samples = (0..2).map { homeGreeting(3, 25, hour, variation = it) }
            assertEquals(3, samples.distinct().size)
            assertEquals(samples, (0..2).map { homeGreeting(3, 25, hour, variation = it) })
        }
        assertTrue(homeGreeting(7, 14, 20).first.contains("晚上"))
        assertTrue(homeGreeting(10, 24, 20).first.contains("程序员"))
        assertTrue(homeGreeting(2, 18, 20, 12, 29, lunarEve = true).first.contains("除夕"))
        assertTrue(homeGreeting(10, 5, 5, 8, 15).first.contains("中秋"))
        assertFalse(homeGreeting(10, 5, 5, 8, 15, leapMonth = true).first.contains("中秋"))
        assertTrue(homeGreeting(6, 17, 10, variation = 1, weekday = java.util.Calendar.SUNDAY).first.contains("周末"))
    }

    @Test fun greetingCountsOnlyCurrentKnownActivity() {
        val project = PcItem("p", "工作")
        val pending = HomeSession(project, PcItem("t", "待确认", running = true, awaitingInput = true))
        val running = HomeSession(project, PcItem("r", "执行", running = true))
        val work = homeOverview(listOf(pending, running))
        assertEquals("1 项等你确认，1 项正在进行。", greetingDetail("你好", 3, work, 1))
        assertEquals("你好", greetingDetail("你好", null, work, 1))
        assertEquals("你好", greetingDetail("你好", 3, null, 1))
        assertEquals("先在电脑上打开一个项目吧。", greetingDetail("你好", 0, homeOverview(emptyList()), 1))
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
