package com.momentum.mobile

import android.net.Uri

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.snap
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.flow.collect

@Composable
fun ProjectDrawer(
    open: Boolean, current: String?, desktop: DesktopState, onClose: () -> Unit,
    enableHomeSwipe: Boolean, onOpen: () -> Unit, onConnect: () -> Unit, onHome: () -> Unit,
    onProfile: () -> Unit, onRemote: (PcItem, PcItem) -> Unit, onProject: (String) -> Unit, content: @Composable () -> Unit
) {
    val focus = LocalFocusManager.current
    val colors = MaterialTheme.colorScheme
    val listState = rememberLazyListState()
    LaunchedEffect(open) {
        desktop.setDrawerVisible(open)
        if (open) {
            snapshotFlow {
                listState.layoutInfo.visibleItemsInfo.mapNotNull { folderIdFromKey(it.key) }.toSet()
            }.collect { desktop.setVisibleFolders(it) }
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize().clipToBounds().background(colors.surfaceVariant)) {
        val leftEdge = with(LocalDensity.current) { WindowInsets.safeDrawing.getLeft(this, androidx.compose.ui.unit.LayoutDirection.Ltr).toDp() }
        val width = ((maxWidth - leftEdge) * .84f).coerceAtMost(380.dp) + leftEdge
        val pixels = with(LocalDensity.current) { width.toPx() }
        var drag by remember(open) { mutableStateOf<Float?>(null) }
        val slide by animateFloatAsState(drag ?: if (open) 1f else 0f,
            if (drag != null) snap() else MomMotion.track(), label = "项目侧栏")
        val progress = (drag ?: slide).coerceIn(0f, 1f)
        val x = width * progress
        val gap = 7.dp * progress
        val visiblePage = (maxWidth - x - gap).coerceAtLeast(0.dp)
        val swipe = Modifier.draggable(
            state = rememberDraggableState { delta ->
                drag = ((drag ?: progress) + delta / pixels.coerceAtLeast(1f)).coerceIn(0f, 1f)
            },
            enabled = open, orientation = Orientation.Horizontal,
            onDragStopped = { speed ->
                if ((drag ?: progress) < .72f || speed < -pixels) onClose()
                drag = null
            }
        )
        val latestOpen by rememberUpdatedState(onOpen)
        // Horizontal recognition waits for touch slop and yields to vertical card scrolling.
        // Keeping the same pointer-input node during the drag avoids losing the ongoing gesture.
        val openSwipe = if (enableHomeSwipe && !open) Modifier.pointerInput(pixels) {
            detectHorizontalDragGestures(
                onDragStart = { drag = 0f },
                onDragCancel = { drag = null },
                onDragEnd = {
                    if ((drag ?: 0f) >= .35f) {
                        focus.clearFocus()
                        latestOpen()
                    }
                    drag = null
                }
            ) { change, delta ->
                drag = ((drag ?: 0f) + delta / pixels.coerceAtLeast(1f)).coerceIn(0f, 1f)
                change.consume()
            }
        } else Modifier
        if (open || progress > 0f) {
            Column(Modifier.offset(x = x - width).width(width).fillMaxHeight().clip(RoundedCornerShape(topEnd = 26.dp, bottomEnd = 26.dp)).then(swipe)
                .background(colors.surface).windowInsetsPadding(WindowInsets.safeDrawing)
                .padding(horizontal = 14.dp)) {
                var search by remember { mutableStateOf(false) }
                var query by remember { mutableStateOf("") }
                Row(Modifier.fillMaxWidth().height(68.dp).padding(start = 10.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text("项目与会话", Modifier.weight(1f), fontSize = 21.sp, fontWeight = FontWeight.SemiBold)
                    IconButton(onClick = { if (search) focus.clearFocus(); search = !search; query = "" }) {
                        MomentumIcon(if (search) MomentumGlyph.Close else MomentumGlyph.Search,
                            if (search) "结束搜索" else "搜索项目")
                    }
                }
                if (search) OutlinedTextField(query, { query = it }, singleLine = true,
                    modifier = Modifier.fillMaxWidth(), placeholder = { Text("输入项目名称") },
                    shape = MomShape.item)
                val projects = if (desktop.paired) desktop.projects else if (BuildConfig.DEBUG)
                    listOf("Momentum", "Motide", "数码图鉴").map { PcItem(it, it) } else emptyList()
                val results = projects.filter { it.name.contains(query.trim(), ignoreCase = true) }
                LazyColumn(Modifier.weight(1f), state = listState) {
                    if (!search) {
                        item("home") { DrawerItem("首页", current == null, { MomentumIcon(MomentumGlyph.Home, null) }, onHome) }
                        if (!desktop.online && !desktop.connecting) {
                            item("connect") { DrawerItem(if (desktop.paired) "重新连接" else "连接电脑", false,
                                { MomentumIcon(MomentumGlyph.Devices, null) }, onConnect) }
                        }
                        item("mlin") {
                            DrawerItem("Mlin", current == "Mlin", {
                                Icon(painterResource(R.drawable.ic_mai), null, Modifier.size(25.dp))
                            }) { onProject("Mlin") }
                        }
                        item("section-divider") { HorizontalDivider(Modifier.padding(vertical = 10.dp)) }
                    }
                    if (desktop.paired || BuildConfig.DEBUG) item("workspace-label") {
                        Text(if (desktop.paired) desktop.name else "示例工作区", Modifier.padding(12.dp),
                            style = MaterialTheme.typography.labelLarge, color = colors.onSurfaceVariant)
                    }
                    if (desktop.paired && !desktop.online) item("offline") {
                        Text(if (desktop.retrying) "连接中断，正在自动重连…" else if (desktop.connecting) "正在连接电脑…" else "电脑离线",
                            Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                            style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                    }
                    results.forEach { project ->
                        if (!desktop.paired) {
                            // Offline development examples have no registered desktop session list.
                            item("demo|${Uri.encode(project.id)}") {
                                DrawerItem(project.name, current == project.id, { MomentumIcon(MomentumGlyph.FolderOpen, null) }) {
                                    focus.clearFocus()
                                    onProject(project.name)
                                }
                            }
                        } else {
                            val expanded = project.id in desktop.expandedProjects
                            val selectedProject = current == project.id
                            item(folderRowKey(project.id, "project")) {
                                FolderRow(project, expanded, selectedProject,
                                    canOpen = desktop.canNavigate, opening = desktop.isOpening(project.id, ""),
                                    toggle = { focus.clearFocus(); desktop.toggleFolder(project) },
                                    create = { focus.clearFocus(); onRemote(project, PcItem("", "新会话")) })
                            }
                            if (expanded) {
                                val entries = desktop.folderItems(project.id)
                                val failure = desktop.folderFailed(project.id)
                                if (entries == null || entries.isEmpty() || failure) {
                                    item(folderRowKey(project.id, "status")) {
                                        if (failure) {
                                            TextButton(onClick = { desktop.retryFolder(project) }, enabled = desktop.online,
                                                modifier = Modifier.padding(start = 33.dp)) { Text("会话同步失败 · 重试") }
                                        } else {
                                            Text(when {
                                                !desktop.online && entries == null -> "等待连接恢复"
                                                entries == null || desktop.isFolderLoading(project.id) -> "正在加载会话…"
                                                else -> "暂无会话"
                                            }, Modifier.padding(start = 49.dp, end = 8.dp, top = 8.dp, bottom = 12.dp),
                                                style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                                        }
                                    }
                                }
                                items(entries.orEmpty(), key = { folderRowKey(project.id, "session|${Uri.encode(it.id)}") }) { session ->
                                    DrawerSessionRow(session, selectedProject && desktop.session?.id == session.id,
                                        enabled = desktop.canNavigate, opening = desktop.isOpening(project.id, session.id),
                                        running = desktop.online && session.running) {
                                        focus.clearFocus()
                                        onRemote(project, session)
                                    }
                                }
                            }
                        }
                    }
                    if (!desktop.paired && !BuildConfig.DEBUG) item("unpaired") {
                        Text("连接电脑后，这里会显示你的项目。", Modifier.padding(12.dp))
                    } else if (results.isEmpty() && (!desktop.paired || desktop.online)) item("no-results") {
                        Text("没有匹配的项目", Modifier.padding(12.dp))
                    }
                }
                HorizontalDivider()
                DrawerItem("我的", false, { MomentumIcon(MomentumGlyph.Profile, null) }, onProfile)
            }
        }
        // Keep the original page at its full width and retain its editor and list state.
        Box(Modifier.fillMaxSize().offset(x = x + gap)) {
            Surface(modifier = Modifier.fillMaxSize(),
                shape = RoundedCornerShape(topStart = 30.dp * progress, bottomStart = 30.dp * progress),
                shadowElevation = 0.dp, color = colors.background) {
                Box(Modifier.fillMaxSize().then(if (open) Modifier.clearAndSetSemantics {} else Modifier).then(openSwipe)) { content() }
                if (open || progress > 0f) {
                    Box(Modifier.fillMaxHeight().width(visiblePage).background(Color.Black.copy(alpha = .36f * progress))
                        .semantics { contentDescription = "关闭项目侧栏" }
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { focus.clearFocus(); onClose() }.then(swipe))
                }
            }
        }
    }
}

private fun folderRowKey(id: String, kind: String): String = "folder|${Uri.encode(id)}|$kind"

private fun folderIdFromKey(key: Any): String? = (key as? String)
    ?.takeIf { it.startsWith("folder|") }
    ?.substringAfter('|')?.substringBefore('|')?.let(Uri::decode)

@Composable
private fun FolderRow(project: PcItem, expanded: Boolean, current: Boolean, canOpen: Boolean, opening: Boolean,
    toggle: () -> Unit, create: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Surface(onClick = toggle,
            modifier = Modifier.weight(1f).semantics { stateDescription = if (expanded) "已展开" else "已折叠" },
            shape = MomShape.item,
            color = if (current) colors.primary.copy(alpha = .08f) else Color.Transparent,
            contentColor = colors.onSurface) {
            Row(Modifier.fillMaxWidth().heightIn(min = 49.dp).padding(horizontal = 10.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                MomentumIcon(if (expanded) MomentumGlyph.FolderOpen else MomentumGlyph.Folder,
                    contentDescription = null, modifier = Modifier.size(23.dp), tint = colors.onSurfaceVariant)
                Text(project.name, Modifier.weight(1f), fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val angle = animateFloatAsState(if (expanded) 90f else 0f, MomMotion.track(), label = "folder-chevron")
                MomentumIcon(MomentumGlyph.Chevron, null,
                    Modifier.size(14.dp).graphicsLayer { rotationZ = angle.value }, colors.onSurfaceVariant)
            }
        }
        // Like the desktop project row, new chat belongs to the project, not a second screen.
        // On a touch screen reveal it for expanded folders instead of relying on hover.
        if (expanded) {
            IconButton(onClick = create, enabled = canOpen, modifier = Modifier.size(48.dp)) {
                if (opening) RunningDots("正在新建会话") else MomentumIcon(MomentumGlyph.Compose, "${project.name}：新建会话", Modifier.size(22.dp), tint =
                    if (canOpen) colors.primary else colors.onSurfaceVariant.copy(alpha = .38f))
            }
        }
    }
}

@Composable
private fun DrawerSessionRow(item: PcItem, selected: Boolean, enabled: Boolean, opening: Boolean, running: Boolean, action: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Surface(onClick = action, enabled = enabled,
        modifier = Modifier.fillMaxWidth().padding(start = 24.dp, end = 4.dp)
            .then(if (selected) Modifier.semantics { stateDescription = "当前会话" } else Modifier),
        shape = MomShape.item,
        color = if (selected) colors.primaryContainer else Color.Transparent,
        contentColor = if (selected) colors.onPrimaryContainer else colors.onSurface) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.width(13.dp), Alignment.Center) {
                if (opening) RunningDots("正在加载会话") else if (running) RunningDots("任务执行中")
            }
            Text(item.name, Modifier.weight(1f), fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun DrawerItem(title: String, selected: Boolean, icon: @Composable () -> Unit, action: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Surface(onClick = action, shape = MomShape.item,
        color = if (selected) colors.primaryContainer else Color.Transparent,
        contentColor = if (selected) colors.onPrimaryContainer else colors.onSurface) {
        Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            icon()
            Text(title, fontSize = 17.sp)
        }
    }
}
