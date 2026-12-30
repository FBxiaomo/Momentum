package com.momentum.mobile

import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

// Android OkHttp 4 的发送队列为 16 MiB。附件与外层信封各进行一次 Base64 编码。
// 大附件按已编码字符串的完整四元组切片，不在手机上重建整个文件或超大加密帧。
internal const val UPLOAD_PART_BYTES = 384 * 1024
private const val DIRECT_BASE64_BUDGET = 8 * 1024 * 1024 / 3 * 4
private const val UNSENDABLE_SINGLE_FRAME_BYTES = 9 * 1024 * 1024
private const val RETRY_UPLOAD = "附件传输中断，草稿已保留，请重新发送"
private const val UPDATE_DESKTOP = "当前电脑端不支持大附件，请先更新电脑端或减小附件"

internal fun requiresChunkUpload(items: List<DraftAttachment>, supported: Boolean): Boolean {
    val bytes = items.sumOf { it.size.toLong() }
    if (items.size > MAX_ATTACHMENT_COUNT || bytes > MAX_ATTACHMENT_TOTAL_BYTES ||
        items.any { it.size <= 0 || it.data.length != ((it.size.toLong() + 2) / 3 * 4).toInt() }) {
        throw LinkError("附件无效或超过单次发送限制，请重新选择", "INVALID_UPLOAD")
    }
    if (!supported) {
        // 旧电脑可继续接收原有大小的普通帧，不能尝试它不认识的命令。
        if (bytes >= UNSENDABLE_SINGLE_FRAME_BYTES) throw LinkError(UPDATE_DESKTOP, "UNSUPPORTED_UPLOAD")
        return false
    }
    val encoded = items.sumOf { it.data.length }
    if (encoded > DIRECT_BASE64_BUDGET) return true
    if (encoded * 2 <= DIRECT_BASE64_BUDGET) return false
    // 部分 Android 版本的 JSONObject 会把斜杠也转义。普通小附件完全跳过这次扫描。
    return encoded + items.sumOf { file -> file.data.count { it == '/' } } > DIRECT_BASE64_BUDGET
}

internal data class UploadSlice(val file: Int, val offset: Int, val end: Int, val complete: Boolean) {
    fun base64(item: DraftAttachment) = item.data.substring(offset / 3 * 4, (end + 2) / 3 * 4)
}

internal data class UploadReceipt(val file: Int, val nextOffset: Int, val complete: Boolean)

/** 每片必须等同一批次的电脑回执才提交下一片，任何失败均不重放。 */
internal suspend fun transferAttachmentParts(
    items: List<DraftAttachment>, progress: (Int) -> Unit, send: suspend (UploadSlice) -> UploadReceipt
) {
    val total = items.sumOf { it.size.toLong() }
    var received = 0L
    progress(0)
    for ((index, item) in items.withIndex()) {
        var offset = 0
        while (offset < item.size) {
            currentCoroutineContext().ensureActive()
            val next = minOf(item.size, offset + UPLOAD_PART_BYTES)
            val last = index == items.lastIndex && next == item.size
            val ack = send(UploadSlice(index, offset, next, last))
            if (ack.file != index || ack.nextOffset != next || ack.complete != last)
                throw LinkError(RETRY_UPLOAD, "INVALID_UPLOAD")
            received += next - offset
            offset = next
            progress((received * 100 / total).toInt())
        }
    }
}

internal suspend fun sendWithAttachments(
    link: DesktopLink,
    project: String,
    session: String?,
    payload: JSONObject,
    attachments: List<DraftAttachment>,
    progress: (Int?) -> Unit = {},
    submit: suspend (JSONObject) -> JSONObject
): JSONObject {
    if (attachments.isEmpty()) return submit(payload)
    val staged = withContext(Dispatchers.Default) { requiresChunkUpload(attachments, link.chunkUploadSupported) }
    if (!staged) return submit(payload.put("attachments", attachmentPayload(attachments)))

    val id = UUID.randomUUID().toString()
    var finished = false
    try {
        transferAttachmentParts(attachments, progress) { slice ->
            val part = withContext(Dispatchers.Default) {
                val manifest = if (slice.file == 0 && slice.offset == 0) JSONArray().also { list ->
                    attachments.forEach { item -> list.put(obj("name" to item.name, "kind" to item.kind.wire,
                        "mimeType" to item.mimeType, "size" to item.size)) }
                } else null
                obj("uploadId" to id, "file" to slice.file, "offset" to slice.offset,
                    "files" to manifest, "data" to slice.base64(attachments[slice.file]))
            }
            val ack = link.command("session.upload.chunk", project, session, part) as? JSONObject
            if (ack == null || ack.optString("uploadId") != id || ack.opt("complete") !is Boolean)
                throw LinkError(RETRY_UPLOAD, "INVALID_UPLOAD")
            UploadReceipt(ack.optInt("file", -1), ack.optInt("nextOffset", -1), ack.getBoolean("complete"))
        }
        currentCoroutineContext().ensureActive()
        val result = submit(payload.put("attachmentUploadId", id))
        finished = true
        return result
    } finally {
        progress(null)
        if (!finished) withContext(NonCancellable) {
            // 只通知最初的连接回收临时内容。连接关闭及电脑端超时也会回收。
            withTimeoutOrNull(1500) {
                runCatching { link.command("session.upload.cancel", project, session, obj("uploadId" to id)) }
            }
        }
    }
}
