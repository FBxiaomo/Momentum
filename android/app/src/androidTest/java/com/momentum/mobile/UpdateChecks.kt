package com.momentum.mobile

import android.app.Activity
import android.app.Instrumentation
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.runBlocking

/**
 * 仅在一次性 Android 测试镜像中执行。调用生产检查与下载器，读取实际的公开安装包。
 * 测试 APK 与正式程序分开，不调用系统安装器，不使用签名私钥，也不接触真实配对信息。
 */
class UpdateChecks : Instrumentation() {
    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        start()
    }
    @Suppress("DEPRECATION")
    override fun onStart() {
        val checks = mutableListOf<String>()
        val report = Bundle()
        try {
            val app = targetContext
            val pm = app.packageManager
            val cache = File(app.cacheDir, "verified-updates").apply { mkdirs() }
            val first = File(cache, "mobile-stable-probe.apk")
            val second = File(cache, "mobile-preview-probe.apk")
            fun archive(file: File, asset: UpdatePolicy.Asset): PackageInfo {
                val info = checkNotNull(pm.getPackageArchiveInfo(file.path, PackageManager.GET_SIGNING_CERTIFICATES))
                check(info.packageName == "com.momentum.mobile" && info.versionName == asset.tag.removePrefix("v"))
                check(!info.signingInfo?.apkContentsSigners.isNullOrEmpty())
                return info
            }
            runBlocking {
                val stable = checkNotNull(MobileUpdates.find(false).asset)
                val latest = checkNotNull(MobileUpdates.find(true).asset)
                check("-rc." !in stable.tag)
                val one = checkNotNull(UpdatePolicy.parse(stable.tag))
                val two = checkNotNull(UpdatePolicy.parse(latest.tag))
                check(two >= one)
                checks += "release selection ${stable.tag} / ${latest.tag}"
                var progress = -1f
                MobileUpdates.fetch(stable, false, first) {
                    check(it >= progress)
                    progress = it
                }
                check(progress == 1f && first.length() == stable.size)
                val base = archive(first, stable)
                checks += "stable progress, size, digest, identity"
                MobileUpdates.fetch(latest, false, second) {}
                val incoming = archive(second, latest)
                check(second.length() == latest.size)
                if (two > one) {
                    MobileUpdates.checkUpgrade(base, incoming, latest)
                    checks += "forward version code and signer"
                }
                check(runCatching { MobileUpdates.checkUpgrade(incoming, base, stable) }.isFailure)
                check(runCatching { MobileUpdates.checkPackage(app, second, latest) }.isFailure)
                checks += "reject downgrade, equal version and debug install"
                val uri = FileProvider.getUriForFile(app, app.packageName + ".updates", second)
                check(uri.scheme == "content")
                app.contentResolver.openInputStream(uri)!!.use { input ->
                    UpdatePolicy.copyVerified(input, null, latest) {}
                }
                check(runCatching { FileProvider.getUriForFile(app, app.packageName + ".updates",
                    File(app.filesDir, "other")) }.isFailure)
                checks += "read-only installer uri, no unrelated files"
                val broken = latest.copy(sha = "0".repeat(64))
                check(runCatching { second.inputStream().use { UpdatePolicy.copyVerified(it, null, broken) {} } }.isFailure)
                checks += "reject damaged digest"
                first.delete()
                second.delete()
            }
            report.putString("result", "UPDATE_OK " + checks.joinToString(" | "))
            finish(Activity.RESULT_OK, report)
        } catch (e: Throwable) {
            report.putString("result", "UPDATE_FAILURE after " + checks.joinToString(" | ") + " " +
                e.javaClass.simpleName + " " + e.message.orEmpty().substringBefore("https:").take(180))
            finish(Activity.RESULT_CANCELED, report)
        }
    }
}
