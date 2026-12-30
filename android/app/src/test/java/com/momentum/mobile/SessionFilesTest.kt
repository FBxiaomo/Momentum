package com.momentum.mobile

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.LinkInteractionListener
import org.junit.Assert.*
import org.junit.Test

class SessionFilesTest {
    private val ref = SessionFileRef("id", "说明.md", "text/markdown", target = "docs/说明.md#L2")

    @Test fun desktopLinksKeepTheirOriginalTargetAndIgnoreUnknownSchemes() {
        for (path in listOf("docs/说明.md#L2", "README.md", "docs/带 空格.md", "D:/示例/开发%20文档.txt:19",
            "src/app.ts:12:2", "D:\\\\docs\\\\report.pdf", "本地图片.png")) {
            val label = inlineText("[查看]($path)", Color.Blue, Color.Gray, listener = LinkInteractionListener {})
            val link = label.getLinkAnnotations(0, label.length).single().item
            assertTrue(link is LinkAnnotation.Clickable)
            assertEquals(path.replace("\\\\", "\\"), (link as LinkAnnotation.Clickable).tag)
        }
        for (uri in listOf("file:///sdcard/notes.txt", "content://storage/file.txt", "javascript:alert(1)", "//server/page.html")) {
            val label = inlineText("[查看]($uri)", Color.Blue, Color.Gray, listener = LinkInteractionListener {})
            assertTrue(label.getLinkAnnotations(0, label.length).isEmpty())
        }
    }

    @Test fun previewShowsFormatAndReadableSizesWithoutAPath() {
        assertEquals("MD · 45 B", fileSummary("说明.md", 45))
        assertEquals("0 B", fileSummary("README", 0))
        assertTrue(fileSummary("photo.png", 4096).endsWith(" KiB"))
        assertTrue(fileSummary("report.pdf", 15L * 1024 * 1024).endsWith(" MiB"))
    }

    @Test fun filenameNeverSelectsAParentDirectoryOrAnExecutableExtension() {
        assertEquals("说明.md", sessionFileName("..\\elsewhere/说明.md", ref.mime))
        assertEquals("程序.apk.txt", sessionFileName("程序.apk", "text/plain"))
        assertEquals("照片.png", sessionFileName("照片.png", "image/png"))
        assertEquals("记录.txt", sessionFileName("文件夹/记录.txt", "text/plain"))
        assertEquals("会话文件.pdf", sessionFileName("..", "application/pdf"))
        assertTrue(sessionFileName("很长".repeat(100) + ".md", ref.mime).length < 80)
    }

    @Test fun cursorOnlyAcceptsSequentialChunksFromTheSameRevisionAndFile() {
        val cursor = SessionFileCursor(ref)
        cursor.accept(ref.id, ref.name, ref.mime, 10, 0, "v1", 4)
        assertEquals(4, cursor.offset)
        assertFalse(cursor.complete)
        assertEquals("v1", cursor.revision)
        assertThrows(IllegalArgumentException::class.java) { cursor.accept("other", ref.name, ref.mime, 10, 4, "v1", 6) }
        assertThrows(IllegalArgumentException::class.java) { cursor.accept(ref.id, "other.md", ref.mime, 10, 4, "v1", 6) }
        assertThrows(IllegalArgumentException::class.java) { cursor.accept(ref.id, ref.name, "image/png", 10, 4, "v1", 6) }
        assertThrows(IllegalArgumentException::class.java) { cursor.accept(ref.id, ref.name, ref.mime, 10, 6, "v1", 4) }
        assertThrows(IllegalArgumentException::class.java) { cursor.accept(ref.id, ref.name, ref.mime, 10, 4, "v2", 6) }
        assertThrows(IllegalArgumentException::class.java) { cursor.accept(ref.id, ref.name, ref.mime, 12, 4, "v1", 8) }
        assertThrows(IllegalArgumentException::class.java) { cursor.accept(ref.id, ref.name, ref.mime, 10, 4, "v1", 0) }
        assertThrows(IllegalArgumentException::class.java) { cursor.accept(ref.id, ref.name, ref.mime, 10, 4, "v1", 7) }
        cursor.accept(ref.id, ref.name, ref.mime, 10, 4, "v1", 6)
        assertTrue(cursor.complete)
        assertThrows(IllegalArgumentException::class.java) { cursor.accept(ref.id, ref.name, ref.mime, 10, 10, "v1", 0) }
    }

    @Test fun cursorRejectsUnboundedResponsesAndCanFinishAnEmptyFile() {
        val cursor = SessionFileCursor(ref)
        assertThrows(IllegalArgumentException::class.java) {
            cursor.accept(ref.id, ref.name, ref.mime, MAX_ATTACHMENT_FILE_BYTES + 1L, 0, "v1", 1)
        }
        assertThrows(IllegalArgumentException::class.java) {
            cursor.accept(ref.id, ref.name, ref.mime, MAX_ATTACHMENT_FILE_BYTES.toLong(), 0, "v1", 512 * 1024)
        }
        cursor.accept(ref.id, ref.name, ref.mime, 0, 0, "v1", 0)
        assertTrue(cursor.complete)
    }
}
