package com.momentum.mobile

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.launch

@Composable
internal fun TaskPreviewSetting() {
    val context = LocalContext.current
    var notificationsBlocked by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    var starting by remember { mutableStateOf(false) }
    fun begin() {
        if (starting) return
        starting = true
        scope.launch {
            try { notificationsBlocked = !TaskLivePreview.start(context) }
            finally { starting = false }
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) begin() else notificationsBlocked = true
    }
    Surface(onClick = {
        if (Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            begin()
        }
    }) {
        ListItem(
            headlineContent = { Text("演示任务动态") },
            supportingContent = { Text(TaskLivePreview.status.value) },
            leadingContent = { Icon(Icons.Rounded.Notifications, null) }
        )
    }

    if (notificationsBlocked) {
        AlertDialog(
            onDismissRequest = { notificationsBlocked = false },
            title = { Text("任务动态需要通知权限") },
            text = { Text("开启 Momentum 的通知和「任务动态演示」类别后，再试一次。") },
            confirmButton = {
                TextButton(onClick = {
                    notificationsBlocked = false
                    val settings = if (Build.VERSION.SDK_INT >= 26) {
                        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    } else {
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                    }
                    context.startActivity(settings)
                }) { Text("打开设置") }
            },
            dismissButton = {
                TextButton(onClick = { notificationsBlocked = false }) { Text("稍后") }
            }
        )
    }
}
