package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class MainTabsTest {
    @Test fun onePageInEitherDirectionCanReachEveryOtherTab() {
        assertEquals(5, tabPageCount)
        assertEquals(listOf(Tab.Profile, Tab.Projects, Tab.Mlin, Tab.Profile, Tab.Projects),
            (0 until tabPageCount).map(::pageTab))
        for (slot in Tab.entries) {
            val canonical = canonicalPage(slot)
            assertEquals(slot, pageTab(canonical))
            assertEquals(slot, pageTab(nearestPage(canonical, slot)))
            assertEquals(Tab.entries.toSet(), (canonical - 1..canonical + 1).map(::pageTab).toSet())
            for (dest in Tab.entries) {
                val physical = nearestPage(canonical, dest)
                assertEquals(dest, pageTab(physical))
                if (slot != dest) assertEquals(1, kotlin.math.abs(physical - canonical))
            }
        }
    }

    @Test fun dockAndHeaderRemainContinuousAcrossTheMidpointAndBothSeams() {
        for (page in 0 until tabPageCount - 1) {
            assertEquals(dockPagePosition(page, .5f), dockPagePosition(page + 1, -.5f), .001f)
            assertEquals(homeTint(page, .5f), homeTint(page + 1, -.5f), .001f)
            assertEquals(pageTab(page).ordinal.toFloat(), dockPagePosition(page, 0f), .001f)
        }
        assertEquals(.5f, dockPagePosition(1, -.25f), .001f)
        assertEquals(.25f, dockPagePosition(1, .25f), .001f)
        assertEquals(.75f, homeTint(1, -.25f), .001f)
        assertEquals(.75f, homeTint(1, .25f), .001f)
        for (alias in listOf(0, tabPageCount - 1)) {
            val canonical = canonicalPage(pageTab(alias))
            assertEquals(dockPagePosition(alias, 0f), dockPagePosition(canonical, 0f), .001f)
            assertEquals(homeTint(alias, 0f), homeTint(canonical, 0f), .001f)
        }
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
