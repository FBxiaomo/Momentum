package com.momentum.mobile

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.util.UUID
import kotlinx.coroutines.CancellationException

enum class AttachmentKind(val wire: String) { Image("image"), Doc("doc") }

/**
 * Pending or sent attachment. Limits mirror resources/em-mobile-web/src/core/attachments.ts and the
 * desktop remote-command-router attachmentSchema (15 MB per file and per send, at most 10 items).
 */
data class DraftAttachment(
    val id: String, val name: String, val kind: AttachmentKind, val mimeType: String,
    val size: Int, val data: String,
)

internal const val MAX_ATTACHMENT_FILE_BYTES = 15 * 1024 * 1024
internal const val MAX_ATTACHMENT_TOTAL_BYTES = 15 * 1024 * 1024
internal const val MAX_ATTACHMENT_COUNT = 10

internal val IMAGE_MIME_TYPES = arrayOf("image/*")
internal val DOCUMENT_MIME_TYPES = arrayOf(
    "application/pdf", "text/*", "application/json", "application/xml",
    "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
)

internal class AttachmentTooLarge(message: String) : Exception(message)

/** Same base64 prefix sniffing as the mobile web encoder. */
internal fun sniffImageMime(data: String): String? = when {
    data.startsWith("/9j/") -> "image/jpeg"
    data.startsWith("iVBOR") -> "image/png"
    data.startsWith("R0lG") -> "image/gif"
    data.startsWith("UklGR") -> "image/webp"
    else -> null
}

internal data class AttachmentMerge(val next: List<DraftAttachment>, val notice: String? = null)

internal fun mergeAttachments(current: List<DraftAttachment>, picked: List<DraftAttachment>): AttachmentMerge {
    val room = MAX_ATTACHMENT_COUNT - current.size
    if (room <= 0) return AttachmentMerge(current, "单次最多发送 $MAX_ATTACHMENT_COUNT 个附件")
    val dropped = (picked.size - room).coerceAtLeast(0)
    val next = current + if (dropped > 0) picked.take(room) else picked
    if (next.sumOf { it.size.toLong() } > MAX_ATTACHMENT_TOTAL_BYTES)
        return AttachmentMerge(current, "单次发送的附件总量不能超过 15 MB")
    return AttachmentMerge(next, if (dropped > 0) "单次最多发送 $MAX_ATTACHMENT_COUNT 个附件，已忽略 $dropped 个" else null)
}

internal fun attachmentLabel(item: DraftAttachment): String =
    (if (item.kind == AttachmentKind.Image) "[图片] " else "[文件] ") + item.name

internal fun attachmentPayload(items: List<DraftAttachment>): JSONArray = JSONArray().also { array ->
    items.forEach { item ->
        array.put(obj("name" to item.name, "kind" to item.kind.wire, "mimeType" to item.mimeType, "data" to item.data))
    }
}

private class BatchLimitReached : Exception()
private const val BATCH_LIMIT_MESSAGE = "单次发送的附件总量不能超过 15 MB"

internal data class PickedAttachments(val items: List<DraftAttachment>, val notice: String?)

// Apply the protocol limits before opening providers, not after decoding every URI into memory.
// Size may be unknown or wrong: the streaming check in readAttachment enforces the same budget.
internal fun <T> readPickedAttachments(current: List<DraftAttachment>, picked: List<T>,
                                        read: (T, Int) -> DraftAttachment): PickedAttachments {
    val slots = (MAX_ATTACHMENT_COUNT - current.size).coerceAtLeast(0)
    val candidates = picked.take(slots)
    val ignored = picked.size - candidates.size
    var available = (MAX_ATTACHMENT_TOTAL_BYTES - current.sumOf { it.size.toLong() })
        .coerceIn(0L, MAX_ATTACHMENT_TOTAL_BYTES.toLong()).toInt()
    val collected = mutableListOf<DraftAttachment>()
    var notice: String? = null
    for (candidate in candidates) {
        if (available == 0) return PickedAttachments(emptyList(), BATCH_LIMIT_MESSAGE)
        try {
            val attachment = read(candidate, available)
            if (attachment.size > available) return PickedAttachments(emptyList(), BATCH_LIMIT_MESSAGE)
            collected += attachment
            available -= attachment.size
        } catch (e: CancellationException) { throw e }
        catch (_: BatchLimitReached) { return PickedAttachments(emptyList(), BATCH_LIMIT_MESSAGE) }
        catch (e: AttachmentTooLarge) { notice = e.message }
        catch (_: Exception) { notice = "部分附件读取失败，请重新选择" }
    }
    return PickedAttachments(collected, notice ?: if (ignored > 0) "单次最多发送 $MAX_ATTACHMENT_COUNT 个附件，已忽略 $ignored 个" else null)
}

internal fun readAttachment(context: Context, uri: Uri, kind: AttachmentKind,
                            remainingBytes: Int = MAX_ATTACHMENT_FILE_BYTES): DraftAttachment {
    val resolver = context.contentResolver
    var name = ""
    var declared = -1L
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (nameIndex >= 0) name = cursor.getString(nameIndex).orEmpty()
            val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) declared = cursor.getLong(sizeIndex)
        }
    }
    if (name.isBlank()) name = uri.lastPathSegment?.substringAfterLast('/')?.substringAfterLast(':').orEmpty()
    if (name.isBlank()) name = if (kind == AttachmentKind.Image) "图片" else "文件"
    if (declared > MAX_ATTACHMENT_FILE_BYTES) throw AttachmentTooLarge("$name 超过 15 MB")
    if (declared > remainingBytes) throw BatchLimitReached()
    val bytes = resolver.openInputStream(uri)?.use { input ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        var total = 0
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            total += read
            if (total > MAX_ATTACHMENT_FILE_BYTES) throw AttachmentTooLarge("$name 超过 15 MB")
            if (total > remainingBytes) throw BatchLimitReached()
            out.write(buffer, 0, read)
        }
        out.toByteArray()
    } ?: throw IllegalStateException("$name 读取失败")
    if (bytes.isEmpty()) throw IllegalStateException("$name 读取失败")
    val data = Base64.encodeToString(bytes, Base64.NO_WRAP)
    val mime = if (kind == AttachmentKind.Image) {
        sniffImageMime(data) ?: resolver.getType(uri)?.takeIf { it.startsWith("image/") } ?: "image/jpeg"
    } else resolver.getType(uri)?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
    return DraftAttachment(UUID.randomUUID().toString(), name.take(255), kind, mime.take(120), bytes.size, data)
}

// Bound the longer edge, including narrow panoramas. The old "both edges" rule could
// decode a 60,000 × 80 image at full resolution on the chat screen.
internal fun thumbnailSampleSize(width: Int, height: Int, maxEdge: Int = 512): Int {
    require(maxEdge > 0)
    val longest = maxOf(width, height).toLong()
    var sample = 1
    while (longest > maxEdge.toLong() * sample && sample < (1 shl 30)) sample *= 2
    return sample
}

/** Attachment shown in a sent user bubble. [data] is present when the snapshot kept the image pixels. */
data class PcAttachment(
    val name: String, val kind: String, val mimeType: String? = null, val data: String? = null,
    val fileId: String? = null,
)

internal data class DeclaredAttachment(val name: String, val kind: String)

private val attachmentMarker = Regex("""\[(Image|File)\s+#\d+:\s*([^\]]+)]""")

private val SessionFileRef.attachmentKind get() = if (mime.startsWith("image/")) "image" else "doc"

private fun PcAttachment.matchesLegacyName(ref: SessionFileRef) =
    !ref.attachment.isNullOrBlank() && kind == ref.attachmentKind && (ref.attachment == name || ref.name == name)

// 新消息严格按文件 ID 定位。旧消息只有名称唯一、种类一致时才可以回退，避免误开另一份同名文件。
internal fun PcAttachment.resolveFile(files: List<SessionFileRef>): SessionFileRef? =
    if (fileId != null) files.singleOrNull { it.id == fileId && !it.attachment.isNullOrBlank() && it.attachmentKind == kind }
    else files.singleOrNull { matchesLegacyName(it) }

internal fun userLine(rawText: String, images: List<Pair<String, String>>, declared: List<DeclaredAttachment>,
                      files: List<SessionFileRef> = emptyList()): PcLine? {
    // 文件引用按桌面顺序展示。兼容旧版正文中的像素块、附件名称和路径标记，但不重复创建同一引用。
    val refs = files.filter { !it.attachment.isNullOrBlank() }.distinctBy { it.id }
    val attachments = refs.mapTo(mutableListOf()) { PcAttachment(it.name, it.attachmentKind, it.mime, fileId = it.id) }
    val legacy = legacyAttachments(rawText, images, declared)
    legacy.filterTo(attachments) { item -> refs.none { item.matchesLegacyName(it) } }
    val text = rawText.replace(attachmentMarker, "").trim()
    if (text.isEmpty() && attachments.isEmpty()) return null
    return PcLine(true, text, attachments, files = files)
}

private fun legacyAttachments(rawText: String, images: List<Pair<String, String>>,
                              declared: List<DeclaredAttachment>): List<PcAttachment> {
    val markers = attachmentMarker.findAll(rawText).map { match ->
        PcAttachment(match.groupValues[2].substringAfterLast('/').substringAfterLast('\\'),
            if (match.groupValues[1] == "Image") "image" else "doc")
    }.toList()
    val markerImages = markers.filter { it.kind == "image" }
    val markerFiles = markers.filter { it.kind != "image" }
    val declaredImages = declared.filter { it.kind == "image" }
    val declaredFiles = declared.filter { it.kind != "image" }
    // 没有文件 ID 的旧快照按种类和序号还原。展示名可以重复，不能据此吞掉不同的附件。
    return buildList {
        repeat(maxOf(images.size, declaredImages.size, markerImages.size)) { index ->
            val name = declaredImages.getOrNull(index)?.name?.takeIf { it.isNotBlank() }
                ?: markerImages.getOrNull(index)?.name?.takeIf { it.isNotBlank() } ?: "图片 ${index + 1}"
            val pixels = images.getOrNull(index)
            add(PcAttachment(name, "image", pixels?.first, pixels?.second))
        }
        repeat(maxOf(declaredFiles.size, markerFiles.size)) { index ->
            val name = declaredFiles.getOrNull(index)?.name?.takeIf { it.isNotBlank() }
                ?: markerFiles.getOrNull(index)?.name?.takeIf { it.isNotBlank() } ?: "文件 ${index + 1}"
            add(PcAttachment(name, "doc"))
        }
    }
}
