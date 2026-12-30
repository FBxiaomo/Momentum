package com.momentum.mobile

import androidx.compose.animation.*
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import kotlinx.coroutines.launch

enum class Picker { Model, Permission }
enum class Permission(val wire: String, val label: String, val detail: String) {
    ReadOnly("readonly", "只读（旧配置）", "仅查看文件，不能修改文件或执行命令"),
    Standard("standard", "标准", "可在受限范围内修改文件、执行命令"),
    AutoReview("auto-review", "自动", "不使用系统沙盒，敏感操作由 AI 审查，获批后才能执行"),
    Full("full", "完全", "不使用系统沙盒，可访问工作区外的文件并执行命令");

    companion object {
        // Preserve the desktop's existing restrictions until a new mode is explicitly chosen.
        val choices = listOf(Standard, AutoReview, Full)

        fun fromWire(value: String?, fallback: Permission = Standard): Permission = when (value) {
            "restricted", "sandbox" -> ReadOnly
            "auto_review" -> AutoReview
            "bypassPermissions" -> Full
            else -> entries.find { it.wire == value } ?: fallback
        }
    }
}
data class ChatOptions(val model: String = "自动", val permission: Permission = Permission.Standard,
                       val thinkingLevel: String? = null, val providerId: String? = null)

data class PhoneModel(val id: String, val name: String, val thinkingLevels: List<String>?)
data class PhoneModelCatalog(val providerId: String? = null, val providerName: String? = null,
                             val currentModel: String? = null, val models: List<PhoneModel> = emptyList()) {
    fun label(model: String): String = models.find { it.id == model }?.name ?: model
    fun supported(model: String): List<String>? = models.find { it.id == model }?.thinkingLevels
}
private val desktopThinkingOrder = listOf("low", "medium", "high", "xhigh", "max")
internal fun selectableThinking(available: List<String>?): List<String> =
    desktopThinkingOrder.filter { it in available.orEmpty() }
internal fun thinkingLabel(level: String?): String = when (level) {
    "off" -> "关闭"; "minimal" -> "极低"; "low" -> "低"; "medium" -> "中"; "high" -> "高"
    "xhigh" -> "极高"; "max" -> "最高"; null -> "未确认"; else -> level
}
// Only the pre-existing offline debug preview. Paired devices never see these examples.
private val previewCatalog = PhoneModelCatalog(models = listOf("自动", "GPT-5", "Claude Sonnet", "Gemini Pro")
    .map { PhoneModel(it, it, null) })

internal fun modelPopoverPosition(anchor: IntRect, window: IntSize, content: IntSize, margin: Int, gap: Int): IntOffset {
    val x = (anchor.right - content.width).coerceIn(margin, (window.width - margin - content.width).coerceAtLeast(margin))
    val above = anchor.top - gap - content.height
    val below = anchor.bottom + gap
    val y = when {
        above >= margin -> above
        below + content.height <= window.height - margin -> below
        else -> above.coerceIn(margin, (window.height - margin - content.height).coerceAtLeast(margin))
    }
    return IntOffset(x, y)
}

// 在横屏、分屏和键盘挤压下，弹层仍然从触发按钮的实际位置展开。
internal fun modelPopoverOrigin(anchor: IntRect, origin: IntOffset, size: IntSize): TransformOrigin =
    TransformOrigin(((anchor.right - origin.x).toFloat() / size.width.coerceAtLeast(1)).coerceIn(0f, 1f),
        ((anchor.center.y - origin.y).toFloat() / size.height.coerceAtLeast(1)).coerceIn(0f, 1f))

@Composable
fun OptionBar(
    options: ChatOptions, catalog: PhoneModelCatalog?, thinkingLevels: List<String>?,
    modelExpanded: Boolean, available: Boolean, onPick: (Picker) -> Unit,
    onOptions: (ChatOptions) -> Unit, onModelClose: () -> Unit
) {
    val colors = MaterialTheme.colorScheme
    val shield = when (options.permission) {
        Permission.ReadOnly -> R.drawable.ic_permission_readonly
        Permission.Standard -> R.drawable.ic_permission_standard
        Permission.AutoReview -> R.drawable.ic_permission_auto_review
        Permission.Full -> R.drawable.ic_permission_full
    }
    val directory = catalog ?: previewCatalog
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { onPick(Picker.Permission) }, enabled = available) {
            Icon(painterResource(shield), "会话权限，${options.permission.label}", Modifier.size(22.dp),
                tint = if (options.permission == Permission.Full) colors.error else colors.onSurfaceVariant)
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
            // The popup is attached to this button, never the Activity or a bottom sheet.
            Box {
                TextButton(onClick = { onPick(Picker.Model) }, enabled = available,
                    modifier = Modifier.semantics { contentDescription = "选择模型" },
                    colors = ButtonDefaults.textButtonColors(contentColor = colors.onSurface)) {
                    Text(if (options.providerId == null || options.providerId == directory.providerId) directory.label(options.model) else options.model, style = MaterialTheme.typography.titleMedium,
                        modifier = Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (options.thinkingLevel != null) {
                        Text(" · " + thinkingLabel(options.thinkingLevel), style = MaterialTheme.typography.labelMedium,
                            color = colors.onSurfaceVariant, maxLines = 1)
                    }
                }
                ModelPopover(modelExpanded, directory, options, thinkingLevels, available,
                    onOptions = onOptions, onClose = onModelClose)
            }
        }
    }
}

private enum class ModelPage { Models, Providers, Thinking }

@Composable
private fun ModelPopover(
    expanded: Boolean, catalog: PhoneModelCatalog, options: ChatOptions, thinkingLevels: List<String>?,
    available: Boolean, onOptions: (ChatOptions) -> Unit, onClose: () -> Unit
) {
    val visibility = remember { MutableTransitionState(false) }
    visibility.targetState = expanded
    if (!expanded && visibility.isIdle && !visibility.currentState) return
    val colors = MaterialTheme.colorScheme
    val density = LocalDensity.current
    val area = LocalWindowInfo.current.containerSize
    val safe = WindowInsets.safeDrawing
    val top = safe.getTop(density)
    val bottom = safe.getBottom(density)
    val availableHeight = with(density) { (area.height - top - bottom).toDp() - 24.dp }.coerceAtLeast(112.dp)
    val maxWidth = with(density) { area.width.toDp() - 24.dp }.coerceIn(120.dp, 292.dp)
    val margin = with(density) { 12.dp.roundToPx() }
    val gap = with(density) { 8.dp.roundToPx() }
    var origin by remember { mutableStateOf(TransformOrigin(1f, 1f)) }
    val position = remember(margin, gap) { object : PopupPositionProvider {
        override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection,
                                       popupContentSize: IntSize): IntOffset =
            modelPopoverPosition(anchorBounds, windowSize, popupContentSize, margin, gap).also {
                origin = modelPopoverOrigin(anchorBounds, it, popupContentSize)
            }
    } }
    var page by remember { mutableStateOf(ModelPage.Models) }
    fun changePage(next: ModelPage) { page = next }
    LaunchedEffect(expanded) { if (expanded) changePage(ModelPage.Models) }
    // 焦点属于 Popup 窗口，Activity 的返回回调收不到它消费的返回键。
    // 子页面先回模型列表，根页面再关闭。
    Popup(popupPositionProvider = position, onDismissRequest = {
        if (page != ModelPage.Models) changePage(ModelPage.Models) else onClose()
    }, properties = PopupProperties(focusable = true, dismissOnBackPress = true, dismissOnClickOutside = true)) {
        AnimatedVisibility(visibleState = visibility,
            enter = fadeIn(MomMotion.effects(quick = true)) + scaleIn(MomMotion.spatial(),
                initialScale = .94f, transformOrigin = origin),
            exit = fadeOut(tween(MomMotion.fadeMillis)) + scaleOut(tween(MomMotion.fadeMillis), targetScale = .97f, transformOrigin = origin)) {
            Surface(modifier = Modifier.width(maxWidth).heightIn(max = availableHeight.coerceAtMost(420.dp)),
                shape = MomShape.panel, color = colors.surface, shadowElevation = 5.dp,
                border = androidx.compose.foundation.BorderStroke(1.dp, colors.outlineVariant.copy(alpha = .6f))) {
                Crossfade(page, animationSpec = tween(MomMotion.fadeMillis), label = "model-menu-page") { activePage ->
                    val compactScroll = activePage != ModelPage.Models
                    Column(Modifier.then(if (compactScroll) Modifier.verticalScroll(rememberScrollState()) else Modifier).padding(8.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        when (activePage) {
                            ModelPage.Providers -> {
                                MenuRow("供应商", leading = MomentumGlyph.Back, onClick = { changePage(ModelPage.Models) })
                                catalog.providerName?.let { name ->
                                    MenuRow(name, trailing = "当前 · ${catalog.models.size}",
                                        selected = true, onClick = { changePage(ModelPage.Models) })
                                }
                            }
                            ModelPage.Thinking -> {
                                MenuRow("思考强度", leading = MomentumGlyph.Back, onClick = { changePage(ModelPage.Models) })
                                val levels = selectableThinking(thinkingLevels)
                                if (levels.isEmpty()) EmptyMenu("当前模型未提供可选思考等级")
                                levels.forEach { level ->
                                    MenuRow(thinkingLabel(level), selected = options.thinkingLevel == level,
                                        enabled = available, onClick = {
                                            if (options.thinkingLevel != level) onOptions(options.copy(thinkingLevel = level))
                                            changePage(ModelPage.Models)
                                        })
                                }
                            }
                            ModelPage.Models -> {
                                // Virtualize authorized models; even a very large catalogue should open
                                // without composing every row. Pin thinking on normal-height windows.
                                val uniqueModels = remember(catalog.models) { catalog.models.distinctBy { it.id } }
                                val compact = availableHeight < 220.dp
                                val levels = selectableThinking(thinkingLevels)
                                val thinkingRow: @Composable () -> Unit = {
                                    HorizontalDivider(Modifier.padding(vertical = 5.dp))
                                    MenuRow("思考强度", trailing = thinkingLabel(options.thinkingLevel),
                                        chevron = levels.isNotEmpty(), enabled = available && levels.isNotEmpty(),
                                        onClick = { changePage(ModelPage.Thinking) })
                                }
                                LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false)) {
                                    catalog.providerName?.let { name ->
                                        item("provider") {
                                            MenuRow(name, trailing = catalog.models.size.toString(), chevron = true,
                                                emphasized = true, onClick = { changePage(ModelPage.Providers) })
                                        }
                                    }
                                    if (uniqueModels.isEmpty()) item("empty") { EmptyMenu("没有可用模型") }
                                    items(uniqueModels, key = { "model:" + it.id }) { model ->
                                        val selected = model.id == options.model &&
                                            (options.providerId == null || options.providerId == catalog.providerId)
                                        MenuRow(model.name, selected = selected, enabled = available, onClick = {
                                            if (!selected) onOptions(options.copy(model = model.id, providerId = catalog.providerId))
                                            onClose()
                                        })
                                    }
                                    if (compact) item("thinking") { thinkingRow() }
                                }
                                if (!compact) thinkingRow()
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MenuRow(title: String, trailing: String? = null, leading: MomentumGlyph? = null,
                    chevron: Boolean = false, selected: Boolean = false, emphasized: Boolean = false,
                    enabled: Boolean = true, onClick: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val interaction = remember { MutableInteractionSource() }
    Surface(shape = MomShape.item, color = when {
        selected -> colors.primary.copy(alpha = .10f)
        emphasized -> colors.onSurface.copy(alpha = .05f)
        else -> Color.Transparent
    }) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).momPress(interaction)
            .selectable(selected = selected, enabled = enabled, role = Role.Button,
                interactionSource = interaction, indication = LocalIndication.current, onClick = onClick)
            .padding(horizontal = 9.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            leading?.let { MomentumIcon(it, null, Modifier.size(18.dp)) }
            Text(title, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = if (emphasized) FontWeight.SemiBold else FontWeight.Normal,
                color = if (enabled) colors.onSurface else colors.onSurfaceVariant.copy(alpha = .6f))
            if (trailing != null) Text(trailing, style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
            if (selected) MomentumIcon(MomentumGlyph.Check, "已选中", Modifier.size(17.dp), colors.primary)
            else if (chevron) MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(16.dp), colors.onSurfaceVariant)
        }
    }
}
@Composable
private fun EmptyMenu(text: String) {
    Text(text, Modifier.fillMaxWidth().padding(10.dp), style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PermissionSheet(options: ChatOptions, onOptions: (ChatOptions) -> Unit, offline: Boolean, onClose: () -> Unit) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    ModalBottomSheet(onDismissRequest = onClose, sheetState = sheet) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp)) {
            Text("会话权限", Modifier.padding(horizontal = 12.dp), style = MaterialTheme.typography.titleLarge)
            Text(when {
                options.permission == Permission.ReadOnly -> "当前为${Permission.ReadOnly.label}。选择其他权限后，无法从此菜单切回只读。"
                offline -> "离线预览，仅在当前对话中显示"
                else -> "更改将应用到电脑端会话"
            },
                Modifier.padding(12.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Permission.choices.forEach { mode ->
                val choice = options.copy(permission = mode)
                Surface(selected = choice == options, onClick = {
                    if (choice != options) onOptions(choice)
                    scope.launch { sheet.hide(); if (!sheet.isVisible) onClose() }
                }, shape = MaterialTheme.shapes.large, color = if (choice == options)
                    MaterialTheme.colorScheme.primary.copy(alpha = .09f) else Color.Transparent) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(mode.label)
                            Text(mode.detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (choice == options) MomentumIcon(MomentumGlyph.Check, "已选中", tint = MaterialTheme.colorScheme.primary)
                    }
                }
            }
        }
    }
}
