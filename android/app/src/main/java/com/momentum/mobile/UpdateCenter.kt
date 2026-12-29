package com.momentum.mobile

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.compose.runtime.*
import androidx.core.content.FileProvider
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.*
import kotlin.coroutines.coroutineContext

internal const val APK_TYPE = "application/vnd.android.package-archive"
internal enum class UpdateStage { Idle, Checking, Current, Available, Fetching, CheckingFile, Ready, Saving, Failed }

/** 任务归 Activity 所有；旋转、离开“我的”和文件选择器回跳不会中断下载。 */
internal class UpdateCenter(private val app: Application) : AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("mobile_update_preferences", 0)
    var includeRc by mutableStateOf(prefs.getBoolean("includeRc", BuildConfig.VERSION_NAME.contains("-rc.")))
        private set
    var mirror by mutableStateOf(prefs.getBoolean("mirror", false))
        private set
    var auto by mutableStateOf(prefs.getBoolean("autoCheck", false))
        private set
    var checkedAt by mutableLongStateOf(prefs.getLong("lastCheck", 0L))
        private set
    var stage by mutableStateOf(UpdateStage.Idle)
        private set
    var asset by mutableStateOf<UpdatePolicy.Asset?>(null)
        private set
    var progress by mutableFloatStateOf(0f)
        private set
    var status by mutableStateOf("检查此设备可安装的 Android 版本。")
        private set
    var viaIndex by mutableStateOf(false)
        private set
    var verified by mutableStateOf<File?>(null)
        private set
    private var revision = 0
    private var job: Job? = null
    private val cache get() = File(app.cacheDir, "verified-updates")
    val busy get() = when(stage) {
        UpdateStage.Checking, UpdateStage.Fetching, UpdateStage.CheckingFile, UpdateStage.Saving -> true
        else -> false
    }
    val ready get() = verified != null
    init {
        viewModelScope.launch(Dispatchers.IO) {
            // 已交给系统安装器的文件暂留，避免 Activity 被回收时中断安装。
            val expiry = System.currentTimeMillis() - 86_400_000L
            cache.listFiles()?.filter { it.name.startsWith("mobile-") && it.lastModified() < expiry }?.forEach { it.delete() }
        }
        if (auto && System.currentTimeMillis() - checkedAt !in 0L until 8 * 60 * 60_000L) check()
    }
    fun setAutomatic(value: Boolean) {
        auto = value
        prefs.edit().putBoolean("autoCheck", value).apply()
        if (value && !busy && asset == null) check()
    }
    fun chooseChannel(value: Boolean) {
        if (busy || includeRc == value) return
        clear()
        includeRc = value
        checkedAt = 0
        prefs.edit().putBoolean("includeRc", value).remove("lastCheck").apply()
        stage = UpdateStage.Idle
        status = "渠道已切换，点击检查更新。"
    }
    fun chooseMirror(value: Boolean) {
        if (busy) return
        mirror = value
        prefs.edit().putBoolean("mirror", value).apply()
    }

    private fun clear() {
        ++revision
        job?.cancel()
        job = null
        progress = 0f
        val old = verified
        verified = null
        if (old != null) viewModelScope.launch(Dispatchers.IO) { old.delete() }
        asset = null
        viaIndex = false
    }
    fun cancel() {
        ++revision
        job?.cancel()
        job = null
        progress = 0f
        stage = if (ready) UpdateStage.Ready else if (asset != null) UpdateStage.Available else UpdateStage.Idle
        status = "已取消。"
    }
    fun report(text: String) { status = text }
    private fun runStep(start: UpdateStage, text: String, work: suspend (Int) -> Unit) {
        if (busy) return
        val id = ++revision
        stage = start
        status = text
        job = viewModelScope.launch {
            try {
                work(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (id != revision) return@launch
                stage = UpdateStage.Failed
                status = (e as? IOException)?.message?.takeIf { message ->
                    message.any { it.code in 0x3400..0x9fff }
                } ?: "暂时无法完成操作。请检查网络和存储空间后重试。"
            }
        }
    }

    fun check() {
        if (busy) return
        clear()
        runStep(UpdateStage.Checking, "正在检查 Android 更新…") {
            val result = MobileUpdates.find(includeRc)
            val next = result.asset
            viaIndex = result.fromIndex
            checkedAt = System.currentTimeMillis()
            prefs.edit().putLong("lastCheck", checkedAt).apply()
            if (next == null) {
                stage = UpdateStage.Failed
                status = "当前渠道暂无可校验的 Android 安装包。请稍后重试或查看官方发布页。"
            } else if (!UpdatePolicy.isUpgrade(BuildConfig.VERSION_NAME, next, includeRc)) {
                stage = UpdateStage.Current
                status = "已是最新可用版本 · 当前渠道最新 APK 为 " + next.tag
            } else {
                stage = UpdateStage.Available
                asset = next
                status = if (BuildConfig.DEBUG) "调试版不能覆盖安装正式包，请查看官方发布页。"
                    else "有新版本可用。下载后将自动校验文件。"
            }
        }
    }

    fun download() {
        val selected = asset ?: return
        if (busy || ready || BuildConfig.DEBUG || !UpdatePolicy.isUpgrade(BuildConfig.VERSION_NAME, selected, includeRc)) return
        progress = 0f
        runStep(UpdateStage.Fetching, "正在下载安装包…") { id ->
            val file = File(cache, "mobile-" + java.util.UUID.randomUUID().toString() + ".apk")
            try {
                withContext(Dispatchers.IO) {
                    if (!cache.isDirectory && !cache.mkdirs()) throw IOException("无法创建下载目录。")
                    if (cache.usableSpace < selected.size + 2 * 1024 * 1024) throw IOException("可用空间不足，请清理后再试。")
                }
                MobileUpdates.fetch(selected, mirror, file) { p ->
                    viewModelScope.launch {
                        if (revision == id && stage == UpdateStage.Fetching) progress = p
                    }
                }
                stage = UpdateStage.CheckingFile
                status = "正在核对包名、版本和签名…"
                withContext(Dispatchers.IO) { MobileUpdates.checkPackage(app, file, selected) }
                coroutineContext.ensureActive()
                verified = file
                stage = UpdateStage.Ready
                status = "文件大小、SHA-256、包名、版本和签名均已验证。"
            } finally {
                if (verified != file) withContext(NonCancellable + Dispatchers.IO) { file.delete() }
            }
        }
    }

    fun installAllowed() = Build.VERSION.SDK_INT < 26 || app.packageManager.canRequestPackageInstalls()

    fun install(openInstaller: (Intent) -> Unit) {
        val file = verified ?: return
        val selected = asset ?: return
        if (BuildConfig.DEBUG || busy || !installAllowed()) return
        runStep(UpdateStage.CheckingFile, "正在复核安装包…") {
            try {
                withContext(Dispatchers.IO) {
                    if (!file.isFile || file.length() != selected.size) throw IOException("安装包已失效，请重新下载。")
                    file.inputStream().buffered().use { input ->
                        val hash = MessageDigest.getInstance("SHA-256")
                        val buffer = ByteArray(32 * 1024)
                        while (true) {
                            coroutineContext.ensureActive()
                            val count = input.read(buffer)
                            if (count == -1) break
                            hash.update(buffer,0,count)
                        }
                        if (hash.digest().joinToString("") { "%02x".format(it.toInt() and 255) } != selected.sha)
                            throw IOException("安装包内容已变化，请重新下载。")
                    }
                    MobileUpdates.checkPackage(app, file, selected)
                }
            } catch (e: IOException) {
                verified = null
                file.delete()
                throw e
            }
            val uri = FileProvider.getUriForFile(app, app.packageName + ".updates", file)
            val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, APK_TYPE)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            stage = UpdateStage.Ready
            status = "请在系统安装器中确认更新。"
            openInstaller(intent)
        }
    }

    fun save(uri: Uri) {
        val file = verified ?: return
        runStep(UpdateStage.Saving, "正在保存安装包…") {
            withContext(Dispatchers.IO) {
                if (!file.isFile) throw IOException("缓存已清理，请重新下载安装包。")
                app.contentResolver.openOutputStream(uri, "w")?.use { output ->
                    file.inputStream().buffered().use { input ->
                        val buffer = ByteArray(32 * 1024)
                        while (true) {
                            coroutineContext.ensureActive()
                            val n = input.read(buffer)
                            if (n == -1) break
                            output.write(buffer, 0, n)
                        }
                    }
                } ?: throw IOException("无法写入所选保存位置。")
            }
            stage = UpdateStage.Ready
            status = "已保存，可在系统「文件」中打开安装。"
        }
    }
}
