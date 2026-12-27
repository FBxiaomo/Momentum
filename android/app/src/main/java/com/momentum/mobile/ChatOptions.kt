package com.momentum.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

enum class Picker { Model, Permission }
enum class Permission(val label: String, val detail: String) {
    ReadOnly("只读", "仅查看文件和回答问题"),
    Standard("标准", "允许修改项目，敏感操作需确认"),
    Full("完全访问", "允许直接执行命令和修改文件")
}
data class ChatOptions(val model: String = "自动", val permission: Permission = Permission.Standard)
private val previewModels = listOf("自动", "GPT-5", "Claude Sonnet", "Gemini Pro")

@Composable
fun OptionBar(options: ChatOptions, onPick: (Picker) -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().padding(start = 6.dp, end = 6.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = { onPick(Picker.Model) }, modifier = Modifier.weight(1f, fill = false)) {
            Icon(Icons.Rounded.Layers, "选择模型", Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text(options.model, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(Icons.Rounded.KeyboardArrowDown, null, Modifier.size(16.dp))
        }
        TextButton(onClick = { onPick(Picker.Permission) }, colors = ButtonDefaults.textButtonColors(
            contentColor = if (options.permission == Permission.Full) colors.error else colors.onSurfaceVariant
        )) {
            Icon(Icons.Rounded.Shield, "会话权限", Modifier.size(17.dp))
            Spacer(Modifier.width(6.dp))
            Text(options.permission.label)
            Icon(Icons.Rounded.KeyboardArrowDown, null, Modifier.size(16.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OptionsSheet(picker: Picker, options: ChatOptions, onOptions: (ChatOptions) -> Unit, onClose: () -> Unit) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val model = picker == Picker.Model
    val choices = if (model) previewModels.map { options.copy(model = it) }
        else Permission.entries.map { options.copy(permission = it) }
    ModalBottomSheet(onDismissRequest = onClose, sheetState = sheet) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp)) {
            Text(if (model) "选择模型" else "会话权限", Modifier.padding(horizontal = 12.dp),
                style = MaterialTheme.typography.titleLarge)
            Text("离线预览，仅在当前对话中显示", Modifier.padding(12.dp),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            choices.forEach { choice ->
                Surface(selected = choice == options, onClick = {
                    onOptions(choice)
                    scope.launch {
                        sheet.hide()
                        if (!sheet.isVisible) onClose()
                    }
                }, shape = MaterialTheme.shapes.large,
                    color = if (choice == options) MaterialTheme.colorScheme.primary.copy(alpha = .09f)
                        else androidx.compose.ui.graphics.Color.Transparent) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(if (model) choice.model else choice.permission.label)
                            if (!model) Text(choice.permission.detail, style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (choice == options) Icon(Icons.Rounded.Check, "已选中", tint = MaterialTheme.colorScheme.primary)
                    }
                }
            }
        }
    }
}
