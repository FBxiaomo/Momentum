package com.momentum.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class TaskIslandTest {
    @Test fun approvedFocusUsesOnlyTheSupportedProtocol() {
        assertEquals(TaskSurface.ISLAND, taskSurface(true, 36, true, 3, "test", true))
        assertEquals(TaskSurface.FOCUS, taskSurface(true, 35, false, 2, "test", true))
        assertEquals(TaskSurface.STANDARD, taskSurface(true, 35, false, 1, "test", true))
    }

    @Test fun absentApprovalOrDisabledPromotionFallsBack() {
        assertEquals(TaskSurface.LIVE, taskSurface(true, 36, true, 3, "", true))
        assertEquals(TaskSurface.LIVE, taskSurface(true, 36, true, 3, "test", false))
        assertEquals(TaskSurface.STANDARD, taskSurface(true, 36, false, 0, "", false))
        assertEquals(TaskSurface.STANDARD, taskSurface(true, 35, true, 0, "", false))
    }

    @Test fun finishedTasksNeverRequestPromotion() {
        assertEquals(TaskSurface.STANDARD, taskSurface(false, 36, true, 3, "test", true))
    }
}
