package com.momentum.mobile

import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.assertEquals
import org.junit.Test

class ModelMenuTest {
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

    @Test fun supportedThinkingShowsOnlyRealDesktopOptionsInOrder() {
        assertEquals(listOf("low", "high"), selectableThinking(listOf("high", "unknown", "off", "low", "minimal")))
        assertEquals(emptyList<String>(), selectableThinking(null))
        assertEquals(emptyList<String>(), selectableThinking(listOf("off")))
    }

    @Test fun popupAlignsRightAndPrefersAboveComposer() {
        assertEquals(IntOffset(72, 160), modelPopoverPosition(IntRect(250, 370, 352, 412),
            IntSize(390, 440), IntSize(280, 202), margin = 12, gap = 8))
    }

    @Test fun popupClampsToNarrowImeWindow() {
        assertEquals(IntOffset(12, 12), modelPopoverPosition(IntRect(180, 180, 240, 220),
            IntSize(260, 250), IntSize(236, 220), margin = 12, gap = 8))
    }
}
