package com.momentum.mobile

import android.content.Context
import android.content.ContentValues
import android.os.Environment
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import android.util.Base64
import androidx.core.content.FileProvider
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * 会话文件的来源是电脑签发的条目标识。target 只用于匹配回复里的链接，
 * 文件传输不向电脑提交路径。preview 只可能是消息里已经附带的小图。
 */
data class SessionFileRef(
    val id: String,
    val name: String,
    val mime: String,
    val target: String? = null,
    val attachment: String? = null,
    val inline: Boolean = false,
    val preview: String? = null,
)

class SessionFileProvider : FileProvider()

private const val MAX_CHUNK = 384 * 1024
internal const val MAX_PREVIEW_BASE64 = 128 * 1024
private val allowedTypes = setOf(
    "image/png", "image/jpeg", "image/webp", "image/gif", "text/plain", "text/markdown", "text/csv",
    "application/pdf", "application/json", "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
)

internal fun sessionFileName(displayName: String, mime: String): String {
    val name = displayName.substringAfterLast('/').substringAfterLast('\\')
        .replace(Regex("""[:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]"""), "_").trim(' ', '.')
    val ext = name.substringAfterLast('.', "").lowercase()
    val actual = when (mime) {
        "image/png" -> "png"
        "image/jpeg" -> if (ext == "jpeg") "jpeg" else "jpg"
        "image/gif" -> "gif"
        "image/webp" -> "webp"
        "application/pdf" -> "pdf"
        "text/csv" -> "csv"
        "text/markdown" -> if (ext == "markdown") ext else "md"
        "application/json" -> "json"
        "application/msword" -> "doc"
        "application/vnd.ms-excel" -> "xls"
        "application/vnd.ms-powerpoint" -> "ppt"
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" -> "docx"
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" -> "xlsx"
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" -> "pptx"
        else -> if (ext in setOf("txt", "log", "mdx", "tsv", "ts", "tsx", "jsx", "vue", "kt", "java", "py",
                "go", "c", "cpp", "rs", "sql", "css", "yaml", "yml", "toml", "swift", "dart", "h", "hpp",
                "html", "htm", "xml", "js", "mjs", "cjs", "svelte", "less", "scss", "sh", "rb", "php")) ext else "txt"
    }
    val stem = (if (ext == actual) name.substringBeforeLast(".") else name).take(72).ifBlank { "会话文件" }
    return "$stem.$actual"
}

internal fun sessionFiles(row: JSONObject): List<SessionFileRef> {
    val files = row.optJSONArray("mobileFiles") ?: return emptyList()
    return (0 until files.length()).mapNotNull { i ->
        val file = files.optJSONObject(i) ?: return@mapNotNull null
        fun value(key: String) = (file.opt(key) as? String)?.takeIf { it.isNotBlank() }
        val id = value("id")?.takeIf { it.length <= 512 } ?: return@mapNotNull null
        val name = value("name")?.takeIf { it.length <= 255 && '/' !in it && '\\' !in it } ?: return@mapNotNull null
        val mime = value("mime")?.takeIf { it in allowedTypes } ?: return@mapNotNull null
        SessionFileRef(id, name, mime, value("target"), value("attachment"), file.optBoolean("inline"),
            value("preview")?.takeIf { mime.startsWith("image/") && it.length <= MAX_PREVIEW_BASE64 })
    }.distinctBy { it.id }
}

// 每个分块都要匹配文件版本、预期偏移和总长。中断或换绑后重新点击，不自动续传。
internal class SessionFileCursor(private val ref: SessionFileRef) {
    var offset = 0
        private set
    var total = -1
        private set
    var revision: String? = null
        private set
    val complete get() = offset == total

    fun accept(id: String, name: String, mime: String, length: Long, at: Long, version: String, bytes: Int) {
        require(!complete && id == ref.id && name == ref.name && mime == ref.mime)
        require(length in 0L..MAX_ATTACHMENT_FILE_BYTES.toLong() && (total < 0 || length == total.toLong()))
        require(at == offset.toLong() && bytes in 0..MAX_CHUNK && bytes <= length - at && (length == 0L || bytes > 0))
        require(version.isNotBlank() && version.length <= 128 && (revision == null || revision == version))
        revision = version
        total = length.toInt()
        offset += bytes
    }
}

internal class StagedSessionFile(context: Context, ref: SessionFileRef) {
    private val base = File(context.cacheDir, "session-files")
    private val directory = File(base, UUID.randomUUID().toString())
    val file = File(directory, sessionFileName(ref.name, ref.mime))

    suspend fun transfer(link: DesktopLink?, project: String, session: String, ref: SessionFileRef, local: String?,
                         progress: (Float) -> Unit) = withContext(Dispatchers.IO) {
        // 专用缓存目录只供这次预览和系统只读 URI，异常退出的副本下次进入时清走。
        synchronized(StagedSessionFile::class.java) {
            if (!cleaned) {
                base.listFiles()?.filter { it.isDirectory && it.canonicalFile.parentFile == base.canonicalFile }
                    ?.forEach { dir ->
                        dir.listFiles()?.filter { it.isFile }?.forEach { it.delete() }
                        dir.delete()
                    }
                cleaned = true
            }
            check(directory.mkdirs())
        }
        file.outputStream().buffered().use { sink ->
            if (local != null) {
                require(local.length <= MAX_ATTACHMENT_FILE_BYTES / 3 * 4)
                sink.write(Base64.decode(local, Base64.DEFAULT))
                withContext(Dispatchers.Main.immediate) { progress(1f) }
                return@use
            }
            val channel = link ?: throw LinkInterrupted()
            val cursor = SessionFileCursor(ref)
            while (!cursor.complete) {
                currentCoroutineContext().ensureActive()
                val reply = withContext(Dispatchers.Main.immediate) {
                    channel.command("session.file.read", project, session, obj("id" to ref.id, "offset" to cursor.offset,
                        "revision" to cursor.revision)) as JSONObject
                }
                val data = reply.getString("data")
                require(data.length <= MAX_CHUNK * 4 / 3)
                val bytes = Base64.decode(data, Base64.NO_WRAP)
                cursor.accept(reply.getString("id"), reply.getString("name"), reply.getString("mime"),
                    reply.getLong("size"), reply.getLong("offset"), reply.getString("revision"), bytes.size)
                sink.write(bytes)
                withContext(Dispatchers.Main.immediate) {
                    progress(if (cursor.complete) 1f else cursor.offset.toFloat() / cursor.total)
                }
            }
        }
    }

    fun discard() {
        file.delete()
        directory.delete()
    }

    companion object {
        private var cleaned = false
    }
}

// 下载到系统 Downloads 时保持会话前台可见。只有写入和长度核对成功才公开副本。
@RequiresApi(29)
internal suspend fun saveSessionDownload(context: Context, source: File, mime: String): String = withContext(Dispatchers.IO) {
    val resolver = context.contentResolver
    val title = source.name
    val expected = source.length()
    val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, title)
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Momentum")
        put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
    var published = false
    try {
        checkNotNull(resolver.openOutputStream(uri, "w")).use { output ->
            val written = source.inputStream().use { input -> input.copyTo(output) }
            check(written == expected)
        }
        currentCoroutineContext().ensureActive()
        val name = resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        } ?: title
        values.clear()
        values.put(MediaStore.MediaColumns.IS_PENDING, 0)
        check(resolver.update(uri, values, null, null) == 1)
        published = true
        name
    } finally {
        if (!published) runCatching { resolver.delete(uri, null, null) }
    }
}
