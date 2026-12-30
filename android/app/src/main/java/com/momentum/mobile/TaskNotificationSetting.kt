package com.momentum.mobile

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import top.yukonga.miuix.kmp.basic.Switch as NativeSwitch

@Composable
internal fun TaskNotificationSetting(pc: DesktopState) {
    val context = LocalContext.current
    val notifications = pc.notifications
    var blocked by remember { mutableStateOf(false) }
    val settings = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        blocked = !pc.enableTaskNotifications(true)
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        blocked = !granted || !pc.enableTaskNotifications(true)
    }
    fun toggle(enable: Boolean) {
        if (enable && Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else blocked = !pc.enableTaskNotifications(enable)
    }
    ListItem(modifier = Modifier.toggleable(notifications.enabled, role = Role.Switch, onValueChange = ::toggle),
        headlineContent = { Text("任务动态") },
        supportingContent = { Text(notifications.status) },
        leadingContent = { MomentumIcon(MomentumGlyph.Activity, null) },
        trailingContent = { NativeSwitch(checked = notifications.enabled, onCheckedChange = ::toggle) },
        colors = ListItemDefaults.colors(containerColor = androidx.compose.ui.graphics.Color.Transparent))
    if (blocked) AlertDialog(onDismissRequest = { blocked = false }, title = { Text("允许显示任务动态") },
        text = { Text("开启系统通知和「任务动态」类别，便可在手机上查看电脑任务的状态。通知中不包含项目名和会话正文。") },
        confirmButton = {
            TextButton(onClick = {
                blocked = false
                val intent = if (Build.VERSION.SDK_INT >= 26) {
                    Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                } else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                try { settings.launch(intent) }
                catch (_: android.content.ActivityNotFoundException) { pc.error = "请从系统设置中允许 Momentum 发送通知。" }
            }) { Text("打开设置") }
        }, dismissButton = { TextButton(onClick = { blocked = false }) { Text("稍后") } })
}
