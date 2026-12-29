package com.momentum.mobile

import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat

/** 仅在用户打开任务动态并开始跨设备会话时维持消息传输。复用现有连接，不建立第二条流。 */
class TaskMessageService : Service() {
    companion object {
        private var pending: Notification? = null
        private var active: TaskMessageService? = null
        internal val running get() = active != null || pending != null

        // 只由前台页面触发。系统限制后台执行时仍可使用普通通知。
        internal fun begin(context: Context, notification: Notification) {
            if (active != null) return
            val starting = pending != null
            pending = notification
            if (starting) return
            try {
                ContextCompat.startForegroundService(context, Intent(context, TaskMessageService::class.java))
            } catch (e: RuntimeException) {
                pending = null
                if (BuildConfig.DEBUG) android.util.Log.w("MomentumTasks", "start denied: " + e.javaClass.simpleName)
            }
        }
        internal fun finish(context: Context) {
            val service = active
            if (!running) return
            pending = null
            active = null
            service?.stopForeground(STOP_FOREGROUND_REMOVE)
            context.stopService(Intent(context, TaskMessageService::class.java))
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notice = pending
        pending = null
        if (notice == null) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        try {
            if (Build.VERSION.SDK_INT >= 34)
                startForeground(NOTICE_ID, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
            else startForeground(NOTICE_ID, notice)
            active = this
            if (BuildConfig.DEBUG) android.util.Log.i("MomentumTasks","remote conversation active")
        } catch (e: RuntimeException) {
            if (BuildConfig.DEBUG) android.util.Log.w("MomentumTasks", "promotion denied: " + e.javaClass.simpleName)
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (active === this) active = null
        super.onDestroy()
    }
    override fun onBind(intent: Intent?): IBinder? = null
}
