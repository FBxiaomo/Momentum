package com.momentum.mobile

import android.net.Uri

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.animateColorAsState
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.activity.compose.BackHandler
import kotlinx.coroutines.launch
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.gestures.Orientation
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
    onProfile: () -> Unit, onRemote: (PcItem, PcItem) -> Unit, onProject: (String) -> Unit, content: @Composable (Modifier) -> Unit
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
        val scope = rememberCoroutineScope()
        val slide = remember { Animatable(if (open) 1f else 0f) }
        var drag by remember { mutableStateOf<Float?>(null) }
        val moving by remember { derivedStateOf { drag != null } }
        val exposed by remember { derivedStateOf { (drag ?: slide.value) > .001f } }
        fun progress() = (drag ?: slide.value).coerceIn(0f, 1f)
        LaunchedEffect(open, moving) {
            if (!moving) slide.animateTo(if (open) 1f else 0f, MomMotion.track())
        }
        val latestOpen by rememberUpdatedState(onOpen)
        val latestClose by rememberUpdatedState(onClose)
        val pan = rememberDraggableState { delta ->
            drag = (progress() + delta / pixels.coerceAtLeast(1f)).coerceIn(0f, 1f)
        }
        // 跟随手指时只移动两块图层，侧栏列表和聊天编辑器不参与逐帧重排。
        fun slideGesture(enabled: Boolean): Modifier = Modifier.draggable(
            state = pan, enabled = enabled, orientation = Orientation.Horizontal,
            onDragStarted = { drag = progress() },
            onDragStopped = { speed ->
                val at = progress()
                val shouldOpen = drawerDestination(open, at, speed / pixels.coerceAtLeast(1f))
                scope.launch {
                    slide.snapTo(at)
                    if (shouldOpen != open) {
                        focus.clearFocus()
                        if (shouldOpen) latestOpen() else latestClose()
                    }
                    drag = null
                }
            })
        val swipe = slideGesture(open)
        val openSwipe = slideGesture(enableHomeSwipe && !open)
        if (open || exposed) {
            Column(Modifier.width(width).fillMaxHeight().graphicsLayer {
                translationX = pixels * (progress() - 1f)
            }.clip(RoundedCornerShape(topEnd = 26.dp, bottomEnd = 26.dp)).then(swipe)
                .background(colors.surface).windowInsetsPadding(WindowInsets.safeDrawing)
                .padding(horizontal = 14.dp)) {
                var search by remember { mutableStateOf(false) }
                var query by remember { mutableStateOf("") }
                val focusSearch = remember { FocusRequester() }
                val term = query.trim()
                val searching = search && term.isNotEmpty()
                var searchFolders by remember(term) { mutableStateOf(emptyMap<String,Boolean>()) }
                BackHandler(enabled = search && open) { focus.clearFocus(); query = ""; search = false }
                LaunchedEffect(search) { if (search) focusSearch.requestFocus() }
                LaunchedEffect(open, searching, desktop.online) {
                    if (open && searching && desktop.online) desktop.fetchSearchTitles()
                }
                LaunchedEffect(term) { if (search) listState.scrollToItem(0) }
                Row(Modifier.fillMaxWidth().height(68.dp).padding(start = 10.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text("项目与会话", Modifier.weight(1f), fontSize = 21.sp, fontWeight = FontWeight.SemiBold)
                    IconButton(onClick = { if (search) focus.clearFocus(); search = !search; query = "" }) {
                        MomentumIcon(if (search) MomentumGlyph.Close else MomentumGlyph.Search,
                            if (search) "结束搜索" else "搜索项目")
                    }
                }
                if (search) OutlinedTextField(query, { query = it }, singleLine = true,
                    modifier = Modifier.fillMaxWidth().focusRequester(focusSearch), placeholder = { Text("搜索项目或会话") },
                    shape = MomShape.item)
                val projects = if (desktop.paired) desktop.projects else if (BuildConfig.QA_FIXTURES)
                    listOf("Momentum", "Motide", "数码图鉴").map { PcItem(it, it) } else emptyList()
                val hits = if (!searching) emptyMap() else projects.associate { item ->
                    item.id to desktop.folderItems(item.id).orEmpty().filter { it.name.contains(term, ignoreCase = true) }
                }
                val results = if (!searching) projects else projects.filter {
                    it.name.contains(term, ignoreCase = true) || !hits[it.id].isNullOrEmpty()
                }
                val indexing = searching && desktop.online && desktop.searchLoading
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
                    if (desktop.paired || BuildConfig.QA_FIXTURES) item("workspace-label") {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                            Box(Modifier.size(7.dp).background(if (desktop.online) Color(0xFF269871) else colors.outline, MomShape.capsule))
                            Text(if (desktop.paired) desktop.name else "示例工作区", Modifier.weight(1f),
                                maxLines = 1, overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.labelLarge, color = colors.onSurfaceVariant)
                            if (indexing) RunningDots("正在搜索会话") else Text(results.size.toString(),
                                style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
                        }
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
                            val matching = hits[project.id].orEmpty()
                            val expanded = if (searching) searchFolders[project.id] ?: matching.isNotEmpty()
                                else project.id in desktop.expandedProjects
                            val selectedProject = current == project.id
                            item(folderRowKey(project.id, "project")) {
                                FolderRow(project, expanded, selectedProject,
                                    canOpen = desktop.canNavigate, opening = desktop.isOpening(project.id, ""),
                                    toggle = {
                                        focus.clearFocus()
                                        if (searching) {
                                            searchFolders = searchFolders + (project.id to !expanded)
                                        } else desktop.toggleFolder(project)
                                    },
                                    create = { focus.clearFocus(); onRemote(project, PcItem("", "新会话")) })
                            }
                            if (expanded) {
                                val entries = if (searching && matching.isNotEmpty()) matching else desktop.folderItems(project.id)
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
                                        modifier = Modifier.animateItem(fadeInSpec = tween(MomMotion.fadeMillis),
                                            placementSpec = MomMotion.track(), fadeOutSpec = tween(MomMotionTokens.exitMillis)),
                                        enabled = desktop.canNavigate, opening = desktop.isOpening(project.id, session.id),
                                        running = desktop.online && session.running) {
                                        focus.clearFocus()
                                        onRemote(project, session)
                                    }
                                }
                            }
                        }
                    }
                    if (searching && desktop.searchPartial) item("partial-search") {
                        Text("部分会话同步失败，已显示可用结果。", Modifier.padding(12.dp),
                            style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                    }
                    if (!desktop.paired && !BuildConfig.QA_FIXTURES) item("unpaired") {
                        Text("连接电脑后，这里会显示你的项目。", Modifier.padding(12.dp))
                    } else if (!indexing && results.isEmpty() && (!desktop.paired || desktop.online)) item("no-results") {
                        Text(if (searching) "没有匹配的项目或会话" else "在电脑端打开一个项目后，就能从这里继续。", Modifier.padding(12.dp))
                    }
                }
                HorizontalDivider()
                DrawerItem("我的", false, { MomentumIcon(MomentumGlyph.Profile, null) }, onProfile)
            }
        }
        // Keep the original page at its full width and retain its editor and list state.
        Box(Modifier.fillMaxSize().graphicsLayer { translationX = (pixels + 7.dp.toPx()) * progress() }) {
            Surface(modifier = Modifier.fillMaxSize(),
                shape = if (exposed) RoundedCornerShape(topStart = 27.dp, bottomStart = 27.dp)
                    else androidx.compose.ui.graphics.RectangleShape,
                shadowElevation = 0.dp, color = colors.background) {
                Box(Modifier.fillMaxSize().then(if (open) Modifier.clearAndSetSemantics {} else Modifier)) { content(openSwipe) }
                if (open || exposed) {
                    Box(Modifier.fillMaxSize().drawBehind { drawRect(Color.Black.copy(alpha = .30f * progress())) }
                        .semantics { contentDescription = "关闭项目侧栏" }
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { focus.clearFocus(); onClose() }.then(swipe))
                }
            }
        }
    }
}

internal fun drawerDestination(open: Boolean, offset: Float, speed: Float): Boolean = when {
    speed > 1.15f -> true
    speed < -1.15f -> false
    else -> offset >= if (open) .70f else .35f
}

private fun folderRowKey(id: String, kind: String): String = "folder|${Uri.encode(id)}|$kind"

private fun folderIdFromKey(key: Any): String? = (key as? String)
    ?.takeIf { it.startsWith("folder|") }
    ?.substringAfter('|')?.substringBefore('|')?.let(Uri::decode)

@Composable
private fun FolderRow(project: PcItem, expanded: Boolean, current: Boolean, canOpen: Boolean, opening: Boolean,
    toggle: () -> Unit, create: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val press = remember { MutableInteractionSource() }
    val tint by animateColorAsState(if (expanded || current) colors.primary else colors.onSurfaceVariant,
        tween(MomMotion.fadeMillis), label = "展开项目")
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Surface(onClick = toggle, interactionSource = press,
            modifier = Modifier.weight(1f).momPress(press).semantics { stateDescription = if (expanded) "已展开" else "已折叠" },
            shape = MomShape.item,
            color = if (current) colors.primary.copy(alpha = .08f) else Color.Transparent,
            contentColor = colors.onSurface) {
            Row(Modifier.fillMaxWidth().heightIn(min = 49.dp).padding(horizontal = 10.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                MomentumIcon(if (expanded) MomentumGlyph.FolderOpen else MomentumGlyph.Folder,
                    contentDescription = null, modifier = Modifier.size(23.dp), tint = tint)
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
private fun DrawerSessionRow(item: PcItem, selected: Boolean, modifier: Modifier, enabled: Boolean, opening: Boolean, running: Boolean, action: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val press = remember { MutableInteractionSource() }
    Surface(onClick = action, enabled = enabled, interactionSource = press,
        modifier = modifier.momPress(press).fillMaxWidth().padding(start = 24.dp, end = 4.dp)
            .then(if (selected) Modifier.semantics { stateDescription = "当前会话" } else Modifier),
        shape = MomShape.item,
        color = if (selected) colors.primaryContainer else Color.Transparent,
        contentColor = if (selected) colors.onPrimaryContainer else colors.onSurface) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.width(13.dp), Alignment.Center) {
                if (opening) RunningDots("正在加载会话")
                else if (item.awaitingInput && enabled) MomentumIcon(MomentumGlyph.Activity, "等待确认", Modifier.size(14.dp), colors.secondary)
                else if (running) RunningDots("任务执行中")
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
