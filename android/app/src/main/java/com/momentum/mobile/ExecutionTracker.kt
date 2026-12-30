package com.momentum.mobile

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONObject

/** 这里只保留公开的操作类别与结果。工具参数、命令文本及输出不进入显示模型。 */
enum class ExecutionKind(val wire: String, val label: String, val detail: String) {
    Command("command", "命令", "运行命令"),
    Read("read", "读取", "读取文件"),
    Edit("edit", "修改", "写入或编辑文件"),
    Search("search", "检索", "检索项目"),
    Web("web", "联网", "查询网页"),
    Delegate("delegate", "委派", "委派子任务"),
    Image("image", "图像", "处理图像"),
    Ask("ask", "确认", "请求确认"),
    Script("script", "脚本", "运行脚本"),
    Tool("tool", "工具", "调用工具");

    fun countText(count: Int) = "$label $count " + if (this == Command) "条" else "次"
}

enum class ExecutionPhase(val wire: String, val label: String) {
    Running("running", "执行中"),
    Waiting("waiting", "等待确认"),
    Done("done", "执行记录"),
    Failed("failed", "执行失败"),
    Stopped("stopped", "已停止");

    val active get() = this == Running || this == Waiting
}

enum class ExecutionState(val wire: String, val label: String) {
    Running("running", "进行中"),
    Done("done", "已结束"),
    Failed("failed", "失败"),
    Unconfirmed("unconfirmed", "未确认")
}

data class ExecutionStep(
    val id: String,
    val kind: ExecutionKind,
    val state: ExecutionState,
    val durationMs: Long? = null
)

data class ExecutionSummary(
    val phase: ExecutionPhase,
    val steps: List<ExecutionStep>,
    val earlier: Map<ExecutionKind, Int> = emptyMap(),
    val earlierFailures: Int = 0,
    val earlierUnconfirmed: Int = 0
) {
    val counts: List<Pair<ExecutionKind, Int>> = ExecutionKind.entries.mapNotNull { kind ->
        val n = (earlier[kind] ?: 0) + steps.count { it.kind == kind }
        if (n > 0) kind to n else null
    }
    val count: Int = steps.size + earlier.values.sum()
    val failures: Int = earlierFailures + steps.count { it.state == ExecutionState.Failed }
    val unconfirmed: Int = earlierUnconfirmed + steps.count { it.state == ExecutionState.Unconfirmed }
    val current: ExecutionKind? = steps.lastOrNull { it.state == ExecutionState.Running }?.kind
        .takeIf { phase == ExecutionPhase.Running }
}

private fun mergeSteps(base: List<ExecutionStep>, incoming: List<ExecutionStep>): List<ExecutionStep> {
    val items = base.associateByTo(linkedMapOf()) { it.id }
    for (next in incoming) {
        val previous = items[next.id]
        if (previous == null) { items[next.id] = next; continue }
        // 同一调用会收到 start、done 和 result。失败结果优先，晚到的 start 不能复活已完成项。
        if (previous.state == ExecutionState.Failed || next.state == ExecutionState.Unconfirmed ||
            previous.state == ExecutionState.Done && next.state == ExecutionState.Running) continue
        items[next.id] = next.copy(
            kind = if (next.kind == ExecutionKind.Tool) previous.kind else next.kind,
            durationMs = next.durationMs ?: previous.durationMs
        )
    }
    return items.values.toList()
}

internal fun executionSummary(host: JSONObject): ExecutionSummary? {
    val data = host.optJSONObject("execution") ?: return null
    val phase = ExecutionPhase.entries.find { it.wire == data.optString("phase") } ?: return null
    val rows = data.optJSONArray("steps") ?: return null
    val steps = buildList {
        for (i in 0 until rows.length()) {
            val entry = rows.optJSONObject(i) ?: continue
            val id = entry.opt("id") as? String ?: continue
            if (id.isBlank()) continue
            val kind = ExecutionKind.entries.find { it.wire == entry.optString("kind") } ?: ExecutionKind.Tool
            val state = ExecutionState.entries.find { it.wire == entry.optString("state") } ?: ExecutionState.Unconfirmed
            add(ExecutionStep(id, kind, state, entry.optLong("durationMs", -1).takeIf { it >= 0 }))
        }
    }
    if (steps.isEmpty() && phase != ExecutionPhase.Failed && phase != ExecutionPhase.Stopped) return null
    val prior = data.optJSONObject("earlier")
    val earlier = ExecutionKind.entries.mapNotNull { kind ->
        prior?.optInt(kind.wire)?.takeIf { it > 0 }?.let { kind to it }
    }.toMap()
    return ExecutionSummary(phase, mergeSteps(emptyList(), steps), earlier,
        data.optInt("earlierFailures").coerceAtLeast(0), data.optInt("earlierUnconfirmed").coerceAtLeast(0))
}

/** 与 DesktopState 的会话身份和 eventSequence 校验共用一条路径。快照替换，只有实时帧按调用 ID 合并。 */
internal class ExecutionTracker {
    var live by mutableStateOf<ExecutionSummary?>(null)
        private set

    fun clear() { live = null }
    fun restore(snapshot: JSONObject) { live = executionSummary(snapshot) }
    fun accept(frame: JSONObject) {
        val type = frame.optString("type")
        // 消息增量不读取进度，更不对每帧文字重新归组。
        if (type == "message") return
        apply(type, if (type == "execution") executionSummary(frame) else null, frame.optString("outcome"))
    }

    internal fun apply(type: String, change: ExecutionSummary? = null, outcome: String? = null) {
        val previous = live
        when (type) {
            "user_message" -> clear()
            "turn_start" -> if (previous != null && !previous.phase.active) clear()
            "waiting_user" -> if (previous != null) live = previous.copy(phase = ExecutionPhase.Waiting)
            "execution" -> if (change != null) {
                // 已结束轮次里迟到的结果只能修正同一调用，不能重新点亮运行指示。
                val sameTurn = previous != null && (previous.phase.active ||
                    change.steps.all { next -> previous.steps.any { it.id == next.id } })
                live = if (previous != null && sameTurn) {
                    val phase = if (previous.phase.active) change.phase else previous.phase
                    val items = if (phase.active) change.steps else change.steps.filterNot { it.state == ExecutionState.Running }
                    previous.copy(phase = phase, steps = mergeSteps(previous.steps, items))
                } else change.copy(steps = mergeSteps(emptyList(), change.steps))
            }
            "turn_end", "error" -> {
                val phase = when {
                    type == "error" || outcome == "failed" -> ExecutionPhase.Failed
                    outcome == "cancelled" -> ExecutionPhase.Stopped
                    else -> ExecutionPhase.Done
                }
                if (previous == null) {
                    if (phase != ExecutionPhase.Done) live = ExecutionSummary(phase, emptyList())
                    return
                }
                if (previous.phase == ExecutionPhase.Failed && phase == ExecutionPhase.Done) return
                live = previous.copy(phase = phase, steps = previous.steps.map {
                    if (it.state == ExecutionState.Running) it.copy(state = ExecutionState.Unconfirmed) else it
                })
            }
        }
    }
}
