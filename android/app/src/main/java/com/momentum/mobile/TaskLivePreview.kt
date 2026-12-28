package com.momentum.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Notification
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.util.UUID
import android.os.SystemClock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import androidx.compose.runtime.mutableStateOf

internal object TaskLivePreview {
    const val PROJECT = "Momentum"
    const val OPEN_ACTION = "com.momentum.mobile.OPEN_TASK_PREVIEW"
    const val CHANNEL = "task_preview"
    private const val NOTIFICATION_ID = 410
    private const val DURATION_MS = 25_000L
    private const val EXTRA_RUN = "preview_run"

    private val handler = Handler(Looper.getMainLooper())
    private var activeTag: String? = null
    private var finish: Runnable? = null

    val status = mutableStateOf("在系统通知中查看示例任务")

    suspend fun start(context: Context): Boolean {
        val app = context.applicationContext
        val business = app.getString(R.string.xiaomi_task_business)
        val protocol = withTimeoutOrNull(1200) {
            withContext(Dispatchers.IO) { XiaomiFocus.allowedProtocol(app, business) }
        } ?: 0
        val manager = NotificationManagerCompat.from(app)
        if (Build.VERSION.SDK_INT >= 26) {
            val system = app.getSystemService(NotificationManager::class.java) ?: return false
            val channel = NotificationChannel(CHANNEL, "任务动态演示", NotificationManager.IMPORTANCE_DEFAULT)
            channel.setSound(null, null)
            system.createNotificationChannel(channel)
            if (system.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) {
                return false
            }
        }
        if (!manager.areNotificationsEnabled()) return false

        finish?.let(handler::removeCallbacks)
        finish = null
        activeTag?.let { manager.cancel(it, NOTIFICATION_ID) }
        activeTag = null
        val tag = UUID.randomUUID().toString()
        val started = SystemClock.elapsedRealtime()
        if (!post(app, manager, tag, 0, protocol, business)) return false
        activeTag = tag
        val tick = object : Runnable {
            override fun run() {
                if (activeTag != tag) return
                val elapsed = SystemClock.elapsedRealtime() - started
                val percent = (elapsed * 100 / DURATION_MS).coerceIn(0, 100).toInt()
                if (!post(app, manager, tag, percent, protocol, business)) {
                    manager.cancel(tag, NOTIFICATION_ID)
                    status.value = "通知不可用，已停止演示"
                    finish = null
                } else if (percent < 100) {
                    handler.postDelayed(this, minOf(2500L, DURATION_MS - elapsed))
                } else finish = null
            }
        }
        finish = tick
        handler.postDelayed(tick, 2500L)
        return true
    }

    fun dismiss(context: Context, intent: Intent) {
        val tag = intent.getStringExtra(EXTRA_RUN) ?: return
        if (tag == activeTag) {
            status.value = "已关闭演示"
            finish?.let(handler::removeCallbacks)
            finish = null
            activeTag = null
        }
        NotificationManagerCompat.from(context).cancel(tag, NOTIFICATION_ID)
    }

    @SuppressLint("MissingPermission")
    private fun post(context: Context, manager: NotificationManagerCompat, tag: String,
                     percent: Int, protocol: Int, business: String): Boolean {
        val complete = percent == 100
        if (!manager.areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) return false

        val open = PendingIntent.getActivity(context, 0,
            Intent(context, MainActivity::class.java).setAction(OPEN_ACTION)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE
        )
        val dismiss = PendingIntent.getBroadcast(context, 0,
            Intent(context, DismissTaskPreviewReceiver::class.java)
                .setAction("com.momentum.mobile.DISMISS_TASK_PREVIEW.$tag")
                .putExtra(EXTRA_RUN, tag),
            PendingIntent.FLAG_IMMUTABLE
        )
        val builder = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_mai)
            .setContentTitle("Momentum · 任务动态演示")
            .setContentText(if (complete) "示例任务已完成" else "示例任务进行中")
            .setContentIntent(open)
            .setDeleteIntent(dismiss)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(!complete)
            .setAutoCancel(complete)
            .setTimeoutAfter(if (complete) 60_000L else DURATION_MS + 5_000L)

        val promoted = !complete && Build.VERSION.SDK_INT >= 36 &&
            runCatching { manager.canPostPromotedNotifications() }.getOrDefault(false)
        val surface = taskSurface(!complete, Build.VERSION.SDK_INT, promoted, protocol, business, protocol >= 2)
        if (!complete) {
            builder.setProgress(100, percent, false)
                .addAction(0, "关闭演示", dismiss)
        }
        val standard = builder.build()
        return try {
            val rich = when (surface) {
                TaskSurface.STANDARD -> standard
                TaskSurface.LIVE -> builder.setRequestPromotedOngoing(true)
                    .setShortCriticalText("$percent%").build().also {
                        if (Build.VERSION.SDK_INT >= 36 && percent == 0) {
                            android.util.Log.i("TaskSurface", "eligible=${it.hasPromotableCharacteristics()}")
                        }
                    }
                else -> standard.clone().also {
                    XiaomiFocus.attach(context, it, business, surface == TaskSurface.ISLAND, percent)
                }
            }
            manager.notify(tag, NOTIFICATION_ID, rich)
            status.value = when {
                complete -> "示例任务已完成"
                surface == TaskSurface.ISLAND -> "已请求小米超级岛 · $percent%"
                surface == TaskSurface.FOCUS -> "已请求焦点通知 · $percent%"
                else -> "系统通知 · $percent%"
            }
            if (Build.VERSION.SDK_INT >= 36 && surface == TaskSurface.LIVE) {
                handler.postDelayed({
                    if (activeTag == tag && finish != null) {
                        val live = runCatching {
                            context.getSystemService(NotificationManager::class.java)?.activeNotifications
                                ?.firstOrNull { it.tag == tag && it.id == NOTIFICATION_ID }
                                ?.notification?.flags?.and(Notification.FLAG_PROMOTED_ONGOING)
                        }.getOrNull()
                        if (percent == 0) android.util.Log.i("TaskSurface", "promotionFlag=$live")
                        if (live != null && live != 0) status.value = "实时通知 · $percent%"
                    }
                }, 400)
            }
            if (percent == 0) android.util.Log.i("TaskSurface", "requested=$surface")
            true
        } catch (_: RuntimeException) {
            if (surface == TaskSurface.STANDARD) return false
            runCatching { manager.notify(tag, NOTIFICATION_ID, standard) }
                .onSuccess { status.value = "系统通知 · $percent%" }.isSuccess
        }
    }
}

class DismissTaskPreviewReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        TaskLivePreview.dismiss(context, intent)
    }
}
