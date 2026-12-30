package com.momentum.mobile

internal data class WorkRef(val projectId: String, val sessionId: String)
internal enum class WorkPhase { Running, Waiting, Ended, Failed, Reconnecting, Interrupted }
internal data class TaskNotice(val route: WorkRef, val phase: WorkPhase, val active: Int, val waiting: Int) {
    val ongoing get() = phase == WorkPhase.Running || phase == WorkPhase.Reconnecting
    fun interrupted(recover: Boolean, serviceRunning: Boolean): TaskNotice = when (phase) {
        WorkPhase.Running -> copy(phase = if (recover && serviceRunning) WorkPhase.Reconnecting else WorkPhase.Interrupted)
        else -> this
    }
    val headline get() = when (phase) {
        WorkPhase.Running -> if (active == 1) "任务进行中" else "${active} 项任务进行中"
        WorkPhase.Waiting -> if (waiting == 1) "有任务等待你确认" else "${waiting} 项任务等待你确认"
        WorkPhase.Ended -> "本轮任务已结束"
        WorkPhase.Failed -> "任务执行出错"
        WorkPhase.Reconnecting -> "正在恢复电脑连接"
        WorkPhase.Interrupted -> "电脑连接中断"
    }
    val description get() = when (phase) {
        WorkPhase.Reconnecting -> "重新连接后会同步任务状态"
        WorkPhase.Interrupted -> "打开 Momentum 后可继续同步"
        WorkPhase.Waiting -> "打开会话，查看需要回答的问题"
        WorkPhase.Running -> "轻触查看实时回复"
        else -> "轻触回到会话查看结果"
    }
}

/** 只保留标识和状态。摘要缺行是归档或已不可见，不把丢失当作成功。 */
internal class TaskLedger {
    private val active = linkedMapOf<WorkRef, WorkPhase>()
    private val muted = mutableSetOf<WorkRef>()
    private val errors = mutableSetOf<WorkRef>()
    private var lastEnd: TaskNotice? = null
    private var preferred: WorkRef? = null
    val projectIds get() = active.keys.mapTo(linkedSetOf()) { it.projectId }
    fun clear() {
        active.clear()
        muted.clear()
        errors.clear()
        preferred = null
        lastEnd = null
    }
    fun dismiss() {
        muted.addAll(active.keys)
        lastEnd = null
    }
    fun forgetProject(id: String) {
        active.keys.filter { it.projectId == id }.forEach { remove(it) }
        if (lastEnd?.route?.projectId == id) lastEnd = null
    }
    private fun remove(key: WorkRef) {
        active.remove(key)
        muted.remove(key)
        errors.remove(key)
        if (preferred == key) preferred = null
    }
    fun reportError(key: WorkRef) {
        if (key in active) errors.add(key)
    }
    fun refresh(projectId: String, rows: List<PcItem>) {
        val present = rows.mapTo(hashSetOf()) { it.id }
        active.keys.filter { it.projectId == projectId && it.sessionId !in present }.forEach { remove(it) }
        if (lastEnd?.route?.let { it.projectId == projectId && it.sessionId !in present } == true) lastEnd = null
        rows.forEach { update(projectId, it) }
    }
    fun update(projectId: String, row: PcItem, select: Boolean = false) {
        if (row.id.isBlank() || projectId.isBlank()) return
        val key = WorkRef(projectId, row.id)
        if (row.running || row.awaitingInput) {
            active[key] = if (row.awaitingInput) WorkPhase.Waiting else WorkPhase.Running
            if (select) preferred = key
            lastEnd = null
        } else if (key in active) {
            if (key !in muted) {
                lastEnd = TaskNotice(key, if (key in errors) WorkPhase.Failed else WorkPhase.Ended, 0, 0)
            }
            remove(key)
        }
    }
    fun current(): TaskNotice? {
        val tracked = active.filterKeys { it !in muted }
        if (tracked.isEmpty()) return lastEnd
        val waiting = tracked.filterValues { it == WorkPhase.Waiting }
        val choices = waiting.ifEmpty { tracked }
        val key = preferred?.takeIf { it in choices } ?: choices.keys.first()
        return TaskNotice(key, choices.getValue(key), tracked.size, waiting.size)
    }
}
