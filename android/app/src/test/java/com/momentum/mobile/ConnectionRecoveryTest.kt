package com.momentum.mobile

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test
import java.net.SocketException

class ConnectionRecoveryTest {
    @Test fun resumeDoesNotQueueAnOverrideForAnotherAttempt() = runBlocking {
        withTimeout(2_000) {
            val gate = ReconnectGate()
            // 连接已经建立或握手中。任何多余的唤醒都不能跳过之后的重试间隔。
            assertFalse(gate.resumeNow())
            val retry = async(start = CoroutineStart.UNDISPATCHED) { gate.await(30_000) { true } }
            yield()
            assertFalse(retry.isCompleted)
            assertTrue(gate.resumeNow())
            retry.await()
            assertFalse(gate.resumeNow())
        }
    }

    @Test fun backgroundWithoutActiveServiceCannotDialEvenAfterAQueuedWake() = runBlocking {
        withTimeout(2_000) {
            val gate = ReconnectGate()
            var visible = true
            val attempt = async(start = CoroutineStart.UNDISPATCHED) { gate.await(30_000) { visible } }
            visible = false
            assertTrue(gate.resumeNow())
            yield()
            assertFalse(attempt.isCompleted)
            visible = true
            assertTrue(gate.resumeNow())
            attempt.await()
            val paused = async(start = CoroutineStart.UNDISPATCHED) { gate.await(0) { false } }
            paused.cancelAndJoin()
            assertFalse(gate.resumeNow())
        }
    }

    @Test fun silenceNeedsTwoProbesAndTrafficRestartsTheClock() {
        val clock = DesktopHeartbeat(0)
        assertNull(clock.checkIdle(14_999, true) { error("early") })
        assertEquals("probe", clock.checkIdle(15_000, true) { "probe" })
        assertEquals("probe", clock.checkIdle(30_000, true) { error("replaced an outstanding probe") })
        clock.received(44_999)
        assertNull(clock.nonce)
        assertEquals(14_999L, clock.remaining(45_000))
        assertNull(clock.checkIdle(45_000, true) { error("unexpected ping") })
        assertEquals("next", clock.checkIdle(60_000, true) { "next" })
        assertEquals("next", clock.checkIdle(75_000, true) { error("new nonce") })
        assertThrows(DesktopUnresponsive::class.java) { clock.checkIdle(90_000, true) { "late" } }
    }

    @Test fun backgroundAndSuspendedTimersDoNotCountAsMissedDesktopReplies() {
        val clock = DesktopHeartbeat(1000)
        clock.checkIdle(16_000, true) { "first" }
        clock.checkIdle(31_000, true) { "first" }
        assertNull(clock.checkIdle(46_000, false) { error("idle in background") })
        assertNull(clock.nonce)
        assertEquals("after", clock.checkIdle(70_000, true) { "after" })
        assertEquals("after", clock.checkIdle(85_000, true) { "after" })
        assertEquals("resumed", clock.checkIdle(150_000, true) { "resumed" })
        assertEquals(15_000L, clock.remaining(150_000))
    }

    @Test fun interruptionCanOnlyKeepAnAlreadyRunningTaskService() {
        val notice = TaskNotice(WorkRef("p","s"), WorkPhase.Running, 1, 0)
        assertEquals(WorkPhase.Reconnecting, notice.interrupted(true, true).phase)
        assertTrue(notice.interrupted(true, true).ongoing)
        assertFalse(notice.interrupted(false, true).ongoing)
        assertFalse(notice.interrupted(true, false).ongoing)
        val waiting = notice.copy(phase = WorkPhase.Waiting)
        assertSame(waiting, waiting.interrupted(true, true))
        assertEquals("socket-reset", linkFailureKind(SocketException("Connection reset by peer: private.example")))
        assertEquals("other", linkFailureKind(Exception("private.example")))
    }
}
