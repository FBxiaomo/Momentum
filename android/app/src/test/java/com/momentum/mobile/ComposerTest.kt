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

    @Test fun clearAndRetypeBeforeReceiptNeverStripsTheNewPrefix() {
        val receipt = DraftReceipt("project" to "chat", "查")
        receipt.edited("", null)
        receipt.edited("查", null)
        assertEquals("查", receipt.remaining("查"))
        receipt.edited("查天气", null)
        assertEquals("查天气", receipt.remaining("查天气"))
    }

    @Test fun replacingOriginalSelectionIsDifferentFromEditingOnlyTheUnsentSuffix() {
        val replaced = DraftReceipt("project" to "", "abc")
        replaced.edited("abc next", 0)
        assertEquals("abc next", replaced.remaining("abc next"))
        val append = DraftReceipt("project" to "", "abc")
        append.edited("abc tmp", null)
        append.edited("abc next", 3)
        assertEquals(" next", append.remaining("abc next"))
        assertEquals("续写", DraftReceipt("project" to null, "").remaining("续写"))
    }

    @Test fun modelAndPermissionControlsOnlyAppearWhileEditing() {
        for (height in listOf(96, 120, 320, 640)) {
            assertFalse(composerShowsTools(false, false, height.dp))
            assertTrue(composerShowsTools(true, false, height.dp))
            assertTrue(composerShowsTools(false, true, height.dp))
        }
        assertFalse(composerShowsTools(true, false, 90.dp))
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
