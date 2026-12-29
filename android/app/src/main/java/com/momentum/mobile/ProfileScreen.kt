package com.momentum.mobile

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.*
import java.io.File
import java.io.IOException
import kotlin.coroutines.coroutineContext

@Composable
internal fun Profile(desktop: DesktopState, devices: () -> Unit, onMlin: () -> Unit) {
    var about by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("我的", fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
        ProfileLabel("设备")
        Surface(shape = MomShape.panel) {
            ListItem(modifier = Modifier.clickable(onClick = devices), headlineContent = { Text("我的电脑") },
                supportingContent = { Text(desktop.status) },
                leadingContent = { MomentumIcon(MomentumGlyph.Desktop, null) },
                trailingContent = { MomentumIcon(MomentumGlyph.Chevron, null) })
        }
        ProfileLabel("工具")
        Surface(shape = MomShape.panel) {
            Column {
                ListItem(modifier = Modifier.clickable(onClick = onMlin), headlineContent = { Text("Mlin") },
                    leadingContent = { Icon(painterResource(R.drawable.ic_mai), null, Modifier.size(25.dp)) },
                    trailingContent = { MomentumIcon(MomentumGlyph.Chevron, null) })
                TaskNotificationSetting(desktop)
            }
        }
        ProfileLabel("应用")
        Surface(shape = MomShape.panel) {
            ListItem(modifier = Modifier.clickable { about = true }, headlineContent = { Text("关于与更新") },
                supportingContent = { Text("Momentum · ${BuildConfig.VERSION_NAME}") },
                leadingContent = { Icon(painterResource(R.drawable.launcher_brand), null, Modifier.size(26.dp)) },
                trailingContent = { MomentumIcon(MomentumGlyph.Chevron, null) })
        }
    }
    if (about) UpdateDialog { about = false }
}

@Composable
private fun ProfileLabel(label: String) = Text(label, modifier = Modifier.padding(start = 8.dp, top = 6.dp),
    style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun UpdateDialog(close: () -> Unit) {
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("mobile_update_preferences", 0) }
    var channel by remember { mutableStateOf(prefs.getBoolean("includeRc", BuildConfig.VERSION_NAME.contains("-rc."))) }
    var mirror by remember { mutableStateOf(prefs.getBoolean("mirror", false)) }
    var choose by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    var job by remember { mutableStateOf<Job?>(null) }
    var busy by remember { mutableStateOf(false) }
    var asset by remember { mutableStateOf<UpdatePolicy.Asset?>(null) }
    var progress by remember { mutableFloatStateOf(-1f) }
    var verified by remember { mutableStateOf<File?>(null) }
    var status by remember { mutableStateOf("仅在你点击检查时访问 GitHub 官方发布记录。") }
    var serial by remember { mutableIntStateOf(0) }
    DisposableEffect(Unit) { onDispose { job?.cancel(); verified?.delete() } }

    fun clear() {
        serial++; job?.cancel(); job = null; busy = false; progress = -1f
        verified?.delete(); verified = null; asset = null
    }
    fun start(block: suspend (Int) -> Unit) {
        if (busy) return
        val id = ++serial
        busy = true
        job = scope.launch {
            try { block(id) }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { if (id == serial) status = (e as? IOException)?.localizedMessage
                ?.takeIf { s -> s.any { c -> c.code in 0x3400..0x9fff } } ?: "未能完成，请检查网络和可用空间后重试。" }
            finally { if (id == serial) { busy = false; progress = -1f } }
        }
    }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/vnd.android.package-archive")) { uri ->
        val file = verified
        if (uri != null && file != null) start {
            status = "正在保存已校验的安装包…"
            withContext(Dispatchers.IO) {
                try {
                    context.contentResolver.openOutputStream(uri, "w")?.use { out ->
                        file.inputStream().use { src ->
                            val buffer = ByteArray(32768)
                            while (true) { coroutineContext.ensureActive(); val n = src.read(buffer); if (n < 0) break; out.write(buffer, 0, n) }
                        }
                    } ?: throw IOException("无法打开所选保存位置。")
                } catch (e: Exception) {
                    runCatching { android.provider.DocumentsContract.deleteDocument(context.contentResolver, uri) }
                    throw e
                }
            }
            file.delete(); verified = null; asset = null
            status = "已保存。请在系统「文件」中打开安装包，由你确认是否安装。"
        }
    }
    fun check() {
        clear(); status = "正在检查 Android 版本…"
        start {
            val next = MobileUpdates.find(channel)
            val current = UpdatePolicy.parse(BuildConfig.VERSION_NAME)
            val version = next?.let { UpdatePolicy.parse(it.tag) }
            when {
                next == null || current == null || version == null -> status = "近期发布中未找到可校验的 Android 安装包，可查看官方发布页。"
                version <= current -> status = "未发现更新的 Android 安装包（最近可用：${next.tag}）。"
                else -> {
                    asset = next
                    status = "发现 ${next.tag} · %.1f MB".format(next.size / 1_000_000.0) +
                        if (BuildConfig.DEBUG) "。调试版无法验证正式签名，请到官方发布页查看。" else ""
                }
            }
        }
    }
    fun download(next: UpdatePolicy.Asset) = start { id ->
        progress = 0f; status = "正在下载安装包…"
        val file = withContext(Dispatchers.IO) {
            val dir = File(context.cacheDir, "verified-updates")
            if (!dir.isDirectory && !dir.mkdirs()) throw IOException("无法创建临时目录。")
            dir.listFiles()?.filter { it.name.startsWith("mobile-") && it.lastModified() < System.currentTimeMillis()-86400000L }?.forEach { it.delete() }
            if (dir.usableSpace < next.size + 2 * 1024 * 1024) throw IOException("可用空间不足，请清理后再试。")
            File.createTempFile("mobile-", ".apk", dir)
        }
        try {
            MobileUpdates.fetch(next, mirror, file) { value -> scope.launch { if (serial == id && busy) progress = value } }
            status = "正在核对包名、版本和签名…"
            withContext(Dispatchers.IO) { MobileUpdates.checkPackage(context, file, next) }
            verified = file; status = "SHA-256 和签名一致。保存后可从系统「文件」中安装。"
        } finally { if (verified != file) file.delete() }
    }

    if (choose.isEmpty()) AlertDialog(onDismissRequest = { if (!busy) close() }, title = { Text("关于与更新") },
        text = { Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("Momentum ${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.titleMedium)
            Text("Android 伴侣端", style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(8.dp))
            RowSetting("版本渠道", if (channel) "正式版和候选版" else "正式版", !busy) { choose = "版本渠道" }
            RowSetting("下载来源", if (mirror) "GH-Proxy 镜像" else "GitHub 官方", !busy) { choose = "下载来源" }
            Spacer(Modifier.height(6.dp)); Text(status, style = MaterialTheme.typography.bodyMedium)
            if (progress >= 0f) LinearProgressIndicator(progress = { progress.coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth())
            TextButton(enabled = !busy, onClick = {
                try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(UpdatePolicy.repo + "/releases"))) }
                catch (_: android.content.ActivityNotFoundException) { status = "未找到浏览器。官方仓库：github.com/FBxiaomo/Momentum" }
            }) { Text("官方发布页") }
        } },
        confirmButton = {
            if (busy) TextButton(onClick = { clear(); status = "已取消。" }) { Text("取消操作") }
            else if (verified != null && asset != null) TextButton(onClick = { save.launch(asset!!.name) }) { Text("保存安装包") }
            else if (asset != null && !BuildConfig.DEBUG) TextButton(onClick = { asset?.let { download(it) } }) { Text("下载并校验") }
            else TextButton(onClick = ::check) { Text("检查更新") }
        }, dismissButton = { TextButton(enabled = !busy, onClick = close) { Text("关闭") } })
    if (choose.isNotEmpty()) {
        val isChannel = choose == "版本渠道"
        val options = if (isChannel) listOf("正式版", "正式版和候选版") else listOf("GitHub 官方", "GH-Proxy 镜像")
        AlertDialog(onDismissRequest = { choose = "" }, title = { Text(choose) }, text = {
            Column {
                options.forEachIndexed { index, option ->
                    val value = index == 1
                    RowSetting(option, if ((if (isChannel) channel else mirror) == value) "已选" else "", true) {
                        if (isChannel) { channel = value; prefs.edit().putBoolean("includeRc", value).apply()
                            clear(); status = "渠道已选择，请检查更新。" }
                        else { mirror = value; prefs.edit().putBoolean("mirror", value).apply() }
                        choose = ""
                    }
                }
                if (!isChannel) Text("镜像仅传输安装包。版本和校验值始终来自 GitHub 官方。", style = MaterialTheme.typography.bodySmall)
            }
        }, confirmButton = { TextButton(onClick = { choose = "" }) { Text("返回") } })
    }
}

@Composable
private fun RowSetting(text: String, value: String, enabled: Boolean, click: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(enabled = enabled, onClick = click).heightIn(min = 48.dp).padding(vertical = 8.dp),
        verticalAlignment = androidx.compose.ui.Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
        Text(text, Modifier.weight(1f)); Text(value, style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
