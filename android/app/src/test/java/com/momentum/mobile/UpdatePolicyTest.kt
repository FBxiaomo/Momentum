package com.momentum.mobile

import org.junit.Assert.*
import org.junit.Test

class UpdatePolicyTest {
    private val sha = "sha256:" + "af".repeat(32)
    private fun candidate(tag: String, draft: Boolean = false, pre: Boolean = "-rc." in tag,
                          n: String = "Momentum-${tag.removePrefix("v")}.apk",
                          url: String = "${UpdatePolicy.repo}/releases/download/$tag/$n",
                          size: Long = 7473355L, digest: String = sha) =
        UpdatePolicy.asset(tag, pre, draft, n, url, size, digest)

    @Test fun rcAndStableAreNotComparedAsStrings() {
        val versions = listOf("v1.7.0","v1.7.0-rc.10","v1.7.0-rc.2","v1.10.0-rc.1").map { candidate(it)!! }
        assertEquals("v1.7.0", UpdatePolicy.latest(versions, false)?.tag)
        assertEquals("v1.10.0-rc.1", UpdatePolicy.latest(versions, true)?.tag)
        assertTrue(UpdatePolicy.parse("1.7.0-rc.10")!! > UpdatePolicy.parse("1.7.0-rc.2")!!)
        assertTrue(UpdatePolicy.parse("1.7.0")!! > UpdatePolicy.parse("1.7.0-rc.10")!!)
    }
    @Test fun onlyOfficialMatchingMobileAssetMayBeOffered() {
        val tag = "v1.7.0"
        assertNotNull(candidate(tag)); assertNull(candidate(tag, draft = true))
        assertNull(candidate(tag, pre = true)); assertNull(candidate("v1.08.0"))
        assertNull(candidate(tag, n = "Momentum-1.7.0.exe")); assertNull(candidate(tag, n = "../attack.apk"))
        assertNull(candidate(tag, url = "https://evil.invalid/apk")); assertNull(candidate(tag, digest = ""))
        assertNull(candidate(tag, digest = "sha256:abcd")); assertNull(candidate(tag, size = UpdatePolicy.maxBytes + 1))
    }
    @Test fun mobileUpdatesSkipDesktopOnlyReleasesAndNeverDowngrade() {
        val stable = candidate("v1.7.0")!!
        val rc = candidate("v1.8.0-rc.1")!!
        assertTrue(UpdatePolicy.isUpgrade("1.7.0", rc, true))
        assertFalse(UpdatePolicy.isUpgrade("1.7.0", rc, false))
        assertFalse(UpdatePolicy.isUpgrade("1.8.0-rc.4", stable, false))
        assertFalse(UpdatePolicy.isUpgrade("1.8.0-rc.1", rc, true))
        assertTrue(UpdatePolicy.isUpgrade("1.7.0-rc.9", stable, false))
        assertFalse(UpdatePolicy.isUpgrade("1.8.0", rc, true))
        assertFalse(UpdatePolicy.isUpgrade("dev", rc, true))
        assertEquals(listOf("安卓端显示附件", "会话切换更快"), UpdatePolicy.mobileNotes(
            "- **安卓端**显示附件\n- [Android](https://invalid.example)\n- Git 设置\n- 会话切换更快\n- 会话切换更快"))
    }
    @Test fun forwardSignatureRotationOnly() {
        fun ok(a: String, b: String, h: List<String>) = UpdatePolicy.acceptsSigner(setOf(a), setOf(b), h)
        assertTrue(ok("a", "a", emptyList()))
        assertTrue(ok("a", "c", listOf("a","b","c")))
        assertFalse(ok("c", "a", listOf("a")))
        assertFalse(ok("a", "c", listOf("a","b")))
        assertFalse(UpdatePolicy.acceptsSigner(setOf("a","b"), setOf("b","c"), listOf("a","b","c")))
        assertTrue(UpdatePolicy.acceptsSigner(setOf("a","b"), setOf("b","a"), emptyList()))
        assertFalse(UpdatePolicy.acceptsSigner(emptySet(), emptySet(), emptyList()))
    }
    @Test fun officialDigestSizeAndTruncationAreCheckedOnRealByteStream() {
        val bytes = "abc".toByteArray()
        val a = candidate("v1.7.0", size = 3, digest = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")!!
        val out = java.io.ByteArrayOutputStream()
        var progress = 0f
        UpdatePolicy.copyVerified(bytes.inputStream(), out, a) { progress = it }
        assertArrayEquals(bytes, out.toByteArray()); assertEquals(1f, progress, 0f)
        for (bad in listOf("ab","abcd","abd")) assertThrows(java.io.IOException::class.java) {
            UpdatePolicy.copyVerified(bad.byteInputStream(), java.io.ByteArrayOutputStream(), a) {}
        }
    }
    @Test fun mirrorCannotControlDigestOrRedirectToInsecureOrArbitraryHost() {
        val name = "Momentum-1.7.0.apk"; val url = "${UpdatePolicy.repo}/releases/download/v1.7.0/$name"
        assertNull(candidate("v1.7.0", url = "https://gh-proxy.com/$url"))
        assertTrue(UpdatePolicy.allowedDownload(url, false))
        assertTrue(UpdatePolicy.allowedDownload("https://release-assets.githubusercontent.com/id?token=a", false))
        assertTrue(UpdatePolicy.allowedDownload("https://gh-proxy.com/$url", true))
        assertFalse(UpdatePolicy.allowedDownload("https://gh-proxy.com/$url", false))
        listOf("http://github.com/a", "https://github.com.evil.test/a", "https://github.com@127.0.0.1/a",
            "file:///download.apk", "https://github.com:8001/a").forEach { assertFalse(UpdatePolicy.allowedDownload(it, true)) }
    }
}
