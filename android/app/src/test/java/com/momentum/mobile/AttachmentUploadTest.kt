package com.momentum.mobile

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class AttachmentUploadTest {
    private fun item(size: Int, ch: String = "A") = DraftAttachment(
        "item", "demo.txt", AttachmentKind.Doc, "text/plain", size, ch.repeat((size + 2) / 3 * 4)
    )

    @Test fun smallMessagesStayDirectAndOversizeLegacyIsReportedBeforeWriting() {
        assertFalse(requiresChunkUpload(listOf(item(754)), true))
        assertFalse(requiresChunkUpload(listOf(item(754)), false))
        val full = item(MAX_ATTACHMENT_TOTAL_BYTES)
        assertTrue(requiresChunkUpload(listOf(full), true))
        val old = assertThrows(LinkError::class.java) { requiresChunkUpload(listOf(full), false) }
        assertEquals("UNSUPPORTED_UPLOAD", old.code)
        assertThrows(LinkError::class.java) { requiresChunkUpload(listOf(full, item(1)), true) }
        assertThrows(LinkError::class.java) { requiresChunkUpload(listOf(item(2).copy(data = "")), true) }
        assertThrows(LinkError::class.java) { requiresChunkUpload(List(11) { item(1) }, true) }
        assertTrue(requiresChunkUpload(listOf(item(5 * 1024 * 1024, "/")), true))
    }

    @Test fun theFullBudgetUsesFortySmallAcknowledgedFrames() {
        val doc = item(MAX_ATTACHMENT_TOTAL_BYTES)
        val progress = mutableListOf<Int>()
        var frames = 0
        runBlocking {
            transferAttachmentParts(listOf(doc), { progress.add(it) }) { part ->
                assertEquals(0, part.file)
                assertEquals(frames * UPLOAD_PART_BYTES, part.offset)
                assertEquals(512 * 1024, part.base64(doc).length)
                frames++
                assertEquals(frames == 40, part.complete)
                UploadReceipt(part.file, part.end, part.complete)
            }
        }
        assertEquals(40, frames)
        assertEquals(0, progress.first())
        assertEquals(100, progress.last())
        assertTrue(progress.zipWithNext().all { it.first <= it.second })
    }

    @Test fun eachNewFileRestartsItsOwnOffsetsAndPreservesFinalBase64Padding() {
        val items = listOf(item(UPLOAD_PART_BYTES + 1).let {
            it.copy(data = it.data.dropLast(4) + "QQ==")
        }, item(2).copy(data = "QkI="))
        val transfer = mutableListOf<UploadSlice>()
        val restored = mutableListOf("", "")
        runBlocking {
            transferAttachmentParts(items, {}) { part ->
                transfer.add(part)
                restored[part.file] += part.base64(items[part.file])
                UploadReceipt(part.file, part.end, part.complete)
            }
        }
        assertEquals(listOf(0, 0, 1), transfer.map { it.file })
        assertEquals(listOf(0, UPLOAD_PART_BYTES, 0), transfer.map { it.offset })
        assertEquals(listOf(false, false, true), transfer.map { it.complete })
        assertEquals(items.map { it.data }, restored)
    }

    @Test fun invalidReceiptsAbortImmediatelyWithoutRetryOrUploadingTheNextItem() {
        for (bad in listOf(UploadReceipt(1, 3, false), UploadReceipt(0, 4, false), UploadReceipt(0, 3, true))) {
            var sent = 0
            assertThrows(LinkError::class.java) {
                runBlocking {
                    transferAttachmentParts(listOf(item(3), item(3)), {}) { sent++; bad }
                }
            }
            assertEquals(1, sent)
        }
    }
}
