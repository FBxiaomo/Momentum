package com.momentum.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class PermissionTest {
    @Test fun pickerOffersOnlyThreeDesktopModesInOrder() {
        assertEquals(listOf("标准", "自动", "完全"), Permission.choices.map { it.label })
        assertEquals(listOf("standard", "auto-review", "full"), Permission.choices.map { it.wire })
        Permission.choices.forEach { assertEquals(it, Permission.fromWire(it.wire)) }
        assertEquals(Permission.Standard, Permission.fromWire(null))
        assertEquals(Permission.AutoReview, Permission.fromWire("auto_review"))
        assertEquals(Permission.Full, Permission.fromWire("bypassPermissions"))
    }

    @Test fun legacyModesSurviveModelAndThinkingChangesAndPartialSnapshots() {
        for (mode in listOf("readonly", "restricted", "sandbox")) {
            val initial = ChatOptions(permission = Permission.fromWire(mode))
            assertEquals(Permission.ReadOnly, initial.permission)
            val changed = initial.copy(model = "new-model", thinkingLevel = "low")
            assertEquals("readonly", changed.permission.wire)
            assertEquals(Permission.ReadOnly, Permission.fromWire(null, changed.permission))
            assertEquals(Permission.ReadOnly, Permission.fromWire("unknown", changed.permission))
            assertEquals(Permission.AutoReview, Permission.fromWire("auto-review", changed.permission))
        }
    }
}
