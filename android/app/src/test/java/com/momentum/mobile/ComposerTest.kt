package com.momentum.mobile

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import org.junit.Assert.*
import org.junit.Test

class ComposerTest {
    @Test fun singleLinePreviewDoesNotRewriteDraftSelectionOrComposition() {
        val draft = "  标题\n正文\n第三段  "
        val editing = TextFieldValue(draft, TextRange(4, 2), TextRange(5, 7))
        assertEquals("标题 正文 第三段", composerPreview(draft))
        repeat(3) {
            assertSame(editing, composerFieldValue(editing, draft, TextRange.Zero))
        }
        assertEquals(TextRange(4, 2), editing.selection)
        assertEquals(TextRange(5, 7), editing.composition)
        assertEquals(draft, editing.text)
    }

    @Test fun acknowledgementShiftsSelectionAndPendingImeCompositionWithUnsentSuffix() {
        val editing = TextFieldValue("firstnext", TextRange(8, 6), TextRange(6, 9))
        val remaining = composerFieldValue(editing, remainingDraft("first", editing.text), TextRange.Zero)
        assertEquals("next", remaining.text)
        assertEquals(TextRange(3, 1), remaining.selection)
        assertEquals(TextRange(1, 4), remaining.composition)
        val cleared = composerFieldValue(remaining, "", remaining.selection)
        assertEquals(TextRange.Zero, cleared.selection)
        assertNull(cleared.composition)
    }

    @Test fun editingTheOriginalTextBeforeReceiptKeepsTheWholeChangedDraft() {
        val editing = TextFieldValue("new first", TextRange(4))
        assertSame(editing, composerFieldValue(editing, remainingDraft("first", editing.text), TextRange.Zero))
    }

    @Test fun compactModelAndEditorKeepSeparateTouchTargetsOnNarrowDisplays() {
        for (screen in listOf(240, 260, 280, 320, 360, 412, 760)) {
            val inner = (screen - 24 - 8).dp
            val menu = compactModelWidth(inner)
            val editor = inner - 96.dp - menu
            assertTrue(menu in 48.dp..126.dp)
            assertTrue(editor >= if (screen >= 280) 88.dp else 48.dp)
        }
    }

    @Test fun keyboardDismissCollapsesOnceAndHardwareFocusCanRemainWithoutIme() {
        var dismissals = 0
        val editor = ComposerFocus { dismissals++ }
        editor.focusChanged(true)
        editor.imeChanged(visible = false, hold = false)
        assertEquals(0, dismissals)
        editor.imeChanged(visible = true, hold = false)
        editor.imeChanged(visible = false, hold = false)
        editor.imeChanged(visible = false, hold = false)
        assertEquals(1, dismissals)
        editor.focusChanged(false)
        assertFalse(editor.focused)
    }

    @Test fun temporaryImeHideForPickerDoesNotCauseSpuriousDismissal() {
        var dismissals = 0
        val editor = ComposerFocus { dismissals++ }
        editor.focusChanged(true)
        editor.imeChanged(visible = true, hold = false)
        editor.imeChanged(visible = false, hold = true)
        editor.imeChanged(visible = false, hold = false)
        assertEquals(0, dismissals)
        editor.imeChanged(visible = true, hold = false)
        editor.focusChanged(false)
        editor.focusChanged(true)
        editor.imeChanged(visible = false, hold = false)
        assertEquals(0, dismissals)
        editor.clear()
        assertEquals(1, dismissals)
    }
}
