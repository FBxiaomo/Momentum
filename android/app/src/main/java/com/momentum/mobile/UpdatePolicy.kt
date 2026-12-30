package com.momentum.mobile

import java.net.URI
import java.util.Locale
import java.io.InputStream
import java.io.OutputStream
import java.io.IOException
import java.security.MessageDigest

/** Pure release selection: desktop-only tags are not Android updates. */
internal object UpdatePolicy {
    const val repo = "https://github.com/FBxiaomo/Momentum"
    const val api = "https://api.github.com/repos/FBxiaomo/Momentum"
    const val officialIndex = "https://fbxiaomo.github.io/Momentum/releases.json"
    const val maxBytes = 96L * 1024 * 1024
    private val syntax = Regex("""^v?(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(?:-rc\.(0|[1-9]\d{0,5}))?$""")
    data class Version(val major: Int, val minor: Int, val patch: Int, val rc: Int?) : Comparable<Version> {
        override fun compareTo(other: Version): Int = compareValuesBy(this, other,
            { it.major }, { it.minor }, { it.patch }, { it.rc ?: Int.MAX_VALUE })
    }
    fun parse(name: String): Version? = syntax.matchEntire(name)?.groupValues?.let {
        Version(it[1].toInt(), it[2].toInt(), it[3].toInt(), it[4].toIntOrNull())
    }
    data class Asset(val tag: String, val name: String, val url: String, val size: Long, val sha: String,
        val changes: List<String> = emptyList(), val published: String = "")

    // 发布说明同时包含各端下载表。手机只展示相关的纯文本，不执行远端 Markdown。
    fun mobileNotes(body: String): List<String> {
        val mobile = Regex("Android|安卓|移动端|手机|配对|实时回复|重连|会话切换|远程连接", RegexOption.IGNORE_CASE)
        return body.take(64_000).lineSequence().map { it.trim() }
            .filter { it.startsWith("- ") && !it.contains("://") && mobile.containsMatchIn(it) }
            .map { it.removePrefix("- ").replace("**", "").replace("`", "").trim().take(150) }
            .filter { it.isNotBlank() }.distinct().take(5).toList()
    }

    fun isUpgrade(installed: String, next: Asset, includeRc: Boolean): Boolean {
        val here = parse(installed) ?: return false
        val there = parse(next.tag) ?: return false
        return there > here && (includeRc || there.rc == null)
    }
    fun asset(tag: String, prerelease: Boolean, draft: Boolean, name: String, url: String, size: Long, digest: String): Asset? {
        val v = parse(tag) ?: return null
        if (draft || !tag.startsWith("v") || (v.rc != null) != prerelease ||
            name != "Momentum-${tag.drop(1)}.apk" || size !in 1..maxBytes ||
            url != "$repo/releases/download/$tag/$name" ||
            !digest.matches(Regex("sha256:[0-9a-fA-F]{64}"))) return null
        return Asset(tag, name, url, size, digest.substringAfter(':').lowercase(Locale.ROOT))
    }
    fun latest(assets: List<Asset>, includeRc: Boolean): Asset? = assets
        .filter { includeRc || parse(it.tag)?.rc == null }.maxByOrNull { parse(it.tag)!! }

    /** History comes exclusively from Android PackageManager's verified proof of rotation. */
    fun acceptsSigner(installed: Set<String>, incoming: Set<String>, incomingHistory: List<String>): Boolean {
        if (installed.isEmpty() || incoming.isEmpty()) return false
        if (installed == incoming) return true
        return installed.size == 1 && incoming.size == 1 && incomingHistory.lastOrNull() == incoming.single() &&
            installed.single() in incomingHistory.dropLast(1)
    }
    fun allowedDownload(url: String, mirror: Boolean): Boolean = runCatching {
        val u = URI(url)
        val h = u.host?.lowercase(Locale.ROOT) ?: return false
        u.scheme == "https" && (u.port == -1 || u.port == 443) && u.userInfo == null &&
            (h == "github.com" || h == "release-assets.githubusercontent.com" ||
                h == "objects.githubusercontent.com" || (mirror && (h == "gh-proxy.com" || h.endsWith(".gh-proxy.com"))))
    }.getOrDefault(false)

    fun copyVerified(input: InputStream, output: OutputStream?, asset: Asset, progress: (Float) -> Unit) {
        val hash = MessageDigest.getInstance("SHA-256")
        var total = 0L; var last = -1
        val buffer = ByteArray(32768)
        while (true) {
            val n = input.read(buffer)
            if (n == -1) break
            total += n
            if (total > asset.size) throw IOException("文件超过官方公布的大小。")
            hash.update(buffer, 0, n); output?.write(buffer, 0, n)
            val percent = (total * 100 / asset.size).toInt()
            if (percent != last) { last = percent; progress(percent / 100f) }
        }
        val actual = hash.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
        if (total != asset.size || actual != asset.sha) throw IOException("SHA-256 校验失败，已丢弃下载。")
    }
}
