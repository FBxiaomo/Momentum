package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class ExecutionTrackerTest {
    private fun update(id: String, state: ExecutionState, kind: ExecutionKind = ExecutionKind.Command, duration: Long? = null) =
        ExecutionSummary(ExecutionPhase.Running, listOf(ExecutionStep(id, kind, state, duration)))

    @Test fun errorWithoutAToolRemainsVisibleUntilANewTurn() {
        val tracker = ExecutionTracker()
        tracker.apply("error")
        tracker.apply("turn_end")
        assertEquals(ExecutionPhase.Failed, tracker.live?.phase)
        assertEquals(0, tracker.live?.count)
        tracker.apply("turn_start")
        assertNull(tracker.live)
    }

    @Test fun oneCallSurvivesSeveralUpdatesAndResultWins() {
        val tracker = ExecutionTracker()
        repeat(5) { tracker.apply("execution", update("a", ExecutionState.Running)) }
        tracker.apply("execution", update("a", ExecutionState.Done, duration = 570))
        tracker.apply("execution", update("a", ExecutionState.Failed, ExecutionKind.Tool))
        tracker.apply("execution", update("a", ExecutionState.Running))
        assertEquals(listOf(ExecutionKind.Command to 1), tracker.live?.counts)
        assertEquals(570L, tracker.live?.steps?.single()?.durationMs)
        assertEquals(1, tracker.live?.failures)
        assertNull(tracker.live?.current)
    }

    @Test fun continuationKeepsStepsWhileNewUserAndSessionResetThem() {
        val tracker = ExecutionTracker()
        tracker.apply("execution", update("c", ExecutionState.Done))
        tracker.apply("turn_start")
        tracker.apply("execution", update("r", ExecutionState.Running, ExecutionKind.Read))
        tracker.apply("waiting_user")
        assertEquals(ExecutionPhase.Waiting, tracker.live?.phase)
        assertEquals(2, tracker.live?.count)
        tracker.apply("turn_end", outcome = "cancelled")
        assertEquals(ExecutionPhase.Stopped, tracker.live?.phase)
        assertEquals(ExecutionState.Unconfirmed, tracker.live?.steps?.last()?.state)
        tracker.apply("execution", update("r", ExecutionState.Running, ExecutionKind.Read))
        assertEquals(ExecutionPhase.Stopped, tracker.live?.phase)
        assertEquals(1, tracker.live?.unconfirmed)
        tracker.apply("turn_start")
        assertNull(tracker.live)
        tracker.apply("execution", update("r", ExecutionState.Done, ExecutionKind.Read))
        tracker.apply("user_message")
        assertNull(tracker.live)
        tracker.apply("execution", update("c", ExecutionState.Running))
        tracker.clear()
        assertNull(tracker.live)
    }

    @Test fun historyRetainsTotalsAcrossCondensedDetails() {
        val summary = ExecutionSummary(ExecutionPhase.Done, listOf(
            ExecutionStep("start", ExecutionKind.Edit, ExecutionState.Failed),
            ExecutionStep("stop", ExecutionKind.Command, ExecutionState.Done)),
            mapOf(ExecutionKind.Command to 9, ExecutionKind.Read to 3), 2)
        assertEquals(14, summary.count)
        assertEquals(3, summary.failures)
        assertEquals(10, summary.counts.first().second)
        assertEquals("命令 10 条", ExecutionKind.Command.countText(10))
        assertEquals("读取 3 次", ExecutionKind.Read.countText(3))
        assertEquals("修改 1 次", ExecutionKind.Edit.countText(1))
    }

    @Test fun spansUseRecordedTimesOnly() {
        assertEquals("352 ms", executionDuration(352))
        assertEquals("3.6 秒", executionDuration(3699))
        assertEquals("2 分 3 秒", executionDuration(123000))
    }
}
