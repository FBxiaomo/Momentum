package com.momentum.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.OpenInFull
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

@Composable
fun Composer(
    value: String, onValue: (String) -> Unit, hint: String, actionLabel: String,
    onAction: () -> Unit, onProjects: (() -> Unit)? = null,
    onExpand: (() -> Unit)? = null, editorFocus: FocusRequester? = null,
    selection: TextRange = TextRange(value.length), onSelection: (TextRange) -> Unit = {},
    controls: (@Composable ColumnScope.() -> Unit)? = null
) {
    val colors = MaterialTheme.colorScheme
    var editing by remember { mutableStateOf(TextFieldValue(value, selection)) }
    val fieldValue = if (editing.text == value) editing else TextFieldValue(value, selection)
    Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(28.dp), shadowElevation = 2.dp) {
        Column {
            Row(Modifier.padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (onProjects != null) {
                    IconButton(onClick = onProjects) { Icon(Icons.Rounded.Add, "项目列表") }
                } else Spacer(Modifier.width(14.dp))
                BasicTextField(
                    value = fieldValue,
                    onValueChange = {
                        editing = it
                        onSelection(it.selection)
                        if (it.text != value) onValue(it.text)
                    },
                    modifier = Modifier.weight(1f).padding(vertical = 8.dp, horizontal = 4.dp)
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
                if (onExpand != null && value.isNotEmpty()) {
                    IconButton(onClick = onExpand) {
                        Icon(Icons.Rounded.OpenInFull, "全屏编辑", Modifier.size(19.dp))
                    }
                }
                FilledIconButton(onClick = onAction, enabled = value.isNotBlank()) {
                    Icon(Icons.Rounded.ArrowUpward, actionLabel)
                }
            }
            controls?.invoke(this)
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
    onSend: () -> Unit, onBack: () -> Unit
) {
    val state = rememberLazyListState()
    var expanded by rememberSaveable { mutableStateOf(false) }
    var selection by remember { mutableStateOf(TextRange(draft.length)) }
    val editorFocus = remember { FocusRequester() }
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    var picker by remember { mutableStateOf<Picker?>(null) }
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
    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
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
    picker?.let { activePicker ->
        OptionsSheet(activePicker, options, onOptions) {
            picker = null
            scope.launch {
                withFrameNanos { }
                editorFocus.requestFocus()
                keyboard?.show()
            }
        }
    }
    val showControls = WindowInsets.isImeVisible || picker != null
    Column(Modifier.fillMaxSize()) {
        PageHeader(title, onBack)
        Box(Modifier.weight(1f)) {
            LazyColumn(Modifier.fillMaxSize(), state = state,
                contentPadding = PaddingValues(horizontal = 18.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp)) {
                item { SentMessage("帮我梳理一下手机聊天页的改进方案。") }
                item { Text("示例回复", style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant) }
                item { ExampleReply() }
                items(messages.size) { index -> SentMessage(messages[index]) }
                if (messages.isNotEmpty()) item {
                    Text("离线演示 · 消息仅保留在本机内存", style = MaterialTheme.typography.bodySmall)
                }
            }
            if (showJump) Surface(onClick = { scope.launch { jumpToEnd() } },
                modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp).size(44.dp),
                shape = CircleShape, shadowElevation = 4.dp) {
                Box(contentAlignment = Alignment.Center) { Icon(Icons.Rounded.ArrowDownward, "回到最新消息") }
            }
        }
        Box(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
            Composer(draft, onDraft, "输入消息", "发送", onAction = {
                selection = TextRange.Zero
                onSend()
            }, onExpand = { expanded = true }, editorFocus = editorFocus,
                selection = selection, onSelection = { selection = it }) {
                AnimatedVisibility(visible = showControls) {
                    OptionBar(options) {
                        keyboard?.hide()
                        picker = it
                    }
                }
            }
        }
    }
}
