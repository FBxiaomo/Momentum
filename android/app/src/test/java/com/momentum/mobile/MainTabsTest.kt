package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class MainTabsTest {
    @Test fun tabsFollowTheDockAndStopAtBothBoundaries() {
        assertEquals(3, tabPageCount)
        assertEquals(listOf("会话", "Mlin", "更多"), Tab.entries.map { it.title })
        assertEquals(listOf(Tab.Projects, Tab.Mlin, Tab.Profile), (0 until tabPageCount).map(::pageTab))
        assertEquals(Tab.Projects, pageTab(-1))
        assertEquals(Tab.Profile, pageTab(tabPageCount))
        for (tab in Tab.entries) {
            assertEquals(tab, pageTab(tab.ordinal))
            assertEquals(tab.ordinal.toFloat(), dockPagePosition(tab.ordinal, 0f), .001f)
        }
    }

    @Test fun selectionReturnsToRestAndReversesBetweenSlots() {
        for (i in 0..2) assertEquals(0f, dockStretch(i.toFloat()), .001f)
        assertEquals(1f, dockStretch(.5f), .001f)
        assertEquals(dockStretch(.25f), dockStretch(1.75f), .001f)
    }

    @Test fun dockAndHeaderTrackContinuousTravelWithoutWrapping() {
        for (page in 0 until tabPageCount - 1) {
            assertEquals(dockPagePosition(page, .5f), dockPagePosition(page + 1, -.5f), .001f)
            assertEquals(homeTint(page, .5f), homeTint(page + 1, -.5f), .001f)
        }
        assertEquals(0f, dockPagePosition(0, -.5f), .001f)
        assertEquals(1f, homeTint(0, -.5f), .001f)
        assertEquals(.75f, dockPagePosition(1, -.25f), .001f)
        assertEquals(.25f, dockPagePosition(0, .25f), .001f)
        assertEquals(.25f, homeTint(1, -.25f), .001f)
        assertEquals(0f, homeTint(1, .25f), .001f)
        assertEquals(2f, dockPagePosition(2, .5f), .001f)
        assertEquals(0f, homeTint(2, .5f), .001f)
    }

    @Test fun homeOnlyClaimsRightwardHorizontalPullsAfterSlop() {
        assertEquals(HomePull.Pending, homePullDirection(10f, -8f, 10f))
        assertEquals(HomePull.Drawer, homePullDirection(30f, 4f, 10f))
        assertEquals(HomePull.Content, homePullDirection(-35f, 3f, 10f))
        assertEquals(HomePull.Content, homePullDirection(12f, -18f, 10f))
        assertEquals(HomePull.Content, homePullDirection(16f, 16f, 10f))
        assertEquals(HomePull.Content, homePullDirection(0f, 23f, 10f))
    }

    @Test fun terminalEventCanCompleteAnOtherwiseShortDragOnEitherPage() {
        // API 36 实测：最后一个 MOVE 只有屏宽 27%，UP 已达 55.5%。
        assertEquals(1, tabReleaseTarget(0, 270f, 555f, 0f, 1000, 20f))
        assertEquals(2, tabReleaseTarget(1, 220f, 550f, 32f, 1000, 20f))
        assertEquals(0, tabReleaseTarget(1, -240f, -490f, 0f, 1000, 20f))
        assertEquals(1, tabReleaseTarget(2, -270f, -555f, 0f, 1000, 20f))
        assertEquals(1, tabReleaseTarget(1, 480f, -5f, 0f, 1000, 20f))
    }

    @Test fun settleByFingerTravelEvenWhenLayoutLagsJustBelowHalfAPage() {
        // MOVE 50.4%、UP 55.5%，布局只前进 48.4%，不应因为不足半屏而退回起点。
        assertEquals(1, tabReleaseTarget(0, 504f, 555f, 0f, 1000, 20f))
        assertEquals(0, tabReleaseTarget(1, -504f, -555f, 0f, 1000, 20f))
        assertEquals(2, tabReleaseTarget(1, 540f, 555f, 0f, 1000, 20f))
        for (moved in 24..550 step 5) {
            assertEquals(1, tabReleaseTarget(0, moved.toFloat(), 555f, 0f, 1000, 20f))
        }
    }

    @Test fun ordinaryDragsTapsVerticalMotionAndBothOuterEdgesRemainNative() {
        assertNull(tabReleaseTarget(0, -270f, -555f, 0f, 1000, 20f))
        assertNull(tabReleaseTarget(2, 270f, 555f, 0f, 1000, 20f))
        assertNull(tabReleaseTarget(1, 440f, 455f, 0f, 1000, 20f))
        assertNull(tabReleaseTarget(1, 815f, 525f, 0f, 1000, 20f))
        assertNull(tabReleaseTarget(1, 210f, 275f, 0f, 1000, 20f))
        assertNull(tabReleaseTarget(1, 210f, 575f, 800f, 1000, 20f))
        assertNull(tabReleaseTarget(1, 0f, 0f, 0f, 1000, 20f))
        assertNull(tabReleaseTarget(1, -200f, 550f, 0f, 1000, 20f))
        assertNull(tabReleaseTarget(1, 12f, 550f, 0f, 1000, 20f))
        assertNull(tabReleaseTarget(1, 120f, 550f, 0f, 0, 20f))
    }

    @Test fun leavingTheHomePageKeepsItsScrollAnchorAndFinishesAPartialExpansion() {
        val deck = DeckMotion().apply { travel = 250f; maxScroll = 400f }
        deck.moveTo(88f)
        deck.leavePage()
        assertEquals(0f, deck.position, .001f)
        deck.targetOpen = true
        deck.moveTo(198f)
        deck.leavePage()
        assertEquals(1f, deck.fraction, .001f)
        deck.moveTo(302f)
        deck.leavePage()
        assertEquals(52f, deck.scroll, .001f)
        deck.moveTo(680f, elastic = true)
        deck.leavePage()
        assertEquals(400f, deck.scroll, .001f)
        assertEquals(0f, deck.pull, .001f)
    }
}
