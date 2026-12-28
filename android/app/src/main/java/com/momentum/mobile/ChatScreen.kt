package com.momentum.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

@Composable
fun Composer(
    value: String, onValue: (String) -> Unit, hint: String, actionLabel: String,
    onAction: () -> Unit, onProjects: (() -> Unit)? = null,
    onExpand: (() -> Unit)? = null, editorFocus: FocusRequester? = null,
    selection: TextRange = TextRange(value.length), onSelection: (TextRange) -> Unit = {},
    showControls: Boolean = false, actionEnabled: Boolean = true, controls: (@Composable () -> Unit)? = null
) {
    val colors = MaterialTheme.colorScheme
    var editing by remember { mutableStateOf(TextFieldValue(value, selection)) }
    val fieldValue = if (editing.text == value) editing else TextFieldValue(value, selection)
    var menu by remember { mutableStateOf(false) }
    // M3 expressive default spatial spring. Keep the field mounted throughout the transition.
    val progress by animateFloatAsState(if (showControls) 1f else 0f,
        spring(dampingRatio = .8f, stiffness = 700f), label = "输入框展开")
    val inset = (48 - 36 * progress.coerceIn(0f, 1f)).dp
    Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(28.dp), shadowElevation = 2.dp) {
        Box(Modifier.padding(4.dp)) {
            Box(Modifier.fillMaxWidth().padding(start = inset, end = inset,
                bottom = (44 * progress).coerceAtLeast(0f).dp).heightIn(min = 48.dp),
                contentAlignment = Alignment.CenterStart) {
                BasicTextField(
                    value = fieldValue,
                    onValueChange = {
                        editing = it
                        onSelection(it.selection)
                        if (it.text != value) onValue(it.text)
                    },
                    modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp, horizontal = 4.dp)
                        .then(if (editorFocus != null) Modifier.focusRequester(editorFocus) else Modifier),
                    textStyle = TextStyle(color = colors.onSurface, fontSize = 16.sp, lineHeight = 23.sp),
                    cursorBrush = SolidColor(colors.primary), maxLines = 4,
                    decorationBox = { field ->
                        Box {
                            if (value.isEmpty()) Text(hint, color = colors.onSurfaceVariant.copy(alpha = .68f))
                            field()
                        }
                    }
                )
            }
            Row(Modifier.fillMaxWidth().align(Alignment.BottomCenter), verticalAlignment = Alignment.CenterVertically) {
                Box {
                    IconButton(onClick = { if (onProjects != null) onProjects() else menu = true }) {
                        MomentumIcon(MomentumGlyph.Add, if (onProjects != null) "项目列表" else "更多操作", Modifier.size(28.dp))
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text("全屏编辑") }, onClick = {
                            menu = false
                            onExpand?.invoke()
                        })
                    }
                }
                Box(Modifier.weight(1f).graphicsLayer {
                    alpha = progress.coerceIn(0f, 1f)
                    translationY = (1f - progress) * 8.dp.toPx()
                }) {
                    if (progress > .35f) controls?.invoke()
                }
                FilledIconButton(onClick = onAction, enabled = value.isNotBlank() && actionEnabled) {
                    MomentumIcon(MomentumGlyph.Send, actionLabel, Modifier.size(30.dp))
                }
            }
        }
    }
}

@Composable
private fun SentMessage(text: String) {
    Row(Modifier.fillMaxWidth().padding(start = 32.dp), horizontalArrangement = Arrangement.End) {
        Surface(shape = RoundedCornerShape(20.dp, 20.dp, 5.dp, 20.dp),
            color = MaterialTheme.colorScheme.surfaceVariant) {
            SelectionContainer { Text(text, Modifier.padding(horizontal = 15.dp, vertical = 11.dp),
                fontSize = 16.sp, lineHeight = 24.sp) }
        }
    }
}

@Composable
private fun ExampleReply() {
    val colors = MaterialTheme.colorScheme
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text("我把这次调整分成三个部分。", fontSize = 16.sp, lineHeight = 26.sp)
            Text("阅读与滚动", fontWeight = FontWeight.SemiBold, fontSize = 18.sp)
            Text("标题固定在消息列表上方。翻看历史时，第一行文字始终在标题下面，长段落也可以直接选中复制。", lineHeight = 26.sp)
            Text("输入与键盘", fontWeight = FontWeight.SemiBold, fontSize = 18.sp)
            Text("输入框从一行开始，随内容增高。超过四行后，文字在输入框里滚动，给对话留出空间。", lineHeight = 26.sp)
            Surface(shape = RoundedCornerShape(16.dp), color = colors.surfaceVariant) {
                Column(Modifier.fillMaxWidth().padding(15.dp)) {
                    Text("Kotlin", style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
                    Spacer(Modifier.height(8.dp))
                    Text("val messageList = rememberLazyListState()\nval maxLines = 4",
                        Modifier.horizontalScroll(rememberScrollState()),
                        fontFamily = FontFamily.Monospace, fontSize = 14.sp, softWrap = false)
                }
            }
            Text("查看长消息", fontWeight = FontWeight.SemiBold, fontSize = 18.sp)
            Text("代码块可以左右滑动。往上翻阅记录后，点右下角的箭头就能回到最新消息。", lineHeight = 26.sp)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ChatScreen(
    title: String, messages: List<String>, draft: String, onDraft: (String) -> Unit,
    options: ChatOptions, onOptions: (ChatOptions) -> Unit,
    onSend: () -> Unit, onBack: () -> Unit, onProjects: () -> Unit, pc: DesktopState? = null
) {
    val state = rememberLazyListState()
    var expanded by rememberSaveable { mutableStateOf(false) }
    var selection by remember { mutableStateOf(TextRange(draft.length)) }
    val editorFocus = remember { FocusRequester() }
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    var picker by remember { mutableStateOf<Picker?>(null) }
    var modelClosing by remember { mutableStateOf(false) }
    var restoreFocus by remember { mutableStateOf(false) }
    fun closeEditor() {
        expanded = false
        restoreFocus = true
    }
    BackHandler(enabled = expanded) { closeEditor() }
    LaunchedEffect(expanded) {
        if (expanded || restoreFocus) {
            editorFocus.requestFocus()
            keyboard?.show()
        }
        restoreFocus = false
    }
    val scope = rememberCoroutineScope()
    val showJump by remember { derivedStateOf { state.canScrollForward } }
    suspend fun jumpToEnd() {
        val last = state.layoutInfo.totalItemsCount - 1
        if (last >= 0) state.animateScrollToItem(last)
    }
    LaunchedEffect(messages.size, pc?.lines?.size) {
        if (messages.isNotEmpty() || pc?.lines?.isNotEmpty() == true) {
            withFrameNanos { }
            jumpToEnd()
        }
    }
    if (expanded) {
        Column(Modifier.fillMaxSize().padding(horizontal = 18.dp)) {
            Row(Modifier.fillMaxWidth().height(56.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("编辑草稿", Modifier.weight(1f), fontWeight = FontWeight.Medium, fontSize = 17.sp)
                TextButton(onClick = { closeEditor() }) { Text("完成") }
            }
            var editor by remember { mutableStateOf(TextFieldValue(draft, selection)) }
            BasicTextField(
                value = editor,
                onValueChange = {
                    editor = it
                    selection = it.selection
                    if (it.text != draft) onDraft(it.text)
                },
                modifier = Modifier.fillMaxWidth().weight(1f).padding(vertical = 12.dp)
                    .focusRequester(editorFocus),
                textStyle = TextStyle(color = MaterialTheme.colorScheme.onBackground,
                    fontSize = 17.sp, lineHeight = 27.sp),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary)
            )
        }
        return
    }
    picker?.takeIf { it == Picker.Permission }?.let { activePicker ->
        // Let the activity finish its IME resize before the modal takes window focus.
        val ime = WindowInsets.ime
        val density = androidx.compose.ui.platform.LocalDensity.current
        var ready by remember(activePicker) { mutableStateOf(false) }
        LaunchedEffect(activePicker) {
            keyboard?.hide()
            withTimeoutOrNull(800) { snapshotFlow { ime.getBottom(density) }.first { it == 0 } }
            withFrameNanos { }
            ready = true
        }
        if (ready) PermissionSheet(options, onOptions, pc == null) {
            picker = null
            scope.launch {
                withFrameNanos { }
                editorFocus.requestFocus()
                keyboard?.show()
            }
        }
    }
    val showControls = WindowInsets.isImeVisible || picker != null || modelClosing
    LaunchedEffect(pc?.online, pc?.projectClosed) {
        if (pc != null && (!pc.online || pc.projectClosed)) picker = null
    }
    Column(Modifier.fillMaxSize()) {
        PageHeader(title, onBack, onProjects)
        if (pc != null && (!pc.online || pc.projectClosed)) ConnectionNotice(pc)
        if (pc?.sendUnconfirmed == true) {
            Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text("上次发送未确认，草稿已保留。请先检查会话记录。", Modifier.weight(1f),
                    style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = pc::acknowledgeUnconfirmed, enabled = pc.online && !pc.busy) { Text("已检查") }
            }
        }
        if (pc?.busy == true) LinearProgressIndicator(Modifier.fillMaxWidth())
        Box(Modifier.weight(1f)) {
            LazyColumn(Modifier.fillMaxSize(), state = state,
                contentPadding = PaddingValues(horizontal = 18.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp)) {
                if (pc != null) {
                    val history = pc.lines
                    items(history.size) { index ->
                        val line = history[index]
                        if (line.user) SentMessage(line.text)
                        else SelectionContainer { Text(line.text, lineHeight = 25.sp) }
                    }
                } else {
                item { SentMessage("帮我梳理一下手机聊天页的改进方案。") }
                item { Text("示例回复", style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant) }
                item { ExampleReply() }
                items(messages.size) { index -> SentMessage(messages[index]) }
                if (messages.isNotEmpty()) item {
                    Text("离线演示 · 消息仅保留在本机内存", style = MaterialTheme.typography.bodySmall)
                }
                }
            }
            if (showJump) Surface(onClick = { scope.launch { jumpToEnd() } },
                modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp).size(44.dp),
                shape = CircleShape, shadowElevation = 4.dp) {
                Box(contentAlignment = Alignment.Center) { MomentumIcon(MomentumGlyph.Latest, "回到最新消息") }
            }
        }
        Box(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
            Composer(draft, onDraft, "输入消息", "发送", onAction = {
                selection = TextRange.Zero
                onSend()
            }, onExpand = { expanded = true }, editorFocus = editorFocus,
                selection = selection, onSelection = { selection = it }, showControls = showControls,
                actionEnabled = pc == null || (pc.online && !pc.projectClosed && !pc.busy && !pc.sendUnconfirmed)) {
                OptionBar(options, pc?.modelCatalog, pc?.thinkingLevels,
                    modelExpanded = picker == Picker.Model,
                    available = pc == null || (pc.online && !pc.busy && !pc.projectClosed),
                    onPick = { next ->
                        picker = if (picker == next) null else next
                        if (picker == Picker.Model) pc?.refreshModelCatalog()
                    },
                    onOptions = onOptions,
                    onModelClose = {
                        if (picker == Picker.Model) {
                            modelClosing = true
                            picker = null
                            scope.launch {
                                // Keep the anchor mounted for the exit animation even if the
                                // focusable popup temporarily hid the editor's keyboard.
                                delay(115)
                                editorFocus.requestFocus()
                                keyboard?.show()
                                modelClosing = false
                            }
                        }
                    })
            }
        }
    }
}
