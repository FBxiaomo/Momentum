package com.momentum.mobile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.widget.Toast
import androidx.core.graphics.scale
import androidx.core.graphics.createBitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animate
import androidx.compose.foundation.Image
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal data class SessionFileRequest(val ref: SessionFileRef, val local: String? = null)

@Stable
internal class SessionFileViewer {
    var current by mutableStateOf<SessionFileRequest?>(null)
        private set
    fun open(ref: SessionFileRef) { current = SessionFileRequest(ref) }
    fun open(item: PcAttachment) {
        val data = item.data ?: return
        val mime = sniffImageMime(data) ?: "image/jpeg"
        current = SessionFileRequest(SessionFileRef("local", item.name, mime), data)
    }
    // 手动打开过的大图只在当前连接和会话内保留至多四张小缩略图，滚动列表不会触发网络读取。
    private var thumbnails by mutableStateOf<Map<String, ImageBitmap>>(emptyMap())
    fun thumbnail(ref: SessionFileRef) = thumbnails[ref.id]
    suspend fun rememberImage(ref: SessionFileRef, image: ImageBitmap) {
        if (ref.preview != null || !ref.mime.startsWith("image/")) return
        val thumb = withContext(Dispatchers.Default) {
            val ratio = (320f / maxOf(image.width, image.height)).coerceAtMost(1f)
            image.asAndroidBitmap().scale((image.width * ratio).toInt().coerceAtLeast(1),
                (image.height * ratio).toInt().coerceAtLeast(1), true).asImageBitmap()
        }
        val next = LinkedHashMap(thumbnails)
        if (next.size == 4 && ref.id !in next) next.remove(next.keys.first())
        next[ref.id] = thumb
        thumbnails = next
    }
    fun close() { current = null }
}

@Composable
internal fun rememberSessionFileViewer(pc: DesktopState?): SessionFileViewer? {
    if (pc == null) return null
    val project = pc.project?.id ?: return null
    val session = pc.session?.id ?: return null
    val link = pc.fileLink()
    // 短暂换线时保留已完整下载的副本与系统保存回调。未完成的读取仍绑定原连接，
    // 断线后只有点「重新读取」才会使用新连接。撤销、切会话或项目移除时整体释放。
    val viewer = remember(project, session, pc.fileAccessGeneration) { SessionFileViewer() }
    viewer.current?.let { request ->
        key(viewer, request) { FilePreview(request, project, session, link, viewer) }
    }
    return viewer
}

internal fun copySessionPath(context: Context, target: String) {
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    clipboard.setPrimaryClip(ClipData.newPlainText("电脑路径", target))
    if (android.os.Build.VERSION.SDK_INT < 33)
        Toast.makeText(context, "已复制电脑路径", Toast.LENGTH_SHORT).show()
}

@Composable
internal fun SentFileItem(item: PcAttachment, files: List<SessionFileRef>, viewer: SessionFileViewer?) {
    val file = item.resolveFile(files)
    if (file != null && viewer != null) {
        val sameName = remember(files, file.name) { files.filter { it.attachment != null && it.name == file.name } }
        key(file.id) {
            if (sameName.size > 1) {
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text("同名附件 ${sameName.indexOfFirst { it.id == file.id } + 1} / ${sameName.size}",
                        style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    SessionFileItem(file, viewer, sent = true)
                }
            } else SessionFileItem(file, viewer, sent = true)
        }
    } else {
        Surface(shape = MomShape.item, color = MaterialTheme.colorScheme.surface) {
            Text(item.name, Modifier.padding(horizontal = 10.dp, vertical = 6.dp), fontSize = 13.sp,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
internal fun SessionFileItem(file: SessionFileRef, viewer: SessionFileViewer, sent: Boolean = false) {
    val colors = MaterialTheme.colorScheme
    val photo = file.mime.startsWith("image/")
    val thumbnail = viewer.thumbnail(file)
    val label = (if (photo && sent) "已发送图片 " else if (photo) "查看图片 " else "查看文件 ") + file.name
    Surface(onClick = { viewer.open(file) }, shape = MomShape.item, color = colors.surface,
        border = androidx.compose.foundation.BorderStroke(1.dp, colors.outlineVariant.copy(alpha = .52f)),
        modifier = Modifier.widthIn(max = 340.dp).semantics { contentDescription = label }) {
        if (thumbnail != null && photo) {
            Image(thumbnail, label, Modifier.size(180.dp), contentScale = ContentScale.Crop)
        } else if (file.preview != null && photo) {
            Base64Image(file.preview, Modifier.size(180.dp), label)
        } else {
            Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Icon(painterResource(if (photo) R.drawable.ic_attachment_image else R.drawable.ic_attachment_doc),
                    null, Modifier.size(23.dp), tint = colors.primary)
                Column(Modifier.weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(file.name, maxLines = 2, overflow = TextOverflow.Ellipsis, fontSize = 15.sp,
                        fontWeight = FontWeight.Medium)
                    Text(if (photo) "轻点查看大图" else "电脑端文件", style = MaterialTheme.typography.bodySmall,
                        color = colors.onSurfaceVariant)
                }
                MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(15.dp), colors.onSurfaceVariant)
            }
        }
    }
}

/** 全屏 Dialog 使用自己的 Window，不能依赖 Activity 的图标深浅设置。 */
@Composable
private fun PreviewSystemBars() {
    val view = LocalView.current
    val light = !isSystemInDarkTheme()
    val window = (view.parent as? DialogWindowProvider)?.window ?: return
    DisposableEffect(window, light) {
        val bars = WindowCompat.getInsetsController(window, window.decorView)
        fun applyAppearance() {
            bars.isAppearanceLightStatusBars = light
            if (Build.VERSION.SDK_INT >= 26) bars.isAppearanceLightNavigationBars = light
        }
        val listener = android.view.ViewTreeObserver.OnWindowFocusChangeListener { focused ->
            if (focused) applyAppearance()
        }
        applyAppearance()
        view.viewTreeObserver.addOnWindowFocusChangeListener(listener)
        onDispose {
            if (view.viewTreeObserver.isAlive) view.viewTreeObserver.removeOnWindowFocusChangeListener(listener)
        }
    }
}

@Composable
private fun FilePreview(request: SessionFileRequest, project: String, session: String, link: DesktopLink?, viewer: SessionFileViewer) {
    val close = viewer::close
    val context = LocalContext.current
    val ref = request.ref
    val colors = MaterialTheme.colorScheme
    val scope = rememberCoroutineScope()
    var epoch by remember { mutableIntStateOf(0) }
    var progress by remember { mutableFloatStateOf(0f) }
    var file by remember { mutableStateOf<File?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var note by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    LaunchedEffect(epoch) {
        val staged = StagedSessionFile(context, ref)
        try {
            progress = 0f
            problem = null
            staged.transfer(link, project, session, ref, request.local) { progress = it }
            file = staged.file
            awaitCancellation()
        } catch (_: TimeoutCancellationException) {
            problem = "电脑端响应超时，请重试"
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            problem = when {
                e is LinkError && e.code == "FILE_TOO_LARGE" -> "文件超过 15 MB，请在电脑上查看"
                e is LinkError && e.code == "SESSION_ARCHIVED" -> "此会话已归档，请先恢复"
                e is LinkError && e.code == "FILE_UNAVAILABLE" -> "文件已移除，或不在这段会话允许查看的范围内"
                link == null || e is LinkInterrupted -> "连接中断，恢复后可重新读取"
                else -> "文件未能完整传输，请重试"
            }
        } finally {
            withContext(NonCancellable + Dispatchers.IO) { staged.discard() }
        }
    }

    val save = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode != android.app.Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val uri = result.data?.data?.takeIf { it.scheme == "content" } ?: return@rememberLauncherForActivityResult
        val source = file ?: return@rememberLauncherForActivityResult
        scope.launch {
            saving = true
            try {
                withContext(Dispatchers.IO) {
                    context.contentResolver.openOutputStream(uri, "w")?.use { output ->
                        val bytes = source.inputStream().use { input -> input.copyTo(output) }
                        check(bytes == source.length())
                    } ?: error("无法写入")
                }
                note = "已保存到手机"
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { note = "保存失败，请选择其他位置" }
            finally { saving = false }
        }
    }
    fun saveAs(source: File) {
        try {
            save.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                type = ref.mime
                addCategory(Intent.CATEGORY_OPENABLE)
                putExtra(Intent.EXTRA_TITLE, source.name)
            })
        } catch (_: Exception) { note = "未能打开系统文件选择器" }
    }
    fun download(source: File) {
        if (Build.VERSION.SDK_INT < 29) return saveAs(source)
        if (saving) return
        saving = true
        note = null
        scope.launch {
            try {
                val name = saveSessionDownload(context, source, ref.mime)
                note = "已保存到 下载/Momentum/$name"
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { note = "下载失败，请点「另存为」选择其他位置" }
            finally { saving = false }
        }
    }
    fun openExternal(source: File) {
        try {
            val uri = FileProvider.getUriForFile(context, context.packageName + ".sessionfiles", source)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, ref.mime)
                clipData = ClipData.newRawUri(ref.name, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(intent)
        } catch (_: Exception) { note = "未能打开文件，请先保存到手机" }
    }
    Dialog(onDismissRequest = { if (!saving) close() },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        PreviewSystemBars()
        Surface(Modifier.fillMaxSize(), color = colors.background) {
            Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing).padding(horizontal = 12.dp),
                horizontalAlignment = Alignment.CenterHorizontally) {
                Row(Modifier.fillMaxWidth().heightIn(min = 62.dp), verticalAlignment = Alignment.CenterVertically) {
                    ChromeButton("关闭预览", close, enabled = !saving) {
                        MomentumIcon(MomentumGlyph.Back, null, Modifier.size(22.dp))
                    }
                    Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                        Text(ref.name, maxLines = 2, overflow = TextOverflow.Ellipsis,
                            fontSize = 16.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold)
                        val bytes = file?.length()
                        if (bytes != null) Text(fileSummary(ref.name, bytes), color = colors.onSurfaceVariant,
                            fontSize = 11.sp, lineHeight = 15.sp, maxLines = 1)
                    }
                    if (Build.VERSION.SDK_INT >= 29) file?.let { source ->
                        TextButton(onClick = { saveAs(source) }, enabled = !saving) { Text("另存为") }
                    }
                    if (ref.target != null) TextButton(onClick = { copySessionPath(context, ref.target) }) {
                        Text("复制路径")
                    }
                }
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    val source = file
                    when {
                        source != null -> PreviewContent(source, ref, viewer = viewer.takeIf { request.local == null })
                        problem != null -> Column(Modifier.padding(18.dp), horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(14.dp)) {
                            Icon(painterResource(R.drawable.ic_attachment_doc), null, Modifier.size(36.dp), tint = colors.primary)
                            Text(problem.orEmpty(), textAlign = TextAlign.Center, color = colors.onSurfaceVariant)
                            if (link != null || request.local != null) OutlinedButton(onClick = { epoch++ }) { Text("重新读取") }
                        }
                        else -> Column(Modifier.padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(14.dp)) {
                            RunningDots("正在读取文件", colors.primary)
                            Text(if (request.local == null) "正在从电脑读取…" else "正在打开图片…",
                                color = colors.onSurfaceVariant)
                            if (progress > 0f) LinearProgressIndicator(progress = { progress }, modifier = Modifier.width(210.dp))
                        }
                    }
                }
                val current = file
                if (current != null) {
                    if (link == null && request.local == null) Text("连接中断，正显示已下载的副本",
                        style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                    note?.let {
                        Text(it, Modifier.padding(6.dp), style = MaterialTheme.typography.bodySmall,
                            maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
                    }
                    Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(onClick = { openExternal(current) }, enabled = !saving, modifier = Modifier.weight(1f)
                            .heightIn(min = 48.dp), contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp)) {
                            Text("其他应用打开", textAlign = TextAlign.Center)
                        }
                        Button(onClick = { download(current) }, enabled = !saving, modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp)) {
                            Text(if (saving) "正在保存…" else "保存到手机", textAlign = TextAlign.Center)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PreviewContent(file: File, ref: SessionFileRef, viewer: SessionFileViewer?) {
    val photo = ref.mime.startsWith("image/")
    val pdf = ref.mime == "application/pdf"
    val text = ref.mime.startsWith("text/") || ref.mime == "application/json"
    var page by remember(file) { mutableIntStateOf(0) }
    val preview by produceState<Preview?>(null, file, page) {
        value = null
        value = withContext(Dispatchers.IO) {
            try {
                when {
                    photo -> decodePhoto(file)
                    pdf -> decodePage(file, page)
                    text -> textPreview(file)
                    else -> Preview()
                }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { Preview() }
            catch (_: OutOfMemoryError) { Preview() }
        }
    }
    val value = preview
    LaunchedEffect(value?.image, viewer) {
        if (photo && viewer != null && value?.image != null) {
            try { viewer.rememberImage(ref, value.image) }
            catch (_: OutOfMemoryError) { /* 缩略图非必需，节省低内存设备开销。 */ }
        }
    }
    when {
        value == null -> RunningDots("正在准备预览")
        value.image != null -> Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.fillMaxWidth().weight(1f)) { ZoomableImage(value.image, ref.name) }
            if (value.pages > 1) Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(enabled = page > 0, onClick = { page-- }) { Text("上一页") }
                Text("${page + 1} / ${value.pages}", style = MaterialTheme.typography.labelMedium)
                TextButton(enabled = page < value.pages - 1, onClick = { page++ }) { Text("下一页") }
            }
        }
        value.text != null -> Surface(Modifier.fillMaxSize(), shape = MomShape.item) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (value.text.isBlank()) Text("文件内容为空")
                else if (ref.mime == "text/markdown") AssistantReply(value.text)
                else SelectionContainer { Text(value.text, style = MaterialTheme.typography.bodyMedium) }
                if (value.truncated) Text("长文件仅预览开头，保存后可查看全文", color = MaterialTheme.colorScheme.primary)
            }
        }
        else -> Column(Modifier.padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(painterResource(R.drawable.ic_attachment_doc), null, Modifier.size(46.dp), tint = MaterialTheme.colorScheme.primary)
            Text("文件已就绪，可选择其他应用打开或保存到手机", textAlign = TextAlign.Center,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

private data class Preview(val image: ImageBitmap? = null, val pages: Int = 1,
                           val text: String? = null, val truncated: Boolean = false)

internal fun fileSummary(name: String, bytes: Long): String {
    val unit = when {
        bytes < 1024L -> "$bytes B"
        bytes < 1024L * 1024 -> "%.1f KiB".format(bytes / 1024.0)
        else -> "%.1f MiB".format(bytes / (1024.0 * 1024))
    }
    val type = name.substringAfterLast('.', "").take(10).uppercase()
    return if (type.isEmpty()) unit else "$type · $unit"
}

private fun textPreview(file: File): Preview {
    val chars = CharArray(32_769)
    var count = 0
    file.bufferedReader().use { input ->
        while (count < chars.size) {
            val n = input.read(chars, count, chars.size - count)
            if (n <= 0) break
            count += n
        }
    }
    return Preview(text = String(chars, 0, minOf(count, chars.size - 1)), truncated = count == chars.size)
}

private fun decodePhoto(file: File): Preview {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.absolutePath, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return Preview()
    val options = BitmapFactory.Options().apply {
        inSampleSize = thumbnailSampleSize(bounds.outWidth, bounds.outHeight, maxEdge = 2048)
    }
    val bitmap = BitmapFactory.decodeFile(file.absolutePath, options) ?: return Preview()
    val orientation = runCatching {
        ExifInterface(file.absolutePath).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
    val matrix = Matrix().apply {
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> setRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> setRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> setRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> setScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> setScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> { setRotate(90f); postScale(-1f, 1f) }
            ExifInterface.ORIENTATION_TRANSVERSE -> { setRotate(270f); postScale(-1f, 1f) }
        }
    }
    if (matrix.isIdentity) return Preview(image = bitmap.asImageBitmap())
    val oriented = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
    if (oriented !== bitmap) bitmap.recycle()
    return Preview(image = oriented.asImageBitmap())
}

private fun decodePage(file: File, index: Int): Preview {
    ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
        PdfRenderer(fd).use { renderer ->
            renderer.openPage(index).use { page ->
                val ratio = 1800f / maxOf(page.width, page.height).coerceAtLeast(1)
                val bitmap = createBitmap((page.width * ratio).toInt().coerceAtLeast(1),
                    (page.height * ratio).toInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
                bitmap.eraseColor(android.graphics.Color.WHITE)
                page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                return Preview(image = bitmap.asImageBitmap(), pages = renderer.pageCount)
            }
        }
    }
}

@Composable
private fun ZoomableImage(image: ImageBitmap, title: String) {
    var scale by remember(image) { mutableFloatStateOf(1f) }
    var offset by remember(image) { mutableStateOf(Offset.Zero) }
    var size by remember(image) { mutableStateOf(IntSize.Zero) }
    val scope = rememberCoroutineScope()
    var transition by remember { mutableStateOf<Job?>(null) }
    fun move(next: Float, delta: Offset, anchor: Offset) {
        if (size == IntSize.Zero) return
        val fit = minOf(size.width.toFloat() / image.width, size.height.toFloat() / image.height)
        val center = Offset(size.width / 2f, size.height / 2f)
        val x = ((image.width * fit * next - size.width) / 2f).coerceAtLeast(0f)
        val y = ((image.height * fit * next - size.height) / 2f).coerceAtLeast(0f)
        val focus = anchor - center
        val updated = focus + (offset - focus) * (next / scale) + delta
        offset = Offset(updated.x.coerceIn(-x, x), updated.y.coerceIn(-y, y))
        scale = next
    }
    val transform = rememberTransformableState { zoom, pan, _ ->
        transition?.cancel()
        move((scale * zoom).coerceIn(1f, 6f), pan, Offset(size.width / 2f, size.height / 2f))
    }
    val enlarged by remember(image) { derivedStateOf { scale > 1.1f } }
    fun toggleZoom(anchor: Offset) {
        transition?.cancel()
        val target = if (enlarged) 1f else 2.5f
        transition = scope.launch {
            animate(scale, target, animationSpec = MomMotion.track()) { value, _ ->
                move(value.coerceIn(1f, 6f), Offset.Zero, anchor)
            }
        }
    }
    Box(Modifier.fillMaxSize().clipToBounds().onSizeChanged { size = it }
        .transformable(transform).pointerInput(image) {
            detectTapGestures(onDoubleTap = { anchor -> toggleZoom(anchor) })
        }) {
        val colors = MaterialTheme.colorScheme
        val matte = if (image.hasAlpha && isSystemInDarkTheme()) lerp(colors.surfaceVariant, Color.White, .64f) else null
        Image(image, "图片预览 $title", Modifier.fillMaxSize().graphicsLayer {
            scaleX = scale
            scaleY = scale
            translationX = offset.x
            translationY = offset.y
        }.drawBehind {
            // 透明图保留画布边界，深色下也能看清黑色标识。
            if (matte != null) {
                val factor = minOf(this.size.width / image.width, this.size.height / image.height)
                val pixels = androidx.compose.ui.geometry.Size(image.width * factor, image.height * factor)
                drawRect(matte, Offset((this.size.width - pixels.width) / 2, (this.size.height - pixels.height) / 2), pixels)
            }
        }, contentScale = ContentScale.Fit)
        Surface(onClick = { toggleZoom(Offset(size.width * .5f, size.height * .5f)) },
            modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp).size(48.dp)
                .semantics { contentDescription = if (enlarged) "还原图片" else "放大图片" },
            shape = CircleShape, shadowElevation = 4.dp, color = momentumFrostColor()) {
            Box(contentAlignment = Alignment.Center) {
                Canvas(Modifier.size(24.dp)) {
                    val u = this.size.minDimension / 24f
                    val pen = 1.8f*u
                    val color = colors.onSurface
                    drawCircle(color, 7.1f*u, Offset(10.5f*u, 10.5f*u), style = Stroke(pen))
                    drawLine(color, Offset(16f*u, 16f*u), Offset(21f*u, 21f*u), pen, StrokeCap.Round)
                    drawLine(color, Offset(7.4f*u, 10.5f*u), Offset(13.6f*u, 10.5f*u), pen, StrokeCap.Round)
                    if (!enlarged) drawLine(color, Offset(10.5f*u, 7.4f*u), Offset(10.5f*u, 13.6f*u), pen, StrokeCap.Round)
                }
            }
        }
    }
}
