package com.momentum.mobile

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.LinkInteractionListener
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import org.junit.Assert.*
import org.junit.Test

class ReplyInlineTest {
    private fun render(raw: String, references: Map<String, String> = emptyMap()) =
        inlineText(raw, Color.Blue, Color.Gray, references, LinkInteractionListener { })

    @Test fun nestedCodeAndBoldDoNotLeaveDelimiterTextInLinksOrLists() {
        val result = render("**选择 `apps/server`，阅读 [手册](https://example.org/guide_(v2)?p=1 \"使用说明\")**。")
        assertEquals("选择 apps/server，阅读 手册。", result.text)
        assertEquals("https://example.org/guide_(v2)?p=1",
            (result.getLinkAnnotations(0, result.length).single().item as LinkAnnotation.Url).url)
        assertTrue(result.spanStyles.any { it.item.fontWeight == FontWeight.SemiBold })
        assertTrue(result.spanStyles.any { it.item.fontFamily == FontFamily.Monospace })
        val rows = replyParts("1. **第一行**\n- `git status`\n> 引用")
        assertTrue(rows.take(2).all { it.indent > 0 })
        assertTrue(rows.last().quote)
    }

    @Test fun keepCodeEscapesAndIncompleteLinksLiteral() {
        val url = "[示例](https://example.org)"
        assertEquals(url, render("`$url`").text)
        assertTrue(render("`$url`").getLinkAnnotations(0, url.length).isEmpty())
        assertEquals("\\$url".drop(1), render("\\$url").text)
        assertEquals("还没写完 [示例](https://exam", render("还没写完 [示例](https://exam").text)
        val code = replyParts("```md\n$url\n```").single()
        assertEquals("md", code.language)
        assertEquals(url, code.content)
    }

    @Test fun referencesAndDestinationsHaveExplicitActions() {
        val refs = mutableMapOf<String, String>()
        val blocks = replyParts("[手册][ref]\n\n[REF]: <https://example.org/start> \"说明\"", refs)
        val result = render(blocks.single().content, refs)
        assertEquals("手册", result.text)
        assertEquals(1, result.getLinkAnnotations(0, result.length).size)
        val local = render("[`文件`](D:/本地/有 空格/README.md:25)")
        assertEquals("文件", local.text)
        assertEquals("D:/本地/有 空格/README.md:25",
            (local.getLinkAnnotations(0, local.length).single().item as LinkAnnotation.Clickable).tag)
        val escaped = render("[[说明]](https://example.org/a\\(b\\)) 和 <https://example.org/help>")
        assertEquals("[说明] 和 https://example.org/help", escaped.text)
        assertEquals(2, escaped.getLinkAnnotations(0, escaped.length).size)
    }

    @Test fun plainLinksRetainChinesePunctuationAndDoNotLeakFromCode() {
        val raw = "请看 https://example.org/guide_(v2)?q=1，另见（http://example.org）。`https://example.org/code`"
        val result = render(raw)
        val expected = listOf("https://example.org/guide_(v2)?q=1", "http://example.org")
        assertEquals(expected, result.getLinkAnnotations(0, result.length).map { (it.item as LinkAnnotation.Url).url })
        val sent = sentText(raw, Color.Blue, LinkInteractionListener {})
        assertEquals(raw, sent.text)
        assertEquals(expected, sent.getLinkAnnotations(0, sent.length).map { (it.item as LinkAnnotation.Url).url })
        assertEquals(0, render("abchttps://x.test").getLinkAnnotations(0, 8).size)
    }

    @Test fun unknownSchemesCannotInvokeIntentsOrAutoLoadContent() {
        for (url in listOf("intent://app", "javascript:alert(1)", "data:text/html,a", "file:///sdcard/file",
                "https://", "https://u:p@example.com", "http://a b.net", "//example.org")) {
            val result = render("[名称]($url)")
            assertEquals("名称", result.text)
            assertTrue(result.getLinkAnnotations(0, result.length).isEmpty())
        }
    }

    @Test(timeout = 2000) fun malformedDelimitersDoNotTruncateTheRemainingAnswer() {
        val input = "[".repeat(80_000) + "最后的内容"
        assertEquals(input, render(input).text)
    }
}
