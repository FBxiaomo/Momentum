package com.momentum.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import androidx.compose.runtime.*
import androidx.core.content.edit
import androidx.core.net.toUri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.util.UUID
import kotlinx.coroutines.*

private const val CHANNEL = "remote_tasks"
internal const val NOTICE_ID = 411
private const val ACTION_NOTICE_ID = 412
private const val PREFS = "task_dynamics"
private const val TOKEN = "noticeToken"
private const val DISMISS = "dismissed"
internal const val TASK_OPEN = "com.momentum.mobile.OPEN_REMOTE_TASK"

/** 客户端可替换通知的文字与系统操作。通知票据、有效期与清理仍由同一处管理。 */
internal data class TaskStepPreview(val count: Int, val failures: Int, val current: ExecutionKind?)

internal fun interface TaskNoticePresentation {
    fun apply(builder: NotificationCompat.Builder, value: TaskNotice, open: PendingIntent,
              dismiss: PendingIntent, trackedSince: Long, steps: TaskStepPreview?)
}

internal class TaskNotifications(private val app: Context, private val scope: CoroutineScope) {
    var presentation: TaskNoticePresentation? = null
    private var preview: Pair<WorkRef, TaskStepPreview>? = null
    private var refreshSteps: Job? = null

    fun checkAccess() {
        if (presentation != null && enabled && !canNotify()) {
            enable(false)
            status = "系统通知已关闭，点开关查看设置"
        }
    }

    // Never pass a step ID, command, file name, message, or tool result to the presenter.
    fun progress(ref: WorkRef, summary: ExecutionSummary?) {
        if (presentation == null || !enabled || shown?.route != ref || shown?.phase != WorkPhase.Running) return
        val next = summary?.takeIf { it.activeForCard() }?.let {
            ref to TaskStepPreview(it.count, it.failures, it.current)
        }
        if (next == preview) return
        preview = next
        if (refreshSteps?.isActive == true) return
        refreshSteps = scope.launch {
            delay((1_100L - (SystemClock.elapsedRealtime() - lastPost)).coerceAtLeast(1L))
            val current = shown ?: return@launch
            if (current.route == ref && current.phase == WorkPhase.Running) present(current, force = true)
        }
    }

    private fun ExecutionSummary.activeForCard() = phase == ExecutionPhase.Running && count > 0
    private var trackedSince = 0L
    private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val manager = NotificationManagerCompat.from(app)
    private val system = app.getSystemService(NotificationManager::class.java)
    private val business = app.getString(R.string.xiaomi_task_business)
    private val ledger = TaskLedger()
    private var protocol = 0
    private var shown: TaskNotice? = null
    private var lastPost = 0L
    private var device = ""
    private var promotionCheck: Job? = null
    private var reconnectExpiry: Job? = null
    private var visible = false
    private val listener = SharedPreferences.OnSharedPreferenceChangeListener { state, key ->
        if (key == DISMISS && state.getString(DISMISS, null) == state.getString(TOKEN, null)) {
            ledger.dismiss()
            hide()
        }
    }
    var enabled by mutableStateOf(prefs.getBoolean("enabled", false))
        private set
    var status by mutableStateOf(if (enabled) "有任务时通知你" else "跟踪运行进度和待确认事项")
        private set
    val watchedProjects get() = ledger.projectIds

    init {
        if (Build.VERSION.SDK_INT >= 26 && system?.getNotificationChannel("task_preview") != null)
            system.deleteNotificationChannel("task_preview")
        prefs.registerOnSharedPreferenceChangeListener(listener)
        if (enabled) prepareChannel()
    }
    fun bind(id: String?) {
        device = id.orEmpty()
        if (prefs.getString("device", device) != device) reset()
    }
    fun setVisible(value: Boolean) {
        visible = value
        if (visible && enabled && shown?.phase == WorkPhase.Running && !TaskMessageService.running) {
            lastPost = -45_000L
            present(shown)
        }
    }
    fun prepareChannel(): Boolean {
        if (Build.VERSION.SDK_INT >= 26) {
            val channel = NotificationChannel(CHANNEL, "任务动态", NotificationManager.IMPORTANCE_DEFAULT)
            channel.setSound(null, null)
            channel.description = "显示任务进度和待确认状态，不显示会话正文。"
            system?.createNotificationChannel(channel)
        }
        if (business.isNotBlank()) scope.launch {
            protocol = withContext(Dispatchers.IO) { XiaomiFocus.allowedProtocol(app, business) }
        }
        return canNotify()
    }

    private fun canNotify(): Boolean = (Build.VERSION.SDK_INT < 33 ||
        app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
        manager.areNotificationsEnabled() && (Build.VERSION.SDK_INT < 26 ||
        system?.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)

    fun enable(value: Boolean): Boolean {
        if (value && !prepareChannel()) return false
        enabled = value
        prefs.edit { putBoolean("enabled", value) }
        if (!value) reset()
        else status = "有任务时通知你"
        return true
    }
    fun reset() {
        ledger.clear()
        hide()
    }
    fun close() {
        prefs.unregisterOnSharedPreferenceChangeListener(listener)
        reset()
    }
    private fun hide() {
        preview = null
        refreshSteps?.cancel()
        refreshSteps = null
        reconnectExpiry?.cancel()
        reconnectExpiry = null
        promotionCheck?.cancel()
        TaskMessageService.finish(app)
        shown = null
        trackedSince = 0L
        manager.cancel(NOTICE_ID)
        manager.cancel(ACTION_NOTICE_ID)
        prefs.edit { remove(TOKEN).remove("device").remove("project").remove("session") }
        status = if (enabled) "有任务时通知你" else "跟踪运行进度和待确认事项"
    }

    // 导出 Activity 只接受随机票据，从本机私有记录解析目标。切换设备后旧通知不能复用。
    fun resolve(token: String?): WorkRef? {
        if (!enabled || device.isEmpty() || token.isNullOrEmpty() || token != prefs.getString(TOKEN, null) ||
            device != prefs.getString("device", null) || token == prefs.getString(DISMISS, null)) return null
        return WorkRef(prefs.getString("project", null) ?: return null, prefs.getString("session", null) ?: return null)
    }
    fun refresh(project: String, rows: List<PcItem>) {
        if (!enabled) return
        ledger.refresh(project, rows)
        present(ledger.current())
    }
    fun update(project: String, item: PcItem, select: Boolean = false) {
        if (!enabled) return
        ledger.update(project, item, select)
        present(ledger.current())
    }
    fun error(route: WorkRef) = ledger.reportError(route)
    fun keepProjects(ids: Set<String>) {
        if (!enabled) return
        val inaccessible = ledger.projectIds - ids
        inaccessible.forEach { ledger.forgetProject(it) }
        if (shown?.route?.projectId?.let { it !in ids } == true) hide()
    }
    fun interrupted(recover: Boolean = true) {
        val current = ledger.current() ?: return
        if (!current.ongoing) return
        // 只有真实任务已启动的用户授权前台服务可短暂保持重试。失败握手不延长宽限。
        val notice = current.interrupted(recover, TaskMessageService.running)
        present(notice)
        if (shown?.phase == WorkPhase.Reconnecting && reconnectExpiry == null) {
            reconnectExpiry = scope.launch {
                delay(45_000L)
                reconnectExpiry = null
                shown?.takeIf { it.phase == WorkPhase.Reconnecting }?.let {
                    present(it.copy(phase = WorkPhase.Interrupted))
                }
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun present(value: TaskNotice?, force: Boolean = false) {
        if (!enabled || device.isBlank()) return
        if (value == null) {
            if (shown != null) hide()
            return
        }
        if (value.phase != WorkPhase.Reconnecting) {
            reconnectExpiry?.cancel()
            reconnectExpiry = null
        }
        val now = SystemClock.elapsedRealtime()
        // 只有新观测才续期。连接或进程消失时旧的进行中通知会自行退出。
        if (!force && shown == value && (!value.ongoing || now - lastPost < 45_000)) return
        if (value.route != shown?.route || value.phase != WorkPhase.Running) {
            preview = null
            refreshSteps?.cancel()
            refreshSteps = null
        }
        if (!canNotify()) {
            hide()
            status = "通知未开启，请检查系统设置"
            return
        }
        val token = if (shown?.route == value.route) prefs.getString(TOKEN, null) else null
        val ticket = token ?: UUID.randomUUID().toString()
        if (token == null) {
            prefs.edit {
                putString(TOKEN, ticket)
                putString("device", device)
                putString("project", value.route.projectId)
                putString("session", value.route.sessionId)
            }
        }
        val open = PendingIntent.getActivity(app, 0, Intent(app, MainActivity::class.java)
            .setAction(TASK_OPEN).setData(("momentum-task://open/" + ticket).toUri())
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val dismiss = PendingIntent.getBroadcast(app, 0, Intent(app, DismissTaskReceiver::class.java)
            .setAction("com.momentum.mobile.DISMISS_TASK." + ticket).putExtra(TOKEN, ticket), PendingIntent.FLAG_IMMUTABLE)
        val builder = NotificationCompat.Builder(app, CHANNEL).setSmallIcon(R.drawable.ic_mai)
            .setContentTitle(value.headline).setContentText(value.description)
            .setContentIntent(open).setDeleteIntent(dismiss).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true).setShowWhen(false).setOngoing(value.ongoing)
            .setAutoCancel(!value.ongoing).setTimeoutAfter(if (value.ongoing) 120_000L else 600_000L)
        if (shown?.route != value.route || shown?.ongoing != true || trackedSince == 0L) {
            trackedSince = now
        }
        val style = presentation
        if (style != null) style.apply(builder, value, open, dismiss, trackedSince,
            preview?.takeIf { it.first == value.route }?.second)
        else if (value.ongoing) builder.setProgress(0, 0, true).addAction(0, "不再跟踪", dismiss)
        if (value.ongoing) builder.setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        val waiting = style != null && value.phase == WorkPhase.Waiting
        val promoted = (value.ongoing || waiting) && Build.VERSION.SDK_INT >= 36 &&
            runCatching { manager.canPostPromotedNotifications() }.getOrDefault(false)
        val surface = if (waiting && promoted) TaskSurface.LIVE else
            taskSurface(value.phase == WorkPhase.Running, Build.VERSION.SDK_INT, promoted, protocol, business, protocol >= 2)
        val standard = builder.build()
        // 系统异步摘除前台服务的通知标记。用不同 ID 交接普通通知，
        // 避免旧的“进行中”覆盖已到达的待答或结束状态。
        val noticeId = if (value.ongoing) NOTICE_ID else ACTION_NOTICE_ID
        if (!value.ongoing) {
            TaskMessageService.finish(app)
            manager.cancel(NOTICE_ID)
        } else manager.cancel(ACTION_NOTICE_ID)
        var posted = standard
        val used = try {
            val rich = when (surface) {
                TaskSurface.STANDARD -> standard
                TaskSurface.LIVE -> builder.setOngoing(true).setRequestPromotedOngoing(true)
                    .setShortCriticalText(if (waiting) "待确认" else "运行中").build()
                else -> standard.clone().also {
                    XiaomiFocus.attach(app, it, business, surface == TaskSurface.ISLAND, value.active)
                }
            }
            manager.notify(noticeId, rich)
            posted = rich
            surface
        } catch (_: RuntimeException) {
            if (surface == TaskSurface.STANDARD || runCatching { manager.notify(noticeId, standard) }.isFailure) {
                hide()
                status = "系统暂时无法显示通知"
                return
            }
            TaskSurface.STANDARD
        }
        if (value.phase == WorkPhase.Running && visible) TaskMessageService.begin(app, posted)
        if (BuildConfig.DEBUG) android.util.Log.i("MomentumTasks", "phase=${value.phase} active=${value.active} visible=$visible")
        shown = value
        lastPost = now
        promotionCheck?.cancel()
        status = when (used) {
            TaskSurface.ISLAND -> "已请求小米超级岛 · " + value.headline
            TaskSurface.FOCUS -> "已请求焦点通知 · " + value.headline
            else -> value.headline
        }
        if (Build.VERSION.SDK_INT >= 36 && used == TaskSurface.LIVE) {
            promotionCheck = scope.launch {
                delay(450)
                val actual = runCatching { system?.activeNotifications?.find { it.id == NOTICE_ID }?.notification?.flags }.getOrNull()
                if (shown == value && actual != null && actual and Notification.FLAG_PROMOTED_ONGOING != 0)
                    status = "实时通知 · " + value.headline
            }
        }
    }
}

class DismissTaskReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val ticket = intent.getStringExtra(TOKEN) ?: return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (ticket != prefs.getString(TOKEN, null)) return
        prefs.edit { putString(DISMISS, ticket) }
        TaskMessageService.finish(context)
        NotificationManagerCompat.from(context).apply {
            cancel(NOTICE_ID)
            cancel(ACTION_NOTICE_ID)
        }
    }
}
