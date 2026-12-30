package com.momentum.mobile

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.CancellationException
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URI

import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Public official metadata only. Neither a paired desktop nor the chosen mirror supplies the expected hash. */
internal object MobileUpdates {
    private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()

    private suspend fun <T> request(url: String, read: (Response) -> T): T = suspendCancellableCoroutine { pending ->
        val call = client.newCall(Request.Builder().url(url)
            .header("User-Agent", "Momentum-Android-Updater")
            .header("Accept", when {
                url.startsWith(UpdatePolicy.api + "/") -> "application/vnd.github+json"
                url == UpdatePolicy.officialIndex -> "application/json"
                else -> "application/octet-stream"
            })
            .build())
        pending.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { if (pending.isActive) pending.resumeWithException(e) }
            override fun onResponse(call: Call, response: Response) {
                try {
                    val result = response.use(read)
                    if (pending.isActive) pending.resume(result)
                } catch (e: Exception) { if (pending.isActive) pending.resumeWithException(e) }
            }
        })
    }
    private suspend fun metadata(url: String): String = request(url) { r ->
        if (!r.isSuccessful) throw IOException(if (r.code == 403 || r.code == 429) "官方服务暂时限流，请稍后再试。" else "无法读取官方版本信息（HTTP ${r.code}）。")
        val src = r.body?.source() ?: throw IOException("版本信息为空。")
        if (src.request(8L * 1024 * 1024 + 1)) throw IOException("版本信息过大，请打开官方发布页。")
        src.readUtf8()
    }
    private fun readRelease(r: JSONObject): List<UpdatePolicy.Asset> {
        if (r.optBoolean("draft", true) || r.optString("published_at").isBlank()) return emptyList()
        val items = r.optJSONArray("assets") ?: return emptyList()
        return (0 until items.length()).mapNotNull { i ->
            val a = items.optJSONObject(i) ?: return@mapNotNull null
            if (a.optString("state") != "uploaded") return@mapNotNull null
            UpdatePolicy.asset(r.optString("tag_name"), r.optBoolean("prerelease"), r.optBoolean("draft"),
                a.optString("name"), a.optString("browser_download_url"), a.optLong("size"), a.optString("digest"))
                ?.copy(changes = UpdatePolicy.mobileNotes(r.optString("body")), published = r.optString("published_at").take(10))
        }
    }
    data class Search(val asset: UpdatePolicy.Asset?, val fromIndex: Boolean)
    suspend fun find(includeRc: Boolean): Search = withContext(Dispatchers.IO) {
        fun parse(entries: JSONArray): UpdatePolicy.Asset? {
            val assets = (0 until entries.length()).flatMap { i ->
                entries.optJSONObject(i)?.let(::readRelease).orEmpty()
            }
            return UpdatePolicy.latest(assets, includeRc)
        }
        try {
            // 按包含 APK 的发布记录挑版本，不能拿桌面版的 latest 当安卓更新。
            for (page in 1..4) {
                val entries = JSONArray(metadata(UpdatePolicy.api + "/releases?per_page=20&page=$page"))
                val next = parse(entries)
                if (next != null || entries.length() < 20) return@withContext Search(next, false)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: IOException) {
            // GitHub 接口不可用或限流时，读取本仓库发布流程生成的官网索引。
        } catch (_: org.json.JSONException) {
            // 代理有时返回 HTML 页面，不能把它当成「暂无更新」。
        }
        Search(parse(JSONArray(metadata(UpdatePolicy.officialIndex))), true)
    }
    suspend fun fetch(asset: UpdatePolicy.Asset, mirror: Boolean, file: File, progress: (Float) -> Unit) {
        var next = (if (mirror) "https://gh-proxy.com/" else "") + asset.url
        repeat(6) {
            val url = next
            if (!UpdatePolicy.allowedDownload(url, mirror)) throw IOException("下载被转往未受支持的地址。请改用官方来源。")
            val redirect: String? = request(url) { response ->
                if (response.code in listOf(301, 302, 303, 307, 308)) {
                    val to = response.header("Location") ?: throw IOException("下载重定向缺少地址。")
                    return@request URI(url).resolve(to).toString()
                }
                if (response.code != 200) throw IOException("下载失败（HTTP ${response.code}）。")
                val body = response.body ?: throw IOException("下载内容为空。")
                if (body.contentLength() >= 0 && body.contentLength() != asset.size) throw IOException("文件大小与官方记录不符。")
                body.byteStream().use { input -> file.outputStream().buffered().use { output ->
                    UpdatePolicy.copyVerified(input, output, asset, progress)
                } }
                null
            }
            if (redirect == null) return
            next = redirect
        }
        throw IOException("重定向过多。请改用官方来源。")
    }


    @Suppress("DEPRECATION")
    fun checkPackage(context: Context, file: File, asset: UpdatePolicy.Asset) {
        if (context.packageName != "com.momentum.mobile") throw IOException("调试版无法核对正式版签名，请使用官方发布页。")
        val pm = context.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        val current = pm.getPackageInfo(context.packageName, flags)
        val incoming = pm.getPackageArchiveInfo(file.absolutePath, flags) ?: throw IOException("文件不是可识别的 Android 安装包。")
        checkUpgrade(current, incoming, asset)
    }

    @Suppress("DEPRECATION")
    internal fun checkUpgrade(current: android.content.pm.PackageInfo, incoming: android.content.pm.PackageInfo, asset: UpdatePolicy.Asset) {
        if (current.packageName != "com.momentum.mobile" || incoming.packageName != current.packageName ||
            incoming.versionName != asset.tag.removePrefix("v"))
            throw IOException("安装包名称或版本与官方记录不符。")
        fun signatures(p: android.content.pm.PackageInfo) = (if (Build.VERSION.SDK_INT >= 28)
            p.signingInfo?.apkContentsSigners else p.signatures)?.map { it.toCharsString() }?.toSet().orEmpty()
        val history = if (Build.VERSION.SDK_INT >= 28) incoming.signingInfo?.signingCertificateHistory
            ?.map { it.toCharsString() }.orEmpty() else emptyList()
        if (!UpdatePolicy.acceptsSigner(signatures(current), signatures(incoming), history))
            throw IOException("安装包签名与当前应用不同，已丢弃下载。")
        val upgraded = if (Build.VERSION.SDK_INT >= 28) incoming.longVersionCode > current.longVersionCode
            else incoming.versionCode > current.versionCode
        if (!upgraded) throw IOException("安装包版本不高于本机，不能用于升级。")
    }
}
