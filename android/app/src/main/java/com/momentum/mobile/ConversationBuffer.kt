package com.momentum.mobile

import org.json.JSONArray
import org.json.JSONObject

// 手机只需要文字，但非文本块也要占据自己的下标，不能移动桌面端补丁的位置。
internal data class ReplyKey(val project: String?, val session: String, val chat: String, val run: String, val stamp: String)
internal data class TextPatch(val base: Long, val prefix: Int, val append: String?, val tail: List<String?>)

internal class ReplyBuffer {
    private data class Version(val seq: Long, val blocks: List<String?>, val cost: Int)
    private val entries = LinkedHashMap<ReplyKey, Version>()
    private var size = 0
    fun remove(key: ReplyKey) { size -= entries.remove(key)?.cost ?: 0 }
    fun accept(key: ReplyKey, seq: Long, full: List<String?>?, patch: TextPatch?, partial: Boolean): String? {
        val previous = entries[key]
        remove(key)
        val blocks = when {
            full != null -> full
            patch == null || previous == null || previous.seq != patch.base || seq <= previous.seq -> return null
            patch.prefix !in 0..previous.blocks.size -> return null
            else -> buildList {
                addAll(previous.blocks.subList(0, patch.prefix))
                if (patch.append != null) {
                    val text = previous.blocks.getOrNull(patch.prefix) ?: return null
                    add(text + patch.append)
                }
                addAll(patch.tail)
            }
        }
        val text = blocks.filterNotNull().joinToString("\n")
        if (partial && seq >= 0 && blocks.isNotEmpty() && text.length <= 512_000 && blocks.size < 4096) {
            val cost = text.length + blocks.size * 8
            entries[key] = Version(seq, blocks, cost)
            size += cost
            while (entries.size > 12 || size > 1_000_000) remove(entries.keys.first())
        }
        return text
    }
}

private fun JSONArray.blockText() = List(length()) { i ->
    optJSONObject(i)?.takeIf { it.optString("type") == "text" }?.opt("text") as? String
}

// 在解码协程中逐帧合并，然后再交给界面限频。断链时取快照，不显示拼接不完整的回复。
internal fun ReplyBuffer.decode(event: JSONObject) {
    if (event.optString("kind") != "event") return
    val payload = event.optJSONObject("payload") ?: return
    if (payload.optString("channel") != "agent:stream") return
    val frame = payload.optJSONObject("data") ?: return
    val sid = event.opt("sessionId") as? String ?: return
    val key = ReplyKey(event.opt("projectId") as? String, sid, frame.optString("chatId"),
        frame.optString("runId","run"), frame.optString("timestamp"))
    if (frame.optString("type") != "message") { remove(key); return }
    val full = frame.optJSONArray("blocks")?.blockText()
    val patch = frame.optJSONObject("streamDelta")?.let { delta ->
        val tail = delta.optJSONArray("t") ?: return@let null
        if (delta.has("a") && delta.opt("a") !is String) return@let null
        TextPatch(delta.optLong("b", -1), delta.optInt("p", -1), delta.opt("a") as? String, tail.blockText())
    }
    val text = accept(key, payload.optLong("eventSequence", -1), full, patch, frame.optBoolean("partial", true))
    frame.remove("blocks")
    frame.remove("streamDelta")
    frame.put("mobileReply", text)
}

/** 仅在本次有效连接内加速回访。不存图片、授权文档或附件，也不将聊天写到本地磁盘。 */
internal class RecentConversations {
    private data class Snapshot(val rows: List<PcLine>, val updatedAt: Long, val length: Int)
    private val recent = LinkedHashMap<WorkRef, Snapshot>(6, .75f, true)
    private var cost = 0
    fun clear() { recent.clear(); cost = 0 }
    fun remove(key: WorkRef) { cost -= recent.remove(key)?.length ?: 0 }
    fun keepProjects(allowed: Set<String>) = recent.keys.filter { it.projectId !in allowed }.forEach(::remove)
    fun sync(project: String, rows: List<PcItem>) {
        val keys = recent.keys.filter { it.projectId == project }
        for (key in keys) {
            val row = rows.firstOrNull { it.id == key.sessionId }
            if (row == null || row.updatedAt != recent[key]?.updatedAt || row.running || row.awaitingInput) remove(key)
        }
    }
    fun store(project: String, row: PcItem, lines: List<PcLine>) {
        val key = WorkRef(project, row.id)
        remove(key)
        if (row.id.isEmpty() || row.running || row.awaitingInput || lines.isEmpty()) return
        val tail = lines.takeLast(48)
        if (tail.any { it.attachments.isNotEmpty() || it.files.isNotEmpty() }) return
        val count = tail.sumOf { it.text.length.toLong() }
        if (count > 65_536L) return
        cost += count.toInt()
        recent[key] = Snapshot(tail, row.updatedAt, count.toInt())
        while (recent.size > 5 || cost > 160_000) remove(recent.keys.first())
    }
    fun read(project: String, row: PcItem): List<PcLine>? {
        if (row.running || row.awaitingInput) return null
        return recent[WorkRef(project, row.id)]?.takeIf { it.updatedAt == row.updatedAt }?.rows
    }
}
