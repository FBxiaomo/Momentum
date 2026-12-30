package com.momentum.mobile

import androidx.compose.animation.core.exponentialDecay
import androidx.compose.runtime.MonotonicFrameClock
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class HomeDeckTest {
    @Test fun dragUsesOneContinuousCoordinateAndCanReverseMidGesture() {
        val m = DeckMotion().apply { travel = 300f; maxScroll = 500f }
        m.dragBy(120f)
        assertEquals(.4f, m.fraction, .001f)
        m.dragBy(200f)
        assertEquals(1f, m.fraction, .001f)
        assertEquals(20f, m.scroll, .001f)
        m.dragBy(-50f)
        assertEquals(0f, m.scroll, .001f)
        assertEquals(.9f, m.fraction, .001f)
        m.dragBy(-320f)
        assertTrue(m.pull < 0 && m.pull > -50f)
        m.dragBy(-500f)
        assertEquals(-39f, m.pull, .001f)
    }
    @Test fun reversePullFollowsTheFingerAtBothEndsWithoutSticking() {
        val deck = DeckMotion().apply { travel = 300f; maxScroll = 500f }
        deck.dragBy(-100f)
        assertEquals(-18f, deck.pull, .001f)
        deck.dragBy(13f)
        assertEquals(-5f, deck.pull, .001f)
        deck.dragBy(10f)
        assertEquals(5f, deck.position, .001f)
        deck.moveTo(800f)
        deck.dragBy(100f)
        assertEquals(18f, deck.pull, .001f)
        deck.dragBy(-13f)
        assertEquals(5f, deck.pull, .001f)
        deck.dragBy(-10f)
        assertEquals(495f, deck.scroll, .001f)
        assertEquals(0f, deck.pull, .001f)
    }

    @Test fun bottomEdgeSpringsBackWithoutScrollingAwayFromTheLastCard() {
        val deck = DeckMotion().apply { travel = 300f; maxScroll = 500f; moveTo(830f, elastic = true) }
        val samples = mutableListOf<Float>()
        val clock = object : MonotonicFrameClock {
            override suspend fun <R> withFrameNanos(onFrame: (Long) -> R): R {
                check(samples.size < 120)
                samples.add(deck.pull)
                return onFrame(samples.size * 16_666_667L)
            }
        }
        runBlocking(clock) {
            deck.beginDrag(this)
            deck.endDrag(this, 0f, exponentialDecay())
        }
        assertTrue(samples.any { it > 0f && it < 30f })
        assertTrue(samples.zipWithNext().all { (before, after) -> before >= after })
        assertEquals(0f, deck.pull, .001f)
        assertEquals(500f, deck.scroll, .001f)
        assertTrue(deck.targetOpen)
    }

    @Test fun regrabbingOrLeavingCancelsThePreviousMotionBeforeMovingAgain() = runBlocking {
        val deck = DeckMotion().apply { travel = 300f; maxScroll = 500f }
        deck.animate(this) { moveTo(125f); awaitCancellation() }
        val previous = checkNotNull(deck.animation)
        deck.stopMotion()
        assertTrue(previous.isCancelled)
        deck.dragBy(15f)
        assertEquals(140f, deck.position, .001f)
        deck.animate(this) { targetOpen = true; awaitCancellation() }
        val second = checkNotNull(deck.animation)
        deck.leavePage()
        assertTrue(second.isCancelled)
        assertEquals(1f, deck.fraction, .001f)
        assertNull(deck.animation)
    }

    @Test fun latePointerReleaseCannotStartAnotherFlingAfterLeavingHome() = runBlocking {
        val deck = DeckMotion().apply { travel = 300f; maxScroll = 500f }
        deck.beginDrag(this)
        deck.dragBy(180f)
        deck.leavePage()
        deck.endDrag(this, 500f, exponentialDecay())
        assertNull(deck.animation)
        assertFalse(deck.dragging(this))
        assertEquals(0f, deck.position, .001f)
        deck.animate(this) { awaitCancellation() }
        val newJob = deck.animation
        deck.endDrag(this, -500f, exponentialDecay())
        assertSame(newJob, deck.animation)
        deck.stopMotion()
    }

    @Test fun hiddenGradientClipNeverCutsAnExposedEdgeOrBody() {
        val strides = intArrayOf(192, 253, 211, 204)
        assertEquals(0f, coveredTop(0, 0f, 74, 42f), .001f)
        assertEquals(32f, coveredTop(1, 0f, 74, 42f), .001f)
        for (i in 1..3) for (step in 0..100) {
            val p = step / 100f
            val hidden = coveredTop(i, p, 74, 42f)
            if (hidden <= 0f) continue
            val previousHeight = 74f + (strides[i-1] - 12f - 74f) * p
            val distance = deckOffset(i, p, 8, strides) - deckOffset(i-1, p, 8, strides)
            assertTrue(hidden + 24 <= previousHeight - distance)
            assertEquals(0f, deckBodyReveal(i, p), .001f)
        }
    }

    @Test fun cardsMoveContinuouslyFromStackToTheFullMeasuredHeight() {
        val strides = intArrayOf(190, 249, 200, 170)
        assertEquals(16f, deckOffset(3, 0f, 8, strides), .001f)
        assertEquals(639f, deckOffset(3, 1f, 8, strides), .001f)
        for (index in 0..3) {
            var last = -1f
            for (step in 0..100) {
                val next = deckOffset(index, step / 100f, 8, strides)
                assertTrue(next >= last)
                last = next
            }
        }
    }

    @Test fun stackedCardTextWaitsForSpaceBeforeAppearing() {
        assertTrue(deckBodyReveal(0, .56f) > .75f)
        for (index in 1..3) {
            assertEquals(0f, deckBodyReveal(index, .58f), .001f)
            assertEquals(1f, deckBodyReveal(index, 1f), .001f)
        }
        assertTrue(deckBodyReveal(2, .74f) < deckBodyReveal(1, .74f))
    }

    @Test fun shortFlickDistanceAndPriorStateChooseDestination() {
        assertFalse(deckTarget(.14f, .2f, false))
        assertTrue(deckTarget(.12f, 3f, false))
        assertFalse(deckTarget(.93f, -2f, true))
        assertTrue(deckTarget(.5f, 0f, false))
        assertFalse(deckTarget(.5f, 0f, true))
        assertEquals(0f, deckReveal(0f, .1f, .6f), .001f)
        assertEquals(1f, deckReveal(1f, .1f, .6f), .001f)
    }
    @Test fun coldStartWaitsForACompleteOrderAndPreservesTheRecentSlotWhenEmpty() {
        val first = homeCards(null, true, true, true, "")
        assertTrue(first.single().loading)
        assertFalse(first.any { it.kind == WorkKind.Create })
        val list = homeCards(homeOverview(emptyList()), true, true, true, "")
        assertEquals(listOf(WorkKind.Recent, WorkKind.Create), list.map { it.kind })
        val received = homeOverview(listOf(HomeSession(PcItem("project", "工作"), PcItem("s", "会话", updatedAt = 1234))))
        assertEquals(list.map { it.kind }, homeCards(received, true, true, true, "").map { it.kind })
        assertEquals("重新同步", homeCards(null, true, true, true, "", partial = true).single().action)
        assertEquals("刷新项目", homeCards(homeOverview(emptyList()), true, true, false, "").single().action)
    }

    @Test fun urgentCardsUseTheExactProjectAndSessionAndDisappearOffline() {
        val p = PcItem("a","工作")
        val waiting = HomeSession(p, PcItem("1","确认选项",true,60,true))
        val running = HomeSession(p, PcItem("2","执行任务",true,90))
        val recent = HomeSession(p, PcItem("3","上个会话",false,40))
        val overview = homeOverview(listOf(recent,running,waiting))
        val cards = homeCards(overview,true,true,true,"")
        assertEquals(listOf(waiting,running,recent,null), cards.map { it.target })
        val disconnected = homeCards(overview,true,false,true,"暂时离线").single()
        assertEquals(WorkKind.Computer,disconnected.kind)
        assertNull(disconnected.target)
        assertEquals("暂时离线",disconnected.detail)
    }
}
