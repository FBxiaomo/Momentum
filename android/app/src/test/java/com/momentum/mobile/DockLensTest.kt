package com.momentum.mobile

import androidx.compose.runtime.MonotonicFrameClock
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class DockLensTest {
    @Test fun frameHistorySelectsTheLensBeforeTheFirstDragWithoutDelayingTouch() {
        fun measured(vararg millis: Long) = DockFrameHistory().apply { millis.forEach { record(it * 1_000_000L) } }.ready
        assertTrue(measured(16, 16, 17, 17, 16, 16))
        assertTrue(measured(16, 16, 49, 16, 17, 17))
        assertFalse(measured(16, 16, 17))
        assertFalse(measured(35, 35, 16, 16, 17, 17))
        assertFalse(measured(16, 16, 17, 121, 17, 16))
        assertFalse(measured(33, 33, 33, 33, 33, 33))
        assertFalse(measured(0, 16, 16, 16, 16, 16))
        assertTrue(measured(110, 112, 100, 16, 17, 16, 17, 16, 17))
        assertFalse(measured(16, 16, 16, 16, 16, 16, 120, 110))
        assertTrue(measured(16, 16, 16, 16, 16, 16, 0, -1))
    }

    @Test fun keepNativeLensThroughOneLateFrameAndBackOffUnderSustainedPressure() {
        val test = DockFrameBudget()
        assertFalse(test.exceeded(50_000_000))
        assertFalse(test.exceeded(16_000_000))
        assertFalse(test.exceeded(36_000_000))
        assertFalse(test.exceeded(44_000_000))
        assertTrue(test.exceeded(46_000_000))
        assertTrue(DockFrameBudget().exceeded(160_000_000))
    }

    @Test fun drawerKeepsShortMovesAndRespectsIntentionalFlicks() {
        assertFalse(drawerDestination(false,.10f,.3f))
        assertTrue(drawerDestination(false,.42f,.1f))
        assertTrue(drawerDestination(false,.14f,1.5f))
        assertTrue(drawerDestination(true,.88f,-.2f))
        assertFalse(drawerDestination(true,.89f,-1.6f))
    }
    private val clock = object : MonotonicFrameClock {
        private var now = 0L
        override suspend fun <R> withFrameNanos(onFrame: (Long) -> R): R {
            now += 16_666_667L
            check(now < 5_000_000_000L)
            return onFrame(now)
        }
    }

    @Test fun shortDragReleasedBeforeRecompositionAlwaysSettles() = runBlocking(clock) {
        for (open in listOf(false, true)) {
            val drawer = DrawerMotion(open)
            val before = drawer.revision
            drawer.begin(open)
            drawer.dragBy(if (open) -.12f else .12f)
            assertEquals(open, drawer.release(open, 0f))
            assertNotEquals(before, drawer.revision)
            assertEquals(if (open) .88f else .12f, drawer.progress(), .001f)
            drawer.settle(open, canOpen = true)
            assertEquals(if (open) 1f else 0f, drawer.progress(), .001f)
        }
    }

    @Test fun retouchStartsAtTheCurrentOffsetAndBackOverridesTheOldGesture() = runBlocking(clock) {
        val drawer = DrawerMotion(false)
        drawer.begin(false)
        drawer.dragBy(.52f)
        assertTrue(drawer.release(false, 1.8f))
        drawer.begin(true)
        assertEquals(.52f, drawer.progress(), .001f)
        drawer.dragBy(.22f)
        drawer.settle(open = true, canOpen = false)
        assertEquals(.74f, drawer.progress(), .001f)
        drawer.settle(open = false, canOpen = true)
        assertFalse(drawer.release(false, 5f))
        assertEquals(0f, drawer.progress(), .001f)
    }

    @Test fun cancelledPullAndReversalReturnToTheHomePage() = runBlocking(clock) {
        val drawer = DrawerMotion(false)
        drawer.begin(false)
        drawer.dragBy(.85f)
        drawer.cancel()
        assertFalse(drawer.release(false, 8f))
        drawer.settle(open = false, canOpen = true)
        assertEquals(0f, drawer.progress(), .001f)
        drawer.begin(false)
        drawer.dragBy(.45f)
        drawer.dragBy(-.48f)
        assertFalse(drawer.release(false, 3f))
        drawer.settle(open = false, canOpen = true)
        assertEquals(0f, drawer.progress(), .001f)
        drawer.begin(false)
        drawer.dragBy(.025f)
        assertFalse(drawer.release(false, 8f))
        drawer.settle(open = false, canOpen = true)
        drawer.begin(false)
        drawer.dragBy(.45f)
        assertTrue(drawer.release(false, .2f))
        drawer.settle(open = true, canOpen = false)
        assertEquals(1f, drawer.progress(), .001f)
    }

    @Test fun labelsHandOverContinuouslyWithoutClippingAtTheLensEdge() {
        assertEquals(1f, dockMagnification(1, 1f), .001f)
        assertEquals(0f, dockMagnification(1, 0f), .001f)
        assertEquals(dockMagnification(0, .5f), dockMagnification(1, .5f), .001f)
        assertTrue(dockMagnification(1, .5f) > 0f)
        for (index in 0..2) {
            val scale = (0..100).map { dockMagnification(index, index + it / 100f) }
            assertTrue(scale.all { it in 0f..1f })
            assertTrue(scale.zipWithNext().all { (a,b) -> a >= b && a - b < .02f })
        }
    }

    @Test fun lensTracksTheTouchAndClampsBothEdges() {
        assertEquals(0f,dockPosition(60f,320f,10f),.001f)
        assertEquals(1f,dockPosition(160f,320f,10f),.001f)
        assertEquals(1.25f,dockPosition(185f,320f,10f),.001f)
        assertEquals(2f,dockPosition(340f,320f,10f),.001f)
        assertEquals(0f,dockPosition(-8f,320f,10f),.001f)
        assertTrue(dockPosition(4f,0f,10f).isFinite())
    }
    @Test fun glassDeformationDependsOnVelocityInsteadOfTouchSamplingRate() {
        val normal = dockStretch(.08f, 16)
        assertEquals(.5f, normal, .001f)
        assertEquals(normal, dockStretch(.04f, 8), .001f)
        assertEquals(-normal, dockStretch(-.16f, 32), .001f)
        assertEquals(1f, dockStretch(1.3f, 7), .001f)
        assertEquals(0f, dockStretch(.4f, 0), .001f)
    }

    @Test fun velocityOnlyTipsNearbyDestinations() {
        assertEquals(0,dockDestination(.34f,0f))
        assertEquals(1,dockDestination(.34f,4f))
        assertEquals(2,dockDestination(1.63f,0f))
        assertEquals(1,dockDestination(1.63f,-3f))
        assertEquals(1,dockDestination(1f,300f))
        assertEquals(0,dockDestination(0f,-400f))
    }
}
