package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class ConversationBufferTest {
    @Test fun formatsOnlyClosedResponsesAndPreservesCodeAndLiteralText() {
        val rows = replyParts("## 步骤\n- 运行\n\n```kotlin\nval tip = \"**不要替换**\"\n```\n原文")
        assertTrue(rows.first().heading)
        assertEquals("•  运行", rows[1].content)
        assertEquals("kotlin", rows[2].language)
        assertEquals("val tip = \"**不要替换**\"", rows[2].content)
        assertEquals("原文", rows.last().content)
    }
    private val stream = ReplyKey("a","s","chat","run","1")
    @Test fun replyPatchesPreserveHiddenBlockIndexesAndNeverCombineTwoProjects() {
        val cache = ReplyBuffer()
        assertEquals("正文", cache.accept(stream, 2, listOf(null, "正文"), null, true))
        val patch = TextPatch(2, 1, "继续",listOf(null, "第二段"))
        assertNull(cache.accept(stream.copy(project = "b"), 3, null, patch, true))
        assertEquals("正文继续\n第二段",cache.accept(stream, 4, null, patch, true))
        assertNull(cache.accept(stream, 5, null, patch, true))
        assertNull(cache.accept(stream, 6, null, TextPatch(4, 0, null,listOf("错误")),true))
        assertEquals("恢复",cache.accept(stream, 7, listOf("恢复"), null, true))
        assertEquals("结束",cache.accept(stream, 8, listOf("结束"), null, false))
        assertNull(cache.accept(stream, 9, null, TextPatch(8,0,"继续",emptyList()),true))
    }
    @Test fun revisitIsBoundedAndInvalidatedByArchiveActivityOrConnectionChange() {
        val cache = RecentConversations()
        val item = PcItem("a","标题",updatedAt=3)
        val rows = listOf(PcLine(false,"内容"))
        cache.store("project",item,rows)
        assertEquals(rows,cache.read("project",item))
        assertNull(cache.read("elsewhere",item))
        assertNull(cache.read("project",item.copy(running=true)))
        cache.sync("project",listOf(item.copy(updatedAt=4)))
        assertNull(cache.read("project",item))
        cache.store("project",item,rows)
        cache.sync("project", emptyList())
        assertNull(cache.read("project",item))
        cache.store("project",item,listOf(PcLine(true,"图片",listOf(PcAttachment("图片","image")))))
        assertNull(cache.read("project",item))
        cache.store("project", item, listOf(PcLine(false,"文件", files = listOf(
            SessionFileRef("id", "例图.png", "image/png", inline = true, preview = "thumbnail")))))
        assertNull(cache.read("project", item))
        repeat(7) { cache.store("project",item.copy(id=it.toString()),rows) }
        assertNull(cache.read("project", item.copy(id="1")))
        assertNotNull(cache.read("project",item.copy(id="6")))
        cache.clear()
        assertNull(cache.read("project",item.copy(id="6")))
    }
    @Test fun answerRulesDropHiddenChoicesAndValidateCustomAnswers() {
        val radio = TaskQuestion("color","配色",listOf(TaskChoice("blue","蓝"), TaskChoice("pink","粉")))
        val detail = TaskQuestion("more","其他",listOf(TaskChoice("a","A"), TaskChoice("b","B")),
            true,mapOf("color" to "blue"))
        val ask = TaskQuestions("req","sid",false,listOf(radio,detail))
        val answers = mapOf("color" to listOf("blue"), "more" to listOf("a","b"))
        assertEquals(2,ask.answers(answers)?.size)
        assertEquals(listOf("color" to listOf("pink")),ask.answers(answers + ("color" to listOf("pink"))))
        assertNull(ask.answers(mapOf("color" to listOf("blue"))))
        assertNull(ask.answers(mapOf("color" to listOf("blue","pink"))))
        assertNull(ask.answers(mapOf("color" to listOf("other"))))
        assertNotNull(ask.copy(custom=true).answers(mapOf("color" to listOf("other"))))
    }
}
