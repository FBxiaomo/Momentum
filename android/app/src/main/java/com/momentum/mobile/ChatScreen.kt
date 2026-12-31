package com.momentum.mobile

import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.interaction.collectIsDraggedAsState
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

// 父组件只在收到电脑确认后移除已发送的前缀，未提交的选区与拼音组词跟着剩余草稿移动。
internal fun composerFieldValue(editing: TextFieldValue, value: String, selection: TextRange): TextFieldValue {
    if (value == editing.text) return editing
    val removed = editing.text.length - value.length
    if (removed > 0 && editing.text.endsWith(value)) {
        fun TextRange.shifted() = TextRange((start - removed).coerceAtLeast(0), (end - removed).coerceAtLeast(0))
        return TextFieldValue(value, editing.selection.shifted(),
            editing.composition?.takeIf { it.min >= removed }?.shifted())
    }
    return TextFieldValue(value, selection)
}

internal fun composerPreview(value: String): String = value.trim().replace('\n', ' ').replace('\r', ' ')

// 展开期间至少留一行输入区和一行操作区。极矮分屏优先保证文字可编辑。
internal fun composerShowsTools(focused: Boolean, restoring: Boolean, maxHeight: Dp): Boolean =
    (focused || restoring) && maxHeight >= 96.dp

@Composable
fun Composer(
    value: String, onValue: (String, Int?) -> Unit, hint: String, actionLabel: String,
    onAction: () -> Unit, attachments: List<DraftAttachment> = emptyList(),
    notice: String? = null, reading: Boolean = false,
    onPick: ((AttachmentKind) -> Unit)? = null, onRemoveAttachment: ((String) -> Unit)? = null,
    editorFocus: FocusRequester? = null,
    selection: TextRange = TextRange(value.length), onSelection: (TextRange) -> Unit = {},
    holdEditor: Boolean = false, actionEnabled: Boolean = true,
    controls: (@Composable (editorHeightPx: Int) -> Unit)? = null
) {
    val colors = MaterialTheme.colorScheme
    var editing by remember { mutableStateOf(TextFieldValue(value, selection)) }
    val fieldValue = composerFieldValue(editing, value, selection)
    if (fieldValue !== editing) SideEffect {
        editing = fieldValue
        onSelection(fieldValue.selection)
    }
    var menu by remember { mutableStateOf(false) }
    val editor = rememberComposerFocus(hold = holdEditor || menu)
    val expanded = editor.focused || holdEditor
    val edge by animateColorAsState(if (expanded) colors.primary.copy(.40f) else colors.outlineVariant.copy(.56f),
        MomMotion.effects(), label = "输入焦点")
    val radius by animateDpAsState(if (expanded) 24.dp else 28.dp, MomMotion.track(), label = "输入框圆角")
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // 附件和传输状态浮在输入条上方，选图或收键盘都不改变收起态的行高。
        if (attachments.isNotEmpty()) PendingAttachments(attachments) { onRemoveAttachment?.invoke(it) }
        if (!notice.isNullOrBlank()) Surface(shape = MomShape.item, color = colors.surface, shadowElevation = 2.dp) {
            Text(notice, Modifier.padding(horizontal = 14.dp, vertical = 7.dp), maxLines = 2,
                overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall,
                color = colors.onSurfaceVariant)
        }
        Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(radius), color = colors.surface, shadowElevation = 5.dp,
            border = androidx.compose.foundation.BorderStroke(1.dp, edge)) {
            // 始终挂载同一个多行编辑器。只动画容器高度，正文在目标宽度排版，避免逐帧重排长草稿。
            BoxWithConstraints(Modifier.fillMaxWidth().padding(4.dp)
                .animateContentSize(animationSpec = MomMotion.spatial(), alignment = Alignment.BottomCenter)) {
                val stacked = composerShowsTools(editor.focused, holdEditor, maxHeight)
                val toolbarHeight = 48.dp
                var editorHeightPx by remember { mutableIntStateOf(0) }
                val style = TextStyle(color = colors.onSurface, fontSize = 16.sp, lineHeight = 23.sp)
                BasicTextField(
                    value = fieldValue,
                    onValueChange = {
                        // 输入法可能在重组前连续提交两次，比较最近输入，避免删回原值时漏掉更新。
                        val previous = editing
                        editing = it
                        onSelection(it.selection)
                        if (it.text != previous.text) {
                            val replacedFrom = previous.selection.takeUnless { range -> range.collapsed }?.min
                            onValue(it.text, replacedFrom)
                        }
                    },
                    modifier = Modifier.fillMaxWidth().padding(
                        start = if (stacked) 12.dp else 48.dp,
                        end = if (stacked) 12.dp else 48.dp,
                        bottom = if (stacked) toolbarHeight else 0.dp
                    ).onSizeChanged { editorHeightPx = it.height }.then(editor.modifier)
                        .then(if (editorFocus != null) Modifier.focusRequester(editorFocus) else Modifier),
                    textStyle = style, cursorBrush = SolidColor(colors.primary),
                    maxLines = if (stacked) 4 else 1,
                    decorationBox = { field ->
                        Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 4.dp, vertical = 7.dp),
                            contentAlignment = Alignment.CenterStart) {
                            // 压缩换行仅用于预览。原始文本、选区及输入法的多行配置全部留在编辑器中。
                            Box(Modifier.drawWithContent { if (expanded) drawContent() }) { field() }
                            if (value.isEmpty()) {
                                Text(hint, style = style, color = colors.onSurfaceVariant.copy(.76f),
                                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                            } else if (!expanded) {
                                val preview = remember(value) { composerPreview(value) }
                                Text(preview.ifBlank { hint }, Modifier.clearAndSetSemantics {}, style = style,
                                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                )
                Row(Modifier.fillMaxWidth().height(toolbarHeight).align(if (stacked) Alignment.BottomCenter else Alignment.Center),
                    verticalAlignment = Alignment.CenterVertically) {
                    Box {
                        IconButton(onClick = { menu = true }, enabled = !reading, modifier = Modifier.size(48.dp)) {
                            MomentumIcon(MomentumGlyph.Add, "添加附件", Modifier.size(28.dp))
                        }
                        val area = LocalWindowInfo.current.containerSize
                        val width = with(LocalDensity.current) { (area.width.toDp() - 32.dp).coerceIn(140.dp, 290.dp) }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false },
                            modifier = Modifier.width(width), shape = MomShape.panel, containerColor = colors.surface) {
                            AttachmentAction(AttachmentKind.Image, "上传图片", "照片、截图或动图") {
                                menu = false
                                onPick?.invoke(AttachmentKind.Image)
                            }
                            HorizontalDivider(Modifier.padding(horizontal = 18.dp), color = colors.outlineVariant.copy(.55f))
                            AttachmentAction(AttachmentKind.Doc, "上传文档", "PDF、Word、表格或文本") {
                                menu = false
                                onPick?.invoke(AttachmentKind.Doc)
                            }
                            Text("可多选，最多 $MAX_ATTACHMENT_COUNT 个，合计 ${MAX_ATTACHMENT_TOTAL_BYTES / 1024 / 1024} MB", Modifier.padding(horizontal = 18.dp, vertical = 6.dp),
                                color = colors.onSurfaceVariant, fontSize = 12.sp)
                        }
                    }
                    Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                        // 收起后把加号与发送之间的宽度完全留给草稿，模型和权限不占位也不接收触摸。
                        if (stacked) controls?.invoke(editorHeightPx)
                    }
                    FilledIconButton(onClick = onAction, modifier = Modifier.size(48.dp),
                        enabled = (value.isNotBlank() || attachments.isNotEmpty()) && actionEnabled && !reading) {
                        MomentumIcon(MomentumGlyph.Send, actionLabel, Modifier.size(26.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun AttachmentAction(kind: AttachmentKind, title: String, detail: String, select: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val photo = kind == AttachmentKind.Image
    val tint = if (photo) colors.primary else colors.secondary
    DropdownMenuItem(onClick = select, modifier = Modifier.heightIn(min = 64.dp),
        leadingIcon = {
            Box(Modifier.size(38.dp).background(tint.copy(.10f), RoundedCornerShape(12.dp)), Alignment.Center) {
                Icon(painterResource(if (photo) R.drawable.ic_attachment_image else R.drawable.ic_attachment_doc),
                    null, Modifier.size(22.dp), tint = tint)
            }
        }, text = {
            Column(Modifier.padding(vertical = 7.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, fontWeight = FontWeight.Medium, fontSize = 16.sp)
                Text(detail, fontSize = 12.sp, lineHeight = 17.sp, color = colors.onSurfaceVariant)
            }
        })
}

@Composable
private fun PendingAttachments(items: List<DraftAttachment>, onRemove: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())
        .padding(start = 10.dp, end = 10.dp, top = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items.forEach { item ->
            Box(Modifier.size(60.dp)) {
                if (item.kind == AttachmentKind.Image) {
                    Base64Image(item.data, Modifier.fillMaxSize(), item.name)
                } else {
                    Surface(Modifier.fillMaxSize(), shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant) {
                        Box(Modifier.padding(4.dp), contentAlignment = Alignment.Center) {
                            Text(item.name, fontSize = 10.sp, lineHeight = 12.sp, maxLines = 3,
                                overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
                        }
                    }
                }
                Surface(onClick = { onRemove(item.id) },
                    modifier = Modifier.align(Alignment.TopEnd).size(24.dp),
                    shape = CircleShape, color = MaterialTheme.colorScheme.surface, shadowElevation = 2.dp) {
                    Box(contentAlignment = Alignment.Center) {
                        MomentumIcon(MomentumGlyph.Close, "移除 ${item.name}", Modifier.size(12.dp),
                            MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}

@Composable
internal fun Base64Image(data: String, modifier: Modifier, description: String) {
    val bitmap by produceState<ImageBitmap?>(initialValue = null, key1 = data) {
        value = withContext(Dispatchers.Default) {
            runCatching {
                val bytes = android.util.Base64.decode(data, android.util.Base64.DEFAULT)
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching null
                val options = BitmapFactory.Options().apply {
                    inSampleSize = thumbnailSampleSize(bounds.outWidth, bounds.outHeight)
                }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
            }.getOrNull()
        }
    }
    val image = bitmap
    if (image != null) {
        Image(bitmap = image, contentDescription = description, modifier = modifier.clip(RoundedCornerShape(12.dp)),
            contentScale = ContentScale.Crop)
    } else {
        Box(modifier.clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surface),
            contentAlignment = Alignment.Center) {
            MomentumIcon(MomentumGlyph.Compose, description, Modifier.size(20.dp),
                MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
internal fun SentMessage(text: String, attachments: List<PcAttachment> = emptyList(),
                         viewer: SessionFileViewer? = null, files: List<SessionFileRef> = emptyList()) {
    Row(Modifier.fillMaxWidth().padding(start = 32.dp), horizontalArrangement = Arrangement.End) {
        Surface(shape = RoundedCornerShape(20.dp, 20.dp, 10.dp, 20.dp),
            color = androidx.compose.ui.graphics.lerp(MaterialTheme.colorScheme.surfaceVariant,
                MaterialTheme.colorScheme.primaryContainer, .56f)) {
            Column(Modifier.padding(horizontal = 15.dp, vertical = 11.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val images = attachments.filter { it.kind == "image" && !it.data.isNullOrEmpty() }
                val others = attachments.filterNot { it.kind == "image" && !it.data.isNullOrEmpty() }
                if (images.isNotEmpty()) {
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        images.forEach { item ->
                            Base64Image(item.data.orEmpty(), Modifier.size(96.dp).clip(MomShape.item)
                                .then(if (viewer != null) Modifier.clickable { viewer.open(item) } else Modifier),
                                "已发送图片 ${item.name}")
                        }
                    }
                }
                others.forEach { item -> SentFileItem(item, files, viewer) }
                if (text.isNotBlank()) SelectionContainer {
                    val listener = rememberReplyListener()
                    val ink = MaterialTheme.colorScheme.primary
                    val content = remember(text, ink, listener) { sentText(text, ink, listener) }
                    Text(content, fontSize = 16.sp, lineHeight = 24.sp)
                }
            }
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
    title: String, messages: List<String>, draft: String, onDraft: (String, Int?) -> Unit,
    options: ChatOptions, onOptions: (ChatOptions) -> Unit,
    onSend: () -> Unit, onHome: () -> Unit, onProjects: () -> Unit,
    modifier: Modifier = Modifier, pc: DesktopState? = null
) {
    val state = rememberLazyListState()
    val fileViewer = rememberSessionFileViewer(pc)
    var selection by remember { mutableStateOf(TextRange(draft.length)) }
    val editorFocus = remember { FocusRequester() }
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var picker by remember { mutableStateOf<Picker?>(null) }
    var modelClosing by remember { mutableStateOf(false) }
    val imeVisible = WindowInsets.isImeVisible
    var restoreIme by remember { mutableStateOf(false) }
    var imeRequested by remember { mutableStateOf(false) }
    var attachmentNotice by remember { mutableStateOf<String?>(null) }
    var readingAttachments by remember { mutableStateOf(false) }
    var demoAttachments by remember { mutableStateOf(emptyList<DraftAttachment>()) }
    val attachments = if (pc != null) pc.attachments else demoAttachments
    val latestAttachments by rememberUpdatedState(attachments)
    fun applyAttachments(next: List<DraftAttachment>) {
        if (pc != null) pc.setAttachments(next) else demoAttachments = next
    }
    // 首条发送确认会回填会话 ID。以聊天视图和设备授权的生命周期判定归属。
    fun attachmentOwner() = pc?.chatViewGeneration to pc?.fileAccessGeneration
    var pickingFor by rememberSaveable { mutableStateOf<Pair<Int?, Int?>?>(null) }
    fun acceptPicked(uris: List<Uri>, kind: AttachmentKind) {
        val owner = pickingFor ?: return
        pickingFor = null
        if (uris.isEmpty() || owner != attachmentOwner()) return
        scope.launch {
            readingAttachments = true
            val beforePick = pc?.attachments ?: latestAttachments
            try {
                val result = withContext(Dispatchers.IO) {
                    readPickedAttachments(beforePick, uris) { uri, remaining ->
                        readAttachment(context, uri, kind, remaining)
                    }
                }
                // Access or selection may have changed while the document provider was open.
                if (owner != attachmentOwner()) return@launch
                // 在读取期间上一条发送可能已确认，不能把刚发送的附件加回草稿。
                val current = pc?.attachments ?: latestAttachments
                val merged = mergeAttachments(current, result.items)
                if (merged.next != current) applyAttachments(merged.next)
                attachmentNotice = result.notice ?: merged.notice
            } finally {
                readingAttachments = false
            }
        }
    }
    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        acceptPicked(uris, AttachmentKind.Image)
    }
    val documentPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        acceptPicked(uris, AttachmentKind.Doc)
    }
    val showJump by remember { derivedStateOf { state.canScrollForward } }
    val dragging by state.interactionSource.collectIsDraggedAsState()
    var followLatest by remember { mutableStateOf(true) }
    var readingAnchor by remember { mutableStateOf<Pair<String, Int>?>(null) }
    LaunchedEffect(pc?.loadingEarlierMessages, pc?.lines?.size) {
        val anchor = readingAnchor ?: return@LaunchedEffect
        if (pc == null || pc.loadingEarlierMessages) return@LaunchedEffect
        readingAnchor = null
        val at = pc.lines.indexOfFirst { it.stableKey.isNotEmpty() && "line:" + it.stableKey == anchor.first }
        if (at >= 0 && !state.isScrollInProgress) {
            val header = if (pc.hasEarlierMessages) 1 else 0
            state.scrollToItem(at + header, -anchor.second)
        }
    }
    LaunchedEffect(dragging, showJump) {
        if (dragging) { followLatest = false; readingAnchor = null }
        else if (!showJump) followLatest = true
    }
    suspend fun jumpToEnd(animate: Boolean = true) {
        val last = state.layoutInfo.totalItemsCount - 1
        if (last < 0) return
        if (animate) state.animateScrollToItem(last)
        else if (state.layoutInfo.visibleItemsInfo.lastOrNull()?.index != last) state.scrollToItem(last)
        // Scroll only the remaining pixels, not the entire height of a long assistant message.
        val info = state.layoutInfo
        val tail = info.visibleItemsInfo.lastOrNull() ?: return
        if (tail.index == last) {
            val delta = tail.offset + tail.size + info.afterContentPadding - info.viewportEndOffset
            if (delta > 0) state.scrollBy(delta.toFloat())
        }
    }
    LaunchedEffect(state) {
        // Only follow actual layout changes. Token events that do not add a line must not cancel
        // pending scrolls, jump ahead of measurement, or recompose the editor on every delta.
        snapshotFlow {
            val layout = state.layoutInfo
            Triple(layout.totalItemsCount, layout.visibleItemsInfo.lastOrNull()?.size, layout.viewportEndOffset - layout.afterContentPadding)
        }.conflate().collect {
            if (followLatest && !state.isScrollInProgress && state.canScrollForward) jumpToEnd(animate = false)
        }
    }
    val hasLiveReply by remember(pc) { derivedStateOf { !pc?.liveText.isNullOrEmpty() } }
    // 模型和权限都以收起键盘后的输入框为锚点。先给按钮反馈，等窗口稳定后再显示菜单，
    // 避免供应商入口在第一次点按期间随键盘移动。实体键盘无需等待动画。
    val density = LocalDensity.current
    val ime = WindowInsets.ime
    var anchorReady by remember(picker) { mutableStateOf(picker == Picker.Model && !restoreIme) }
    fun closePicker() {
        picker = null
        imeRequested = restoreIme
    }
    if (picker != null && !anchorReady) {
        BackHandler { closePicker() }
        LaunchedEffect(picker) {
            if (restoreIme || ime.getBottom(density) > 0) {
                keyboard?.hide()
                // 部分输入法不报告动画终点，设上限避免菜单永久等待。
                withTimeoutOrNull(700) { snapshotFlow { ime.getBottom(density) }.first { it == 0 } }
            }
            withFrameNanos { }
            anchorReady = true
        }
    }
    if (picker == Picker.Permission && anchorReady) PermissionSheet(options, onOptions, pc) { closePicker() }
    val holdEditor = picker == Picker.Model || modelClosing ||
        (restoreIme && (picker == Picker.Permission || imeRequested))
    val awaitingAnswer = pc?.question != null && pc.online && !pc.unavailable
    LaunchedEffect(pc?.online, pc?.unavailable, awaitingAnswer) {
        if (pc != null && (!pc.online || pc.unavailable || awaitingAnswer)) {
            restoreIme = false
            imeRequested = false
            modelClosing = false
            picker = null
        }
    }
    var headerPx by remember { mutableIntStateOf(0) }
    var footerPx by remember { mutableIntStateOf(0) }
    val topPad = with(density) { if (headerPx == 0) 68.dp else headerPx.toDp() }
    val bottomPad = with(density) { if (footerPx == 0) 72.dp else footerPx.toDp() }
    val liveExecution by remember(pc) { derivedStateOf { pc?.execution?.live != null } }

    // 列表占满整个安全区。额外留白属于可滚动的内容，顶栏与编辑器仅在各自的轮廓内绘制。
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().then(modifier)) {
            if (pc?.loadingConversation == true && pc.lines.isEmpty()) {
                ConversationLoader()
            } else LazyColumn(Modifier.fillMaxSize(), state = state,
                contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = topPad + 9.dp, bottom = bottomPad + 9.dp),
                verticalArrangement = Arrangement.spacedBy(17.dp)) {
                if (pc != null) {
                    val history = pc.lines
                    if (!pc.loadingConversation && !pc.unavailable && history.isEmpty() && !hasLiveReply && !liveExecution && pc.question == null) {
                        item("empty") {
                            Column(Modifier.fillParentMaxWidth().padding(horizontal = 20.dp, vertical = 44.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(9.dp)) {
                                WorkArtwork(if (pc.session?.running == true) WorkKind.Running else WorkKind.Create, 68.dp)
                                Text(if (pc.session?.running == true) "正在执行任务" else "想在这个项目里做什么？",
                                    style = MaterialTheme.typography.titleMedium)
                                Text("你可以输入消息，或添加图片和文档。", style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                    if (pc.hasEarlierMessages) item("earlier") {
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                            TextButton(enabled = pc.online && !pc.busy && !pc.loadingEarlierMessages && !pc.unavailable, onClick = {
                                followLatest = false
                                val visible = state.layoutInfo.visibleItemsInfo.firstOrNull {
                                    (it.key as? String)?.startsWith("line:") == true
                                }
                                readingAnchor = visible?.let { it.key.toString() to it.offset }
                                pc.loadEarlierMessages()
                            }) { Text(if (pc.loadingEarlierMessages) "正在加载更早消息…" else pc.olderPageError ?: "加载更早消息") }
                        }
                    }
                    items(history.size, key = { i -> history[i].stableKey.takeIf { it.isNotEmpty() }?.let { "line:" + it } ?: "legacy:" + i },
                        contentType = { i -> if (history[i].user) "sent" else "reply" }) { index ->
                        val line = history[index]
                        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            if (line.user) SentMessage(line.text, line.attachments, fileViewer, line.files)
                            line.execution?.let { ExecutionProgress(it) }
                            if (!line.user && (line.text.isNotEmpty() || line.files.isNotEmpty())) {
                                AssistantReply(line.text, files = line.files, viewer = fileViewer)
                            }
                        }
                    }
                    if (liveExecution) item("execution-live") {
                        pc.execution.live?.let { ExecutionProgress(it) }
                    }
                    if (hasLiveReply) item("live-reply") {
                        AssistantReply(pc.liveText, streaming = true)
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
            if (showJump && !followLatest) Surface(onClick = { scope.launch { jumpToEnd(); followLatest = true } },
                modifier = Modifier.align(Alignment.BottomEnd).padding(end = 14.dp, bottom = bottomPad + 5.dp).size(46.dp),
                shape = CircleShape, shadowElevation = 4.dp) {
                Box(contentAlignment = Alignment.Center) { MomentumIcon(MomentumGlyph.Latest, "回到最新消息") }
            }
            if (pc != null && picker != Picker.Permission) {
                SettingFeedback(pc, Modifier.align(Alignment.BottomCenter)
                    .padding(start = 14.dp, end = if (showJump && !followLatest) 70.dp else 14.dp, bottom = bottomPad + 6.dp))
            }
        }
        Column(Modifier.align(Alignment.TopCenter).fillMaxWidth().onSizeChanged { headerPx = it.height }) {
            PageHeader(title, onHome, onProjects, pc) {
                restoreIme = imeVisible
                pc?.dismissSettingNotice()
                picker = Picker.Permission
            }
            if (pc != null && (!pc.online || pc.unavailable || pc.sendUnconfirmed)) {
                Surface(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), shape = MomShape.item,
                    color = MaterialTheme.colorScheme.surface, shadowElevation = 3.dp) {
                    Column {
                        if (!pc.online || pc.unavailable) ConnectionNotice(pc)
                        if (pc.sendUnconfirmed) Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 4.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Text("上次发送未确认，草稿已保留。请先检查会话记录。", Modifier.weight(1f),
                                style = MaterialTheme.typography.bodySmall)
                            TextButton(onClick = pc::acknowledgeUnconfirmed, enabled = pc.online && !pc.busy) { Text("已检查") }
                        }
                    }
                }
            }
        }
        val pending = pc?.question
        val footer = Modifier.align(Alignment.BottomCenter).widthIn(max = 760.dp).fillMaxWidth()
            .onSizeChanged { footerPx = it.height }
        if (pending != null && pc.online && !pc.unavailable) {
            BoxWithConstraints(footer.padding(bottom = 10.dp)) {
                QuestionCard(pc, pending, Modifier.heightIn(max = minOf(340.dp, maxHeight * .72f)))
            }
        } else Box(footer.padding(horizontal = 12.dp, vertical = 8.dp)) {
            // 等待回答时输入框会被问题卡替换。仅在编辑器仍挂载时恢复此前的输入焦点。
            LaunchedEffect(modelClosing, imeRequested, picker) {
                if (picker != null) return@LaunchedEffect
                if (modelClosing) delay(MomMotion.fadeMillis.toLong())
                if (imeRequested && (pc == null || pc.online && !pc.unavailable && pc.question == null)) {
                    withFrameNanos { }
                    editorFocus.requestFocus()
                    keyboard?.show()
                }
                imeRequested = false
                modelClosing = false
            }
            Composer(draft, onDraft, "输入消息", "发送", onAction = {
                if (pc == null && attachments.isNotEmpty()) {
                    val summary = attachments.joinToString(" ") { attachmentLabel(it) }
                    onDraft(listOf(draft.trim(), summary).filter { it.isNotBlank() }.joinToString("\n"), null)
                    demoAttachments = emptyList()
                }
                onSend()
                attachmentNotice = null
            }, attachments = attachments,
                notice = pc?.uploadProgress?.let { if (it < 100) "正在传输附件 · $it%" else "等待电脑确认…" }
                    ?: if (readingAttachments) "正在读取附件…" else attachmentNotice,
                reading = readingAttachments,
                onPick = { kind ->
                    if (readingAttachments) return@Composer
                    attachmentNotice = null
                    if (attachments.size >= MAX_ATTACHMENT_COUNT) {
                        attachmentNotice = "单次最多发送 $MAX_ATTACHMENT_COUNT 个附件"
                    } else {
                        pickingFor = attachmentOwner()
                        try {
                            if (kind == AttachmentKind.Image) imagePicker.launch(IMAGE_MIME_TYPES)
                            else documentPicker.launch(DOCUMENT_MIME_TYPES)
                        } catch (_: android.content.ActivityNotFoundException) {
                            pickingFor = null
                            attachmentNotice = "无法打开系统文件选择器"
                        }
                    }
                },
                onRemoveAttachment = { id ->
                    applyAttachments(attachments.filterNot { it.id == id })
                    attachmentNotice = null
                },
                editorFocus = editorFocus,
                selection = selection, onSelection = { selection = it },
                holdEditor = holdEditor,
                actionEnabled = pc == null || (pc.online && !pc.unavailable && !pc.busy && !pc.sendUnconfirmed)) { inputHeight ->
                OptionBar(options, pc, editorHeightPx = inputHeight,
                    modelExpanded = picker == Picker.Model, anchorReady = anchorReady,
                    available = pc == null || (pc.online && !pc.busy && !pc.unavailable),
                    onPick = { next ->
                        if (picker == next) {
                            closePicker()
                        } else {
                            if (picker == null) restoreIme = imeVisible || imeRequested
                            imeRequested = false
                            modelClosing = false
                            pc?.dismissSettingNotice()
                            picker = next
                            if (next == Picker.Model) pc?.refreshModelCatalog()
                        }
                    },
                    onOptions = onOptions,
                    onModelClose = {
                        if (picker == Picker.Model) {
                            modelClosing = true
                            closePicker()
                        }
                    })
            }
        }
    }
}

@Composable
private fun SettingFeedback(pc: DesktopState, modifier: Modifier) {
    val notice = pc.settingNotice
    LaunchedEffect(notice) {
        if (notice != null && !notice.failed) {
            delay(2600)
            if (pc.settingNotice === notice) pc.dismissSettingNotice()
        }
    }
    // 反馈叠在消息区底部，出现和自动消失均不会改变列表视口高度与滚动锚点。
    androidx.compose.animation.AnimatedVisibility(visible = notice != null, modifier = modifier,
        enter = androidx.compose.animation.fadeIn(MomMotion.effects(quick = true)) +
            androidx.compose.animation.slideInVertically(MomMotion.track()) { it / 3 },
        exit = androidx.compose.animation.fadeOut(MomMotion.effects(quick = true))) {
        var current by remember { mutableStateOf(notice) }
        if (notice != null) SideEffect { current = notice }
        val feedback = notice ?: current ?: return@AnimatedVisibility
        val colors = MaterialTheme.colorScheme
        val tint = if (feedback.failed) colors.error else colors.primary
        val tone = androidx.compose.ui.graphics.lerp(colors.surface, tint, .08f)
        Surface(shape = MomShape.item, color = tone, shadowElevation = 3.dp,
            modifier = Modifier.widthIn(max = 460.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
            Row(Modifier.padding(start = 12.dp, end = if (feedback.failed) 2.dp else 14.dp).heightIn(min = 42.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                MomentumIcon(if (feedback.failed) MomentumGlyph.Activity else MomentumGlyph.Check, null, Modifier.size(17.dp), tint)
                Text(feedback.text, Modifier.weight(1f, fill = false).padding(vertical = 7.dp),
                    style = MaterialTheme.typography.bodySmall)
                if (feedback.failed) IconButton(onClick = pc::dismissSettingNotice) {
                    MomentumIcon(MomentumGlyph.Close, "关闭提示", Modifier.size(16.dp))
                }
            }
        }
    }
}
