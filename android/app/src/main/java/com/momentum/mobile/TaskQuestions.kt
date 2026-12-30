package com.momentum.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject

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

@Composable
internal fun QuestionCard(pc: DesktopState, ask: TaskQuestions, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    var choices by remember(ask.request) { mutableStateOf<Map<String,List<String>>>(emptyMap()) }
    val pending = ask.visible(choices)
    var step by remember(ask.request) { mutableIntStateOf(0) }
    val index = step.coerceAtMost(pending.lastIndex)
    val q = pending.getOrNull(index) ?: return
    val selected = choices[q.id].orEmpty()
    val editing = pc.online && !pc.busy && !pc.unavailable
    fun set(values: List<String>) {
        val proposed = choices + (q.id to values)
        val visible = ask.visible(proposed).mapTo(hashSetOf()) { it.id }
        choices = proposed.filterKeys { it in visible }
    }
    Surface(modifier.padding(horizontal = 14.dp), shape = MomShape.panel, color = colors.surface,
        border = BorderStroke(1.dp, colors.primary.copy(.26f))) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 9.dp)
            .verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                MomentumIcon(MomentumGlyph.Activity, null, Modifier.size(18.dp), colors.primary)
                Text("等待你的回答", fontWeight = FontWeight.Medium, color = colors.primary, modifier = Modifier.weight(1f))
                if (pending.size > 1) Text("${index+1} / ${pending.size}", style = MaterialTheme.typography.labelLarge)
            }
            Text(q.title + if (q.multiple) "（可多选）" else "", style = MaterialTheme.typography.bodyLarge)
            for (item in q.options) {
                val on = item.value in selected
                Surface(shape = MomShape.item, color = if (on) colors.primaryContainer else colors.surfaceVariant.copy(.45f)) {
                    Row(Modifier.fillMaxWidth().toggleable(on, enabled = editing,
                        role = if (q.multiple) Role.Checkbox else Role.RadioButton) {
                        set(when {
                            !q.multiple -> listOf(item.value)
                            on -> selected - item.value
                            else -> (selected + item.value).take(20)
                        })
                    }.heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(item.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                        if (on) MomentumIcon(MomentumGlyph.Check, null, Modifier.size(18.dp), colors.primary)
                    }
                }
            }
            if (ask.custom) {
                val fixed = selected.filter { v -> q.options.any { it.value == v } }
                var input by remember(ask.request, q.id) { mutableStateOf(selected.firstOrNull { it !in fixed }.orEmpty()) }
                LaunchedEffect(selected) { if (!q.multiple && fixed.isNotEmpty()) input = "" }
                OutlinedTextField(value = input, onValueChange = {
                    input = it.take(5000)
                    val value = input.trim()
                    set(if (value.isBlank()) fixed else if (q.multiple) (fixed + value).distinct().take(20) else listOf(value))
                }, enabled = editing, modifier = Modifier.fillMaxWidth(), maxLines = 3, shape = MomShape.item,
                    placeholder = { Text("其他回答") })
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                if (index == 0) TextButton(onClick = { pc.answer(ask, null) }, enabled = editing) { Text("跳过本次") }
                else TextButton(onClick = { step = index - 1 }) { Text("上一题") }
                Spacer(Modifier.weight(1f))
                val last = index == pending.lastIndex
                Button(enabled = editing && selected.isNotEmpty() && (!last || ask.answers(choices) != null),
                    onClick = { if (last) pc.answer(ask, choices) else step = index + 1 }) {
                    Text(if (last) "提交回答" else "下一题")
                }
            }
        }
    }
}
