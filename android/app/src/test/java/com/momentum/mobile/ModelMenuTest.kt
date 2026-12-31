package com.momentum.mobile

import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.*
import org.junit.Test

class ModelMenuTest {
    private val first = PhoneProvider("p1", "桌面", "q", listOf(PhoneModel("q", "甲", listOf("low"))))
    private val second = PhoneProvider("p2", "自选", "q", listOf(PhoneModel("q", "乙", listOf("high"))))
    private val chosen = ChatOptions("q", providerId = "p2")

    @Test fun sameModelIdDoesNotShareLabelLevelsSelectionOrReceipt() {
        val directory = phoneCatalog("p1", listOf(first, second), true, true)
        // 组合名称用于菜单中的当前选项，收起时只给输入框提供模型名称。
        assertEquals("乙", directory.label(chosen))
        assertEquals("自选 · 乙", directory.pairLabel(chosen))
        assertEquals(listOf("high"), directory.model(chosen)?.thinkingLevels)
        assertTrue(directory.isCurrent(chosen, second, second.models.single()))
        assertFalse(directory.isCurrent(chosen, first, first.models.single()))
        assertFalse(acknowledgedModel(chosen, directory, true, "q", "p1"))
        assertFalse(acknowledgedModel(chosen, directory, true, null, null))
        assertFalse(acknowledgedModel(chosen, directory, false, "q", "p2"))
        assertTrue(acknowledgedModel(chosen, directory, true, "q", "p2"))
        assertEquals("p1", directory.providerId)
    }

    @Test fun oldComputerDoesNotOfferExtraProvidersOrSilentlyReassignAnExistingChat() {
        val directory = phoneCatalog("p1", listOf(first, second), false, false)
        assertEquals(listOf(first), directory.providers)
        assertNull(directory.model(chosen))
        assertEquals(chosen, directory.resolveDefaults(chosen))
        assertEquals("p2 · q", directory.pairLabel(chosen))
        assertFalse(acknowledgedModel(chosen, directory, true, null, null))
        assertTrue(acknowledgedModel(chosen.copy(providerId = "p1"), directory, true, null, null))
        assertEquals("p1", directory.resolveDefaults(ChatOptions("默认模型")).providerId)
        assertFalse(directory.autoReview)
    }

    @Test fun skipEmptyEntriesAndDisambiguateIdenticalNames() {
        val firstCopy = first.copy(models = first.models + first.models + PhoneModel("", "", null))
        val other = second.copy(name = first.name)
        val empty = second.copy(id = "p3", models = emptyList())
        val directory = phoneCatalog("p3", listOf(firstCopy, other, empty), true, true)
        assertEquals(listOf("桌面 · p1", "桌面 · p2"), directory.providers.map { it.name })
        assertEquals(1, directory.providers[0].models.size)
        assertNull(directory.provider(null))
        assertTrue(phoneCatalog(null, listOf(empty), true, true).providers.isEmpty())
        assertEquals(Permission.AutoReview, Permission.fromWire("auto-review"))
        assertEquals(Permission.Unknown, Permission.fromWire("new-mode"))
    }

    @Test fun menuMovesFromTriggerAboveBelowAndInNarrowWindows() {
        val size = IntSize(280, 202)
        val window = IntSize(390, 440)
        val high = IntRect(250, 10, 352, 52)
        val low = IntRect(250, 370, 352, 412)
        fun origin(anchor: IntRect) = modelPopoverOrigin(anchor, modelPopoverPosition(anchor, window, size, 12, 8), size)
        assertEquals(0f, origin(high).pivotFractionY, .001f)
        assertEquals(1f, origin(low).pivotFractionY, .001f)
        assertEquals(1f, origin(low).pivotFractionX, .001f)
        assertEquals(0f, modelPopoverOrigin(IntRect(1, 2, 4, 8), IntOffset(12,12), size).pivotFractionX,.001f)
    }

    @Test fun modelSummaryOnlyUsesTheChosenModelAndAvailableEffort() {
        val directory = phoneCatalog("p1", listOf(first, second), true, true)
        assertEquals("乙 · 高", directory.modelSummary(chosen.copy(thinkingLevel = "high")))
        assertEquals("乙", directory.modelSummary(chosen.copy(thinkingLevel = " ")))
        assertEquals("甲", directory.modelSummary(chosen.copy(providerId = "p1")))
        assertEquals("自选 · 乙", directory.pairLabel(chosen))
    }

    @Test fun supportedThinkingShowsOnlyRealDesktopOptionsInOrder() {
        assertEquals(listOf("low", "high"), selectableThinking(listOf("high", "unknown", "off", "low", "minimal")))
        assertEquals(emptyList<String>(), selectableThinking(null))
        assertEquals(emptyList<String>(), selectableThinking(listOf("off")))
    }

    @Test fun thinkingDragUsesTheSameTravelAsItsTicksAndCommitsOnceOnRelease() {
        val levels = selectableThinking(listOf("max", "medium", "low", "high", "xhigh"))
        assertEquals(listOf("low", "medium", "high", "xhigh", "max"), levels)
        for (i in levels.indices) {
            assertEquals(i.toFloat(), effortPosition(30f + i * 60, 300f, 5), .001f)
            assertEquals(i.toFloat(), effortPosition(270f - i * 60, 300f, 5, true), .001f)
        }
        assertEquals(0f, effortPosition(-30f, 300f, 5), .001f)
        assertEquals(4f, effortPosition(400f, 300f, 5), .001f)
        assertEquals(0f, effortPosition(47f, 0f, 1), .001f)
        assertNull(effortCommit(levels, "low", 3.8f, true))
        assertNull(effortCommit(levels, "low", .33f, false))
        assertEquals("max", effortCommit(levels, "low", 3.8f, false))
        assertEquals("high", effortCommit(listOf("low", "high"), "low", .51f, false))
    }

    @Test fun dragToLowDoesNotFlashBackToMaxWhileTheSpringOrDesktopTakesOver() {
        assertEquals(.12f, effortDrawPosition(.12f, null, 4f, 4), .001f)
        assertEquals(.12f, effortDrawPosition(null, .12f, 4f, 4), .001f)
        assertEquals(.05f, effortDrawPosition(null, null, .05f, 4), .001f)
        assertEquals(3.9f, effortDrawPosition(3.9f, .12f, 0f, 4), .001f)
        assertEquals(1f, effortDrawPosition(null, null, 1.09f, 1), .001f)
    }

    @Test fun invalidSessionNamesCannotBeSent() {
        assertFalse(validSessionName("   "))
        assertFalse(validSessionName("a".repeat(201)))
        assertTrue(validSessionName("新会话"))
    }

    @Test fun popupAlignsRightAndPrefersAboveComposer() {
        assertEquals(IntOffset(72, 160), modelPopoverPosition(IntRect(250, 370, 352, 412),
            IntSize(390, 440), IntSize(280, 202), margin = 12, gap = 8))
    }

    @Test fun popupClearsTheFullDraftAndKeepsTheStatusBarVisible() {
        val button = IntRect(154, 610, 256, 658)
        val popup = IntSize(296, 420)
        val screen = IntSize(320, 694)
        for (input in listOf(0, 48, 102)) {
            val pos = modelPopoverPosition(button, screen, popup, 12, 12, input, safeTop = 24)
            assertEquals(button.top - input - 12, pos.y + popup.height)
            assertTrue(pos.y >= 36)
        }
        assertEquals(36, modelPopoverPosition(IntRect(130, 310, 242, 358),
            IntSize(320, 380), IntSize(296, 220), 12, 12, 102, safeTop = 24).y)
    }

    @Test fun popupClampsToNarrowImeWindow() {
        assertEquals(IntOffset(12, 12), modelPopoverPosition(IntRect(180, 180, 240, 220),
            IntSize(260, 250), IntSize(236, 220), margin = 12, gap = 8))
    }
}
