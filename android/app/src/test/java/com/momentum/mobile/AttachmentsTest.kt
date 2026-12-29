package com.momentum.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AttachmentsTest {
    private fun attachment(id: String, size: Int, kind: AttachmentKind = AttachmentKind.Image) =
        DraftAttachment(id, "$id.png", kind, "image/png", size, "iVBORw0KGgo=")

    @Test fun mergeStopsAtTenItemsAndReportsDroppedOnes() {
        val current = (1..9).map { attachment("old$it", 10) }
        val merged = mergeAttachments(current, listOf(attachment("a", 10), attachment("b", 10)))
        assertEquals(10, merged.next.size)
        assertEquals("a", merged.next.last().id)
        assertTrue(merged.notice!!.contains("已忽略 1 个"))
    }

    @Test fun mergeRejectsASendOverTheSharedLimit() {
        val current = listOf(attachment("old", 10 * 1024 * 1024))
        val merged = mergeAttachments(current, listOf(attachment("big", 6 * 1024 * 1024)))
        assertEquals(current, merged.next)
        assertEquals("单次发送的附件总量不能超过 15 MB", merged.notice)
    }

    @Test fun mergeReportsAFullComposer() {
        val current = (1..10).map { attachment("old$it", 10) }
        val merged = mergeAttachments(current, listOf(attachment("new", 10)))
        assertEquals(current, merged.next)
        assertEquals("单次最多发送 10 个附件", merged.notice)
    }

    @Test fun sniffUsesBase64ContentNotFileExtension() {
        assertEquals("image/jpeg", sniffImageMime("/9j/4AAQ"))
        assertEquals("image/png", sniffImageMime("iVBORw0KGgo="))
        assertEquals("image/gif", sniffImageMime("R0lGODlh"))
        assertEquals("image/webp", sniffImageMime("UklGRhIAAABXRUJQ"))
        assertNull(sniffImageMime("AAAA"))
    }

    @Test fun imageOnlyMessageKeepsPixelsAndOriginalNameWithoutDesktopPath() {
        val line = userLine("[Image #1: /fixture-root/uploads/1730-abc-qa-image.png]",
            listOf("image/png" to "iVBORw0KGgo="), listOf(DeclaredAttachment("qa-image.png", "image")))
        assertEquals("", line!!.text)
        assertEquals(1, line.attachments.size)
        assertEquals("qa-image.png", line.attachments[0].name)
        assertEquals("image", line.attachments[0].kind)
        assertEquals("iVBORw0KGgo=", line.attachments[0].data)
    }

    @Test fun markerPathIsRemovedAndDeclaredDocumentNameIsUsed() {
        val line = userLine("[File #1: /fixture-root/uploads/1730-x-notes.txt]\n看看这个", emptyList(),
            listOf(DeclaredAttachment("notes.txt", "doc")))
        assertEquals("看看这个", line!!.text)
        assertEquals(listOf("notes.txt"), line.attachments.map { it.name })
        assertEquals(listOf("doc"), line.attachments.map { it.kind })
    }

    @Test fun olderSnapshotsWithoutDetailsFallBackToMarkerBasename() {
        val line = userLine("[Image #1: /a/b/photo.png]", emptyList(), emptyList())
        assertEquals("", line!!.text)
        assertEquals("photo.png", line.attachments.single().name)
        assertEquals("image", line.attachments.single().kind)
    }

    @Test fun emptyMessageIsDropped() {
        assertNull(userLine("   ", emptyList(), emptyList()))
    }

    @Test fun attachmentSummaryDistinguishesImagesAndDocuments() {
        assertEquals("[图片] qa-image.png", attachmentLabel(attachment("qa-image", 3)))
        assertEquals("[文件] notes.txt",
            attachmentLabel(DraftAttachment("id", "notes.txt", AttachmentKind.Doc, "text/plain", 4, "eA==")))
    }
}
