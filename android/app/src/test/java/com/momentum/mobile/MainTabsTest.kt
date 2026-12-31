package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class MainTabsTest {
    @Test fun tabsFollowTheDockAndStopAtBothBoundaries() {
        assertEquals(3, tabPageCount)
        assertEquals(listOf(Tab.Projects, Tab.Mlin, Tab.Profile), (0 until tabPageCount).map(::pageTab))
        assertEquals(Tab.Projects, pageTab(-1))
        assertEquals(Tab.Profile, pageTab(tabPageCount))
        for (tab in Tab.entries) {
            assertEquals(tab, pageTab(tab.ordinal))
            assertEquals(tab.ordinal.toFloat(), dockPagePosition(tab.ordinal, 0f), .001f)
        }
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
