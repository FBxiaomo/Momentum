package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class SentAttachmentBindingTest {
    private fun file(id: String, name: String, mime: String, preview: String? = null) =
        SessionFileRef(id, name, mime, attachment = name, preview = preview)

    @Test fun sameNamedImagesKeepBothPreviewsEvenWhenDeclarationsWereDeduplicated() {
        val a = file("a", "照片.png", "image/png", "preview-a")
        val b = file("b", "照片.png", "image/png", "preview-b")
        val refs = listOf(a, b)
        val line = userLine("[Image #1: 照片.png]\n[Image #2: 照片.png]\n看看它们", emptyList(),
            listOf(DeclaredAttachment(a.name, "image")), refs)!!
        assertEquals("看看它们", line.text)
        assertEquals(listOf("a", "b"), line.attachments.map { it.fileId })
        assertEquals(listOf("preview-a", "preview-b"),
            line.attachments.map { it.resolveFile(refs.reversed())?.preview })
        assertTrue(line.attachments.all { it.data == null && it.kind == "image" })
    }

    @Test fun repeatedDocumentNameNeverOpensTheFirstMatchingNameByAccident() {
        val a = file("first", "report.pdf", "application/pdf")
        val b = file("second", "report.pdf", "application/pdf")
        val line = userLine("[File #1: report.pdf]\n[File #2: report.pdf]", emptyList(),
            listOf(DeclaredAttachment("report.pdf", "doc")), listOf(a, b))!!
        assertEquals(2, line.attachments.size)
        assertEquals(listOf(a, b), line.attachments.map { it.resolveFile(line.files.reversed()) })
        assertNull(line.attachments.last().resolveFile(listOf(a)))
        assertNull(PcAttachment("report.pdf", "doc").resolveFile(line.files))
    }

    @Test fun mixedReferencesDoNotHideAnOldUnsupportedAttachmentOrExposeAnInlineLink() {
        val a = file("first", "同名.pdf", "application/pdf")
        val photo = file("photo", "p.jpg", "image/jpeg")
        val b = a.copy(id = "second")
        val link = a.copy(id = "not-an-attachment", attachment = null, target = "d/同名.pdf")
        val line = userLine("", emptyList(),
            listOf(DeclaredAttachment("同名.pdf", "doc"), DeclaredAttachment("旧文件.bin", "doc")),
            listOf(a, photo, b, link))!!
        assertEquals(listOf("first", "photo", "second", null), line.attachments.map { it.fileId })
        assertEquals("旧文件.bin", line.attachments.last().name)
        assertNull(line.attachments.last().resolveFile(line.files))
        assertNull(PcAttachment("同名.pdf", "doc").resolveFile(listOf(link)))
    }

    @Test fun oldSnapshotsKeepDuplicateOrdinalsWithoutInventingDownloadHandles() {
        val line = userLine("[File #1: /a/list.txt]\n[File #2: /b/list.txt]", emptyList(),
            listOf(DeclaredAttachment("同名.png", "image"), DeclaredAttachment("同名.png", "image")))!!
        assertEquals(listOf("同名.png", "同名.png", "list.txt", "list.txt"), line.attachments.map { it.name })
        assertTrue(line.attachments.all { it.fileId == null && it.resolveFile(emptyList()) == null })
    }

    @Test fun oldImagesRemainLocalAndLegacyMatchingRequiresASingleFileOfItsKind() {
        val image = userLine("", listOf("image/png" to "bytes"),
            listOf(DeclaredAttachment("a.png", "image")))!!.attachments.single()
        assertEquals("bytes", image.data)
        assertNull(image.fileId)
        val ref = file("1", "a.png", "image/png")
        assertEquals(ref, image.resolveFile(listOf(ref)))
        assertNull(PcAttachment("a.png", "doc").resolveFile(listOf(ref)))
        val oldRef = ref.copy(attachment = "old-storage.png")
        assertEquals(oldRef, PcAttachment("old-storage.png", "image").resolveFile(listOf(oldRef)))
    }
}
