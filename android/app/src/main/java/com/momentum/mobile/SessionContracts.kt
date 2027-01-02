package com.momentum.mobile

import org.json.JSONArray
import org.json.JSONObject

// 原生界面和 Flutter 开发版共用的会话规则，不依赖视图。
internal data class PhoneContext(val percent: Double? = null, val used: Long? = null, val capacity: Long? = null)

// 仅由选择启用的客户端提供。没有附件、密钥、会话内容、Mlin 或访问权限字段。
internal data class SavedDraft(
    val ref: WorkRef, val text: String, val unconfirmed: Boolean,
    val model: String? = null, val provider: String? = null, val level: String? = null,
    val readOnly: Boolean = false,
)

internal interface DraftPersistence {
    suspend fun open(deviceId: String): List<SavedDraft>
    fun replace(draft: SavedDraft)
    fun retainProjects(ids: Set<String>)
    fun flush()
    suspend fun checkpoint(): Boolean
    fun erase()
}

internal data class HomeSession(val project: PcItem, val session: PcItem)
internal data class HomeOverview(val waiting: List<HomeSession>, val running: List<HomeSession>, val recent: List<HomeSession>)

// Running/idle is all the desktop protocol guarantees. Never imply idle == completed.
internal fun homeOverview(items: List<HomeSession>): HomeOverview {
    val sorted = items.filter { it.session.id.isNotBlank() }.sortedByDescending { it.session.updatedAt }
    return HomeOverview(sorted.filter { it.session.awaitingInput },
        sorted.filter { it.session.running && !it.session.awaitingInput },
        sorted.filter { !it.session.running && !it.session.awaitingInput && it.session.updatedAt > 0L })
}

private val desktopThinkingOrder = listOf("low", "medium", "high", "xhigh", "max")
internal fun selectableThinking(available: List<String>?): List<String> =
    desktopThinkingOrder.filter { it in available.orEmpty() }
internal fun thinkingLabel(level: String?): String = when (level) {
    "off" -> "关闭"; "minimal" -> "极低"; "low" -> "低"; "medium" -> "中"; "high" -> "高"
    "xhigh" -> "极高"; "max" -> "最高"; null -> "未确认"; else -> level
}

internal fun validSessionName(title: String): Boolean = title.trim().length in 1..200

internal data class TaskChoice(val value: String, val label: String)
internal data class TaskQuestion(val id: String, val title: String, val options: List<TaskChoice>,
    val multiple: Boolean = false, val depends: Map<String,String> = emptyMap())
internal data class TaskQuestions(val request: String, val session: String, val custom: Boolean,
    val questions: List<TaskQuestion>) {
    // 只让前面仍然可见的答案解锁后续问题，切换前置选择时隐藏项不参与提交。
    fun visible(choices: Map<String,List<String>>): List<TaskQuestion> {
        val accepted = mutableMapOf<String,List<String>>()
        return questions.filter { q ->
            val included = q.depends.all { (k,v) -> v in accepted[k].orEmpty() }
            if (included) accepted[q.id] = choices[q.id].orEmpty()
            included
        }
    }
    fun answers(choices: Map<String,List<String>>): List<Pair<String, List<String>>>? {
        val required = visible(choices)
        if (required.isEmpty()) return null
        return required.map { q ->
            val items = choices[q.id].orEmpty().filter { it.isNotBlank() }.distinct()
            if (items.isEmpty() || items.size > (if (q.multiple) 20 else 1) ||
                items.any { value -> value.length > 5000 || (!custom && q.options.none { it.value == value }) }) return null
            q.id to items
        }
    }
}

private fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else
    (0 until length()).mapNotNull { optJSONObject(it) }

internal fun pendingQuestion(data: JSONObject, sessionId: String): TaskQuestions? {
    val pending = data.optJSONArray("pendingAsks").objects()
        .firstOrNull { it.optString("sessionId") == sessionId && it.optString("requestId").isNotBlank() } ?: return null
    val questions = pending.optJSONArray("questions").objects().mapNotNull { q ->
        val id = q.optString("id")
        val title = q.optString("question")
        if (id.isBlank() || title.isBlank()) return@mapNotNull null
        val depends = q.optJSONObject("depends_on")
        val criteria = depends?.keys()?.asSequence()?.associateWith { depends.getString(it) }.orEmpty()
        val choices = q.optJSONArray("options").objects().map { TaskChoice(it.optString("value"), it.optString("label")) }
            .filter { it.value.isNotBlank() && it.label.isNotBlank() }
        TaskQuestion(id, title, choices, q.optBoolean("multi_select"), criteria)
    }
    if (questions.isEmpty()) return null
    return TaskQuestions(pending.getString("requestId"), sessionId, pending.optBoolean("allowCustom"), questions)
}
