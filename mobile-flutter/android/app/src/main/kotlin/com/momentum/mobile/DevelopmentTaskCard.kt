package com.momentum.mobile

import android.app.PendingIntent
import android.os.Build
import android.os.SystemClock
import androidx.core.app.NotificationCompat

/** 使用系统支持的通知样式。显示跟踪时长，不把它当成任务总耗时。 */
internal object DevelopmentTaskCard : TaskNoticePresentation {
    override fun apply(
        builder: NotificationCompat.Builder,
        value: TaskNotice,
        open: PendingIntent,
        dismiss: PendingIntent,
        trackedSince: Long,
        steps: TaskStepPreview?
    ) {
        val running = (value.active - value.waiting).coerceAtLeast(0)
        val counts = buildList {
            if (running > 0) add("$running 项执行中")
            if (value.waiting > 0) add("${value.waiting} 项待确认")
        }.joinToString(" · ")
        val summary = when {
            steps == null -> "回复实时同步"
            else -> listOfNotNull(steps.current?.detail, "${steps.count} 步",
                if (steps.failures > 0) "${steps.failures} 步失败" else null).joinToString(" · ")
        }
        val (title, detail) = when (value.phase) {
            WorkPhase.Running -> "电脑正在处理" to "$counts · $summary"
            WorkPhase.Waiting -> "需要你确认" to "$counts · 打开会话继续"
            WorkPhase.Reconnecting -> "正在重连电脑" to "上次同步有 ${value.active} 项任务"
            WorkPhase.Interrupted -> "与电脑的连接已断开" to "任务可能仍在运行，打开会话核对"
            WorkPhase.Ended -> "本轮任务已结束" to "回到会话查看最新回复"
            WorkPhase.Failed -> "任务遇到问题" to "打开会话查看执行记录"
        }
        val accent = when (value.phase) {
            WorkPhase.Failed, WorkPhase.Interrupted -> 0xffb44750.toInt()
            WorkPhase.Waiting, WorkPhase.Reconnecting -> 0xffa46116.toInt()
            WorkPhase.Ended -> 0xff21856a.toInt()
            WorkPhase.Running -> 0xff7054d2.toInt()
        }
        builder.setColor(accent)
            .setContentTitle(title)
            .setContentText(detail)
            .setCategory(if (value.ongoing) NotificationCompat.CATEGORY_PROGRESS else NotificationCompat.CATEGORY_STATUS)
        // Total work is unknown. Android 16 gets an indeterminate indicator, never a made-up percentage.
        if (Build.VERSION.SDK_INT >= 36 && value.phase == WorkPhase.Running) {
            builder.setStyle(NotificationCompat.ProgressStyle().setProgressIndeterminate(true))
        } else {
            builder.setStyle(NotificationCompat.BigTextStyle().bigText(detail))
        }
        if (value.ongoing) {
            // 由系统计时，应用无需每秒唤醒，也不会虚构完成百分比。
            val elapsed = (SystemClock.elapsedRealtime() - trackedSince).coerceAtLeast(0)
            builder.setWhen(System.currentTimeMillis() - elapsed)
                .setShowWhen(true)
                .setUsesChronometer(true)
                .setSubText("已跟踪")
                .addAction(0, "查看会话", open)
                .addAction(0, "停止提醒", dismiss)
        } else {
            builder.addAction(0, if (value.phase == WorkPhase.Waiting) "去确认" else "查看会话", open)
        }
    }
}
