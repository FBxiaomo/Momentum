package com.momentum.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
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

    fun start(context: Context): Boolean {
        val app = context.applicationContext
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
        if (!post(app, manager, tag, complete = false)) return false
        activeTag = tag
        val end = Runnable {
            finish = null
            post(app, manager, tag, complete = true)
        }
        finish = end
        handler.postDelayed(end, DURATION_MS)
        return true
    }

    fun dismiss(context: Context, intent: Intent) {
        val tag = intent.getStringExtra(EXTRA_RUN) ?: return
        if (tag == activeTag) {
            finish?.let(handler::removeCallbacks)
            finish = null
            activeTag = null
        }
        NotificationManagerCompat.from(context).cancel(tag, NOTIFICATION_ID)
    }

    @SuppressLint("MissingPermission")
    private fun post(context: Context, manager: NotificationManagerCompat, tag: String, complete: Boolean): Boolean {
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

        if (!complete) {
            builder.setProgress(0, 0, true)
                .addAction(0, "关闭演示", dismiss)
            if (Build.VERSION.SDK_INT >= 36 && manager.canPostPromotedNotifications()) {
                builder.setRequestPromotedOngoing(true).setShortCriticalText("进行中")
            }
        }
        return try {
            manager.notify(tag, NOTIFICATION_ID, builder.build())
            true
        } catch (_: SecurityException) {
            false
        }
    }
}

class DismissTaskPreviewReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        TaskLivePreview.dismiss(context, intent)
    }
}
