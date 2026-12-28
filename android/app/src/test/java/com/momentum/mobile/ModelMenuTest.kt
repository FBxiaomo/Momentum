package com.momentum.mobile

import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.assertEquals
import org.junit.Test

class ModelMenuTest {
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
