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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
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

private val desktopThinkingOrder = listOf("low", "medium", "high", "xhigh", "max")
internal fun selectableThinking(available: List<String>?): List<String> =
    desktopThinkingOrder.filter { it in available.orEmpty() }
internal fun thinkingLabel(level: String?): String = when (level) {
    "off" -> "关闭"; "minimal" -> "极低"; "low" -> "低"; "medium" -> "中"; "high" -> "高"
    "xhigh" -> "极高"; "max" -> "最高"; null -> "未确认"; else -> level
}
internal val ChatOptions.displayEffort: String?
    get() = thinkingLevel?.takeIf { it.isNotBlank() }?.let(::thinkingLabel)

internal fun PhoneModelCatalog.modelSummary(options: ChatOptions): String =
    listOfNotNull(label(options), options.displayEffort).joinToString(" · ")

// 仅隔离测试工作区使用，正式客户端从电脑读取目录。
private val previewCatalog = PhoneModelCatalog("preview", listOf(PhoneProvider("preview", "本地预览", "自动",
    listOf("自动", "GPT-5", "Claude Sonnet", "Gemini Pro").map { PhoneModel(it, it, null) })))

internal fun modelPopoverPosition(
    anchor: IntRect, window: IntSize, content: IntSize, margin: Int, gap: Int,
    editorHeight: Int = 0, safeTop: Int = 0
): IntOffset {
    val x = (anchor.right - content.width).coerceIn(margin, (window.width - margin - content.width).coerceAtLeast(margin))
    // 按钮在编辑器下方，菜单优先避开整段草稿。分屏放不下时仍能滚动菜单。
    val above = anchor.top - editorHeight - gap - content.height
    val below = anchor.bottom + gap
    val top = safeTop + margin
    val limit = (window.height - margin - content.height).coerceAtLeast(margin)
    val y = when {
        above >= top -> above
        below <= limit -> below
        else -> top.coerceAtMost(limit)
    }
    return IntOffset(x, y)
}

// 在横屏、分屏和键盘挤压下，弹层仍然从触发按钮的实际位置展开。
internal fun modelPopoverOrigin(anchor: IntRect, origin: IntOffset, size: IntSize): TransformOrigin =
    TransformOrigin(((anchor.right - origin.x).toFloat() / size.width.coerceAtLeast(1)).coerceIn(0f, 1f),
        ((anchor.center.y - origin.y).toFloat() / size.height.coerceAtLeast(1)).coerceIn(0f, 1f))

@Composable
private fun PermissionIcon(mode: Permission, description: String?, tint: Color) {
    val icon = when (mode) {
        Permission.ReadOnly -> R.drawable.ic_permission_readonly
        Permission.Standard -> R.drawable.ic_permission_standard
        Permission.Full -> R.drawable.ic_permission_full
        Permission.AutoReview -> R.drawable.ic_permission_auto_review
        Permission.Unknown -> R.drawable.ic_permission_readonly
    }
    Icon(painterResource(icon), description, Modifier.size(22.dp), tint)
}

@Composable
fun OptionBar(
    options: ChatOptions, pc: DesktopState?, modelExpanded: Boolean, directEffort: Boolean, anchorReady: Boolean,
    available: Boolean, onPick: (Picker) -> Unit, onOptions: (ChatOptions) -> Unit,
    onModelClose: () -> Unit, editorHeightPx: Int
) {
    val colors = MaterialTheme.colorScheme
    val directory = pc?.modelCatalog ?: previewCatalog
    val mode = options.permission
    if (pc?.loadingConversation == true && mode == Permission.Unknown) {
        // 占用与操作条相同的高度，未收到电脑快照前不显示虚假的权限和模型。
        Spacer(Modifier.fillMaxWidth().height(48.dp))
        return
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { onPick(Picker.Permission) }, enabled = available) {
            PermissionIcon(mode, "会话权限，${mode.label}", when (mode) {
                Permission.Full -> colors.error
                Permission.AutoReview -> colors.primary
                else -> colors.onSurfaceVariant
            })
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.End) {
                // 长模型名可以省略，思考强度和操作提示独立留位。
                val currentModel = directory.label(options)
                val level = options.displayEffort
                val separate = pc != null && selectableThinking(pc.thinkingLevels).isNotEmpty()
                TextButton(onClick = { onPick(Picker.Model) }, enabled = available,
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 3.dp),
                    modifier = Modifier.weight(1f, fill = false).semantics { contentDescription = "选择模型" },
                    colors = ButtonDefaults.textButtonColors(contentColor = colors.onSurface)) {
                    Text(currentModel, modifier = Modifier.weight(1f, fill = false),
                        fontSize = 14.sp, lineHeight = 19.sp,
                        fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (!separate && level != null) {
                        Text(" · $level", fontSize = 12.sp, lineHeight = 19.sp, color = colors.onSurfaceVariant,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Spacer(Modifier.width(6.dp))
                    if (pc?.savingSetting == true) {
                        RunningDots("等待电脑确认", colors.primary)
                    } else {
                        val arrow by androidx.compose.animation.core.animateFloatAsState(
                            if (modelExpanded) 90f else -90f, MomMotion.track(), label = "模型菜单方向")
                        MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(13.dp).graphicsLayer { rotationZ = arrow },
                            colors.onSurfaceVariant)
                    }
                }
                if (separate) {
                    TextButton(onClick = { onPick(Picker.Thinking) }, enabled = available,
                        contentPadding = PaddingValues(horizontal = 6.dp),
                        modifier = Modifier.widthIn(min = 48.dp).heightIn(min = 48.dp)
                            .semantics { contentDescription = "调整思考强度" }) {
                        Text(level?.let { "· $it" } ?: "强度", fontSize = 13.sp, maxLines = 1)
                    }
                }
                ModelPopover(modelExpanded && anchorReady, directEffort, directory, options, pc, available,
                    onOptions, onModelClose, editorHeightPx)
            }
        }
    }
}

private enum class ModelPage { Models, Providers, Thinking }

@Composable
private fun ModelPopover(
    expanded: Boolean, directEffort: Boolean, catalog: PhoneModelCatalog, options: ChatOptions, pc: DesktopState?,
    available: Boolean, onOptions: (ChatOptions) -> Unit, onClose: () -> Unit, editorHeightPx: Int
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
    // 空间不足时先缩短可滚动的模型列表，保留状态栏、菜单间距、工具行与底部安全区。
    val availableHeight = with(density) {
        (area.height - top - bottom - editorHeightPx).toDp() - 88.dp
    }.coerceAtLeast(112.dp)
    val maxWidth = with(density) { area.width.toDp() - 24.dp }.coerceIn(120.dp, 328.dp)
    val margin = with(density) { 12.dp.roundToPx() }
    val gap = with(density) { 12.dp.roundToPx() }
    var origin by remember { mutableStateOf(TransformOrigin(1f, 1f)) }
    val position = remember(margin, gap, editorHeightPx, top) { object : PopupPositionProvider {
        override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection,
                                       popupContentSize: IntSize): IntOffset =
            modelPopoverPosition(anchorBounds, windowSize, popupContentSize, margin, gap, editorHeightPx, top).also {
                origin = modelPopoverOrigin(anchorBounds, it, popupContentSize)
            }
    } }
    val initialPage = if (directEffort) ModelPage.Thinking else ModelPage.Models
    var page by remember { mutableStateOf(initialPage) }
    val modelList = key(catalog.providerId) { androidx.compose.foundation.lazy.rememberLazyListState() }
    fun changePage(next: ModelPage) { page = next }
    var browsing by remember { mutableStateOf<String?>(null) }
    val current = options.providerId ?: catalog.providerId
    val viewed = catalog.provider(browsing ?: current)
    val running = pc?.session?.running == true
    val canChange = available && !running && pc?.catalogFailed != true
    LaunchedEffect(expanded) {
        if (expanded) { page = initialPage; browsing = null }
    }
    // 焦点属于 Popup 窗口，Activity 的返回回调收不到它消费的返回键。
    // 子页面先回模型列表，根页面再关闭。
    Popup(popupPositionProvider = position, onDismissRequest = {
        if (page != ModelPage.Models && !directEffort) changePage(ModelPage.Models) else onClose()
    }, properties = PopupProperties(focusable = true, dismissOnBackPress = true, dismissOnClickOutside = true)) {
        AnimatedVisibility(visibleState = visibility,
            enter = fadeIn(MomMotion.effects(quick = true)) + scaleIn(MomMotion.spatial(),
                initialScale = .94f, transformOrigin = origin),
            exit = fadeOut(tween(MomMotion.fadeMillis)) + scaleOut(tween(MomMotion.fadeMillis), targetScale = .97f, transformOrigin = origin)) {
            Surface(modifier = Modifier.width(maxWidth).heightIn(max = availableHeight.coerceAtMost(420.dp)),
                shape = MomShape.panel, color = colors.surface, shadowElevation = 5.dp,
                border = androidx.compose.foundation.BorderStroke(1.dp, colors.outlineVariant.copy(alpha = .6f))) {
                // 每次只绘制当前页。供应商点选仅用于浏览，选择具体模型才写入会话。
                key(page, viewed?.id) {
                    val reveal = remember { androidx.compose.animation.core.Animatable(.78f) }
                    LaunchedEffect(Unit) { reveal.animateTo(1f, MomMotion.effects(quick = true)) }
                    val list = if (page == ModelPage.Models) modelList else androidx.compose.foundation.lazy.rememberLazyListState()
                    val levels = selectableThinking(pc?.thinkingLevels)
                    val compact = availableHeight < 260.dp
                    val sameProvider = viewed?.id == current
                    val thinkingRow: @Composable () -> Unit = {
                        HorizontalDivider(Modifier.padding(vertical = 4.dp))
                        MenuRow("思考强度", trailing = if (levels.isEmpty()) "不可调" else thinkingLabel(options.thinkingLevel),
                            chevron = levels.isNotEmpty(), enabled = canChange && levels.isNotEmpty(),
                            onClick = { changePage(ModelPage.Thinking) })
                    }
                    val providerRow: @Composable () -> Unit = {
                        if (pc != null) MenuRow(viewed?.name ?: "选择供应商", trailing = if (sameProvider) "供应商" else "浏览中",
                            chevron = true, emphasized = true, onClick = { changePage(ModelPage.Providers) })
                    }
                    Column(Modifier.padding(8.dp).graphicsLayer { alpha = reveal.value }) {
                        if (page == ModelPage.Models && !compact) providerRow()
                        if (pc?.catalogLoading == true) LinearProgressIndicator(Modifier.fillMaxWidth())
                        LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false), state = list,
                            verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            if (page == ModelPage.Models && compact) item("provider") { providerRow() }
                            if (page == ModelPage.Thinking && directEffort) item("close") {
                                Row(Modifier.fillMaxWidth().padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Text("思考强度", Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                                    TextButton(onClick = onClose) { Text("完成") }
                                }
                            } else if (page != ModelPage.Models) item("back") {
                                MenuRow(if (page == ModelPage.Providers) "供应商" else "思考强度",
                                    leading = MomentumGlyph.Back, emphasized = true, onClick = { changePage(ModelPage.Models) })
                            }
                            if (pc != null) {
                                item("current") {
                                    EmptyMenu("当前 · " + catalog.pairLabel(options))
                                }
                                if (running) item("busy") { EmptyMenu("当前任务执行中，结束后可修改") }
                                if (pc.catalogFailed) item("failed") {
                                    MenuRow("目录同步失败，点此重试", onClick = pc::refreshModelCatalog)
                                }
                            }
                            when (page) {
                                ModelPage.Providers -> {
                                    items(catalog.providers, key = { "provider:" + it.id }) { provider ->
                                        val isDefault = provider.id == catalog.providerId
                                        MenuRow(provider.name, trailing = (if (isDefault) "默认 · " else "") + "${provider.models.size} 个模型",
                                            selected = provider.id == current, onClick = {
                                                browsing = provider.id
                                                changePage(ModelPage.Models)
                                            })
                                    }
                                    if (pc != null && !pc.catalogLoading && !pc.catalogFailed) {
                                        item("scope") {
                                            EmptyMenu(when {
                                                !catalog.sessionProviders -> "电脑端仅共享默认供应商。更新电脑端后可切换供应商。"
                                                catalog.providers.isEmpty() -> "没有可选模型。请在电脑上配置供应商及其模型。"
                                                catalog.providers.size == 1 -> "目前只有一家供应商配置了模型。可在电脑上添加后刷新。"
                                                else -> "选中模型后仅更改当前会话，不影响电脑默认设置。"
                                            })
                                            TextButton(onClick = pc::refreshModelCatalog) { Text("刷新列表") }
                                        }
                                    }
                                }
                                ModelPage.Thinking -> {
                                    if (levels.isEmpty()) item("empty") { EmptyMenu("当前模型未提供可选思考等级") }
                                    else item("effort") {
                                        ThinkingEffortSlider(levels, options.thinkingLevel, canChange, pc?.savingSetting == true) {
                                            if (options.thinkingLevel != it) onOptions(options.copy(thinkingLevel = it))
                                        }
                                        pc?.settingNotice?.takeIf { it.failed }?.let {
                                            Text(it.text, Modifier.padding(8.dp), color = colors.error,
                                                style = MaterialTheme.typography.bodySmall)
                                        }
                                    }
                                }
                                ModelPage.Models -> {
                                    if (viewed == null && pc?.catalogLoading != true && pc?.catalogFailed != true) {
                                        item("empty") {
                                            EmptyMenu(if (catalog.providers.isEmpty()) "电脑端未提供可用模型，请在电脑上检查配置"
                                                else "当前供应商不在目录中，请选择其他供应商")
                                        }
                                    }
                                    if (viewed != null) {
                                        if (!sameProvider) item("preview") { EmptyMenu("选中模型后切换到该供应商") }
                                        else if (catalog.model(options) == null) item("stale") { EmptyMenu("当前模型已不在列表中，请重新选择") }
                                        items(viewed.models, key = { "model:" + it.id }) { model ->
                                            val selected = catalog.isCurrent(options, viewed, model)
                                            MenuRow(model.name, selected = selected, enabled = canChange, onClick = {
                                                if (!selected) onOptions(options.copy(model = model.id, providerId = viewed.id))
                                                onClose()
                                            })
                                        }
                                    }
                                    if (sameProvider && compact && pc != null) item("thinking") { thinkingRow() }
                                }
                            }
                        }
                        if (page == ModelPage.Models && sameProvider && !compact && pc != null) thinkingRow()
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
            Text(title, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis,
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
fun PermissionSheet(options: ChatOptions, onOptions: (ChatOptions) -> Unit, pc: DesktopState?, onClose: () -> Unit) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val colors = MaterialTheme.colorScheme
    val running = pc?.session?.running == true
    val saving = pc?.savingSetting == true
    val draft = pc?.session?.id?.isEmpty() == true
    val review = pc == null || pc.modelCatalog.autoReview
    val canEdit = !running && pc?.busy != true && pc?.online != false
    var confirm by remember { mutableStateOf(false) }
    var requested by remember { mutableStateOf<Permission?>(null) }
    fun close() {
        scope.launch { sheet.hide(); if (!sheet.isVisible) onClose() }
    }
    fun choose(mode: Permission) {
        if (!canEdit) return
        if (mode == options.permission) { close(); return }
        requested = mode
        onOptions(options.copy(permission = mode))
    }
    LaunchedEffect(options.permission, requested, saving) {
        if (requested == options.permission && !saving) close()
    }
    ModalBottomSheet(onDismissRequest = onClose, sheetState = sheet, containerColor = colors.surface,
        shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)
            .padding(bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("会话权限", Modifier.padding(horizontal = 10.dp), fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
            Text(when {
                pc == null -> "离线预览，仅在当前对话中显示"
                saving -> "正在等待电脑确认…"
                running -> "任务执行中，结束后可修改权限"
                options.permission == Permission.ReadOnly -> "当前为只读（旧配置）。切换后，无法从此菜单切回只读。"
                options.permission == Permission.Unknown -> "请先在电脑上确认当前权限。"
                draft -> "在发送第一条消息时生效"
                else -> "只更改当前会话，电脑端同步生效"
            }, Modifier.padding(horizontal = 10.dp).padding(bottom = 6.dp), fontSize = 13.sp, lineHeight = 19.sp,
                color = colors.onSurfaceVariant)
            if (saving) LinearProgressIndicator(Modifier.fillMaxWidth())
            pc?.settingNotice?.takeIf { it.failed }?.let {
                Text(it.text, Modifier.padding(horizontal = 10.dp), color = colors.error, style = MaterialTheme.typography.bodySmall)
            }
            Permission.choices.filter {
                it != Permission.AutoReview || review || it == options.permission
            }.forEach { mode ->
                val checked = options.permission == mode
                val risk = mode == Permission.Full
                val tint = when { risk -> colors.error; checked -> colors.primary; else -> colors.onSurfaceVariant }
                Surface(selected = checked, enabled = canEdit, onClick = {
                    if (risk && !checked) confirm = true else choose(mode)
                }, shape = MomShape.item,
                    color = if (checked) tint.copy(alpha = .10f) else Color.Transparent) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 62.dp).padding(horizontal = 10.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        PermissionIcon(mode, null, tint)
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(mode.label, fontWeight = FontWeight.Medium, fontSize = 16.sp,
                                color = if (risk) tint else colors.onSurface)
                            Text(mode.detail, fontSize = 12.sp, lineHeight = 18.sp, color = colors.onSurfaceVariant)
                        }
                        if (checked) MomentumIcon(MomentumGlyph.Check, "已选中", Modifier.size(20.dp), tint)
                    }
                }
            }
        }
        if (confirm) AlertDialog(onDismissRequest = { confirm = false },
            title = { Text("启用完全访问？") },
            text = { Text("此会话可以直接在电脑上执行命令、修改或删除文件。请确认你信任当前项目和任务。") },
            confirmButton = { TextButton(enabled = canEdit, onClick = { confirm = false; choose(Permission.Full) }) {
                Text("启用完全访问", color = colors.error)
            } },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text("取消") } })
    }
}
