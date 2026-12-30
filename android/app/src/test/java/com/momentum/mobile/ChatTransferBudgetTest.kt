package com.momentum.mobile

import kotlinx.coroutines.CancellationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatTransferBudgetTest {
    private fun item(name: String, bytes: Int) = DraftAttachment(
        name, name, AttachmentKind.Doc, "text/plain", bytes, "")

    @Test fun tooManyUrisAreNotOpenedOrEncoded() {
        val open = mutableListOf<Int>()
        val result = readPickedAttachments((1..8).map { item("old$it", 1) }, (1..1000).toList()) { uri, _ ->
            open += uri
            item("new$uri", 1)
        }
        assertEquals(listOf(1, 2), open)
        assertEquals(2, result.items.size)
        assertTrue(result.notice.orEmpty().contains("998"))
    }

    @Test fun eachProviderReceivesOnlyRemainingBytes() {
        val budgets = mutableListOf<Int>()
        val result = readPickedAttachments(listOf(item("existing", MAX_ATTACHMENT_TOTAL_BYTES - 100)),
            listOf(90, 10)) { bytes, left ->
            budgets += left
            item("file$bytes", bytes)
        }
        assertEquals(listOf(100, 10), budgets)
        assertEquals(2, result.items.size)
    }

    @Test fun invalidBatchDoesNotReplaceExistingDraftOrReadRemainingUris() {
        var opens = 0
        val draft = listOf(item("draft", MAX_ATTACHMENT_TOTAL_BYTES - 4))
        val result = readPickedAttachments(draft, listOf(2, 4, 1)) { bytes, _ ->
            opens++
            item("extra$bytes", bytes)
        }
        assertEquals(2, opens)
        assertEquals(emptyList<DraftAttachment>(), result.items)
        assertEquals(draft, mergeAttachments(draft, result.items).next)
    }

    @Test(expected = CancellationException::class)
    fun cancelledReaderDoesNotContinueAddingFiles() {
        readPickedAttachments(emptyList(), listOf("document")) { _, _ -> throw CancellationException() }
    }

    @Test fun previewBoundsBothWideAndTallPhotos() {
        for ((width, height) in listOf(60000 to 80, 80 to 60000, 1280 to 720, 4000 to 3000)) {
            val sample = thumbnailSampleSize(width, height)
            assertTrue(maxOf(width, height) / sample <= 512)
            assertEquals(0, sample and (sample - 1))
        }
        assertEquals(1, thumbnailSampleSize(512, 256))
    }
}
