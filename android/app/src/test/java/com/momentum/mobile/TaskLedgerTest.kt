package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class TaskLedgerTest {
    private val running = PcItem("a", "保密工作标题", running = true)
    private val waiting = running.copy(awaitingInput = true)
    private val idle = running.copy(running = false)

    @Test fun idleHistoryNeverProducesACompletionOrAPercentage() {
        val ledger = TaskLedger()
        ledger.refresh("one", listOf(idle))
        assertNull(ledger.current())
        ledger.update("one", running)
        val current = ledger.current()!!
        assertTrue(current.ongoing)
        assertFalse((current.headline + current.description).contains(running.name))
        assertFalse(current.headline.contains("%"))
        ledger.update("one", idle)
        assertEquals(WorkPhase.Ended, ledger.current()?.phase)
        assertFalse(ledger.current()!!.ongoing)
        assertTrue(ledger.projectIds.isEmpty())
        ledger.dismiss()
        ledger.update("one", idle)
        assertNull(ledger.current())
    }

    @Test fun pendingAndCurrentUseProjectAndSessionTogether() {
        val ledger = TaskLedger()
        ledger.update("one", running, select = true)
        ledger.update("two", waiting)
        assertEquals(WorkRef("two","a"), ledger.current()?.route)
        assertEquals(2, ledger.current()?.active)
        assertEquals(1, ledger.current()?.waiting)
        assertFalse(ledger.current()!!.ongoing)
        ledger.refresh("two", listOf(running))
        assertEquals(WorkRef("one","a"), ledger.current()?.route)
        ledger.refresh("two", emptyList())
        assertEquals(1, ledger.current()?.active)
        ledger.refresh("one", emptyList())
        assertNull(ledger.current())
    }

    @Test fun dismissedWorkStaysQuietThroughRefreshButNewWorkAndErrorsCanNotify() {
        val ledger = TaskLedger()
        ledger.update("one", running)
        ledger.dismiss()
        ledger.refresh("one", listOf(waiting))
        assertNull(ledger.current())
        ledger.refresh("one", listOf(idle))
        assertNull(ledger.current())
        ledger.update("one", running)
        ledger.reportError(WorkRef("one","a"))
        ledger.update("one", idle)
        assertEquals(WorkPhase.Failed, ledger.current()?.phase)
        ledger.clear()
        assertNull(ledger.current())
        assertTrue(ledger.projectIds.isEmpty())
    }
}
