package com.momentum.mobile

import android.app.Notification
import android.content.Context
import android.graphics.drawable.Icon
import androidx.core.net.toUri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import org.json.JSONObject

internal enum class TaskSurface { STANDARD, LIVE, FOCUS, ISLAND }

internal fun taskSurface(
    running: Boolean, sdk: Int, promotionAllowed: Boolean,
    protocol: Int, business: String, focusAllowed: Boolean
): TaskSurface = when {
    !running -> TaskSurface.STANDARD
    focusAllowed && business.isNotBlank() && protocol >= 3 -> TaskSurface.ISLAND
    focusAllowed && business.isNotBlank() && protocol == 2 -> TaskSurface.FOCUS
    sdk >= 36 && promotionAllowed -> TaskSurface.LIVE
    else -> TaskSurface.STANDARD
}

internal object XiaomiFocus {
    private const val PIC = "miui.focus.pic_momentum"

    // The provider call is blocking. Query it off the UI thread for each new run.
    fun allowedProtocol(context: Context, business: String): Int {
        if (business.isBlank() || listOf(Build.BRAND, Build.MANUFACTURER).none {
                it.lowercase() in setOf("xiaomi", "redmi", "poco")
            }) return 0
        return try {
            val resolver = context.contentResolver
            val version = Settings.System.getInt(resolver, "notification_focus_protocol", 0)
            if (version < 2) return 0
            val args = Bundle().apply { putString("package", context.packageName) }
            val result = resolver.call("content://miui.statusbar.notification.public".toUri(),
                "canShowFocus", null, args)
            if (result?.getBoolean("canShowFocus") == true) version else 0
        } catch (_: RuntimeException) { 0 }
    }

    fun attach(context: Context, notification: Notification, business: String, island: Boolean, active: Int) {
        val status = if (active == 1) "任务进行中" else "${active} 项任务进行中"
        val body = JSONObject().put("protocol", 1).put("business", business)
            .put("updatable", true).put("timeout", 1).put("filterWhenNoPermission", false)
            .put("islandFirstFloat", false).put("enableFloat", false)
            .put("ticker", status).put("tickerPic", PIC)
            .put("baseInfo", JSONObject().put("type", 2).put("title", "Momentum").put("content", status))
        if (island) {
            val pic = JSONObject().put("type", 1).put("pic", PIC)
            val left = JSONObject().put("type", 1).put("picInfo", pic)
                .put("textInfo", JSONObject().put("title", "进行中"))
            body.put("param_island", JSONObject().put("islandProperty", 1).put("islandTimeout", 30)
                .put("bigIslandArea", JSONObject().put("imageTextInfoLeft", left).put("picInfo", pic))
                .put("smallIslandArea", JSONObject().put("picInfo", pic)))
        }
        notification.extras.putBundle("miui.focus.pics", Bundle().apply {
            putParcelable(PIC, Icon.createWithResource(context, R.drawable.ic_task_island))
        })
        notification.extras.putString("miui.focus.param", JSONObject().put("param_v2", body).toString())
    }
}
