package com.momentum.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class WorkspaceStateTest {
    @Test fun optionsStayWithTheirConversationAcrossSends() {
        val state = WorkspaceState()
        val selected = ChatOptions("GPT-5", Permission.ReadOnly)
        state.edit("Momentum", "draft")
        state.configure("Momentum", selected)
        assertEquals("draft", state.draft("Momentum"))
        state.send("Momentum")
        assertEquals(selected, state.options("Momentum"))
        assertEquals(ChatOptions(), state.options("Mlin"))
    }

    @Test fun draftsAreIndependentAndOnlySentOnce() {
        val state = WorkspaceState()
        state.edit("Mlin", "保留的草稿")
        state.addTask("Momentum", "第一项")
        state.addTask("Momentum", "第二项")
        assertEquals(emptyList<String>(), state.messages("Momentum"))
        state.send("Momentum")
        state.send("Momentum")
        assertEquals(listOf("第一项\n第二项"), state.messages("Momentum"))
        assertEquals("", state.draft("Momentum"))
        assertEquals("保留的草稿", state.draft("Mlin"))
        assertEquals(emptyList<String>(), state.messages("Mlin"))
    }

    @Test fun whitespaceDoesNotStartATurn() {
        val state = WorkspaceState()
        state.edit("Motide", "  \n ")
        state.send("Motide")
        assertEquals(emptyList<String>(), state.messages("Motide"))
    }
}
