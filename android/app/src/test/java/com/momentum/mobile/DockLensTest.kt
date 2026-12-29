package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class DockLensTest {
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
    @Test fun lensTracksTheTouchAndClampsBothEdges() {
        assertEquals(0f,dockPosition(60f,320f,10f),.001f)
        assertEquals(1f,dockPosition(160f,320f,10f),.001f)
        assertEquals(1.25f,dockPosition(185f,320f,10f),.001f)
        assertEquals(2f,dockPosition(340f,320f,10f),.001f)
        assertEquals(0f,dockPosition(-8f,320f,10f),.001f)
        assertTrue(dockPosition(4f,0f,10f).isFinite())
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
