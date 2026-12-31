package com.momentum.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneAssistantTest {
    @Test fun onlyExplicitPairingConsentSurvivesWithoutExpiry() {
        assertNull(mlinExpiryMillis("pairing", 0L))
        assertEquals(0L, mlinExpiryMillis(null, 0L))
        assertEquals(0L, mlinExpiryMillis("unknown", 30_000L))
        assertEquals(0L, mlinExpiryMillis(null, -1L))
        assertEquals(42_000L, mlinExpiryMillis(null, 42_000L))
        assertEquals(900_000L, mlinExpiryMillis(null, Long.MAX_VALUE))
    }
}
