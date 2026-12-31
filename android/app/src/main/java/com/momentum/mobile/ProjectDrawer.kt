package com.momentum.mobile

import android.net.Uri

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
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
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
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
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import kotlin.math.abs

internal enum class FolderView { Projects, Search, Drafts, Archives }

@Composable
internal fun ProjectDrawer(
    open: Boolean, current: String?, desktop: DesktopState, onClose: () -> Unit, view: FolderView,
    profileSelected: Boolean, onCreate: () -> Unit, enableChatSwipe: Boolean, homePager: PagerState?, onOpen: () -> Unit, onConnect: () -> Unit, onHome: () -> Unit,
    onProfile: () -> Unit, onRemote: (PcItem, PcItem) -> Unit, onProject: (String) -> Unit, content: @Composable (Modifier) -> Unit
) {
    val focus = LocalFocusManager.current
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    val ime = WindowInsets.ime
    val density = LocalDensity.current
    val colors = MaterialTheme.colorScheme
    // 浏览和搜索各自保留滚动锚点，关闭搜索时不重定位到第一行。
    val homeList = rememberLazyListState()
    val searchList = rememberLazyListState()
    var search by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var editing by remember { mutableStateOf<Pair<PcItem, PcItem>?>(null) }
    editing?.let { (project, row) ->
        if (open && desktop.paired && desktop.projects.any { it.id == project.id }) {
            SessionActions(desktop, project, row) { editing = null }
        } else LaunchedEffect(Unit) { editing = null }
    }
    fun closeSearch() {
        focus.clearFocus(force = true)
        keyboard?.hide()
        query = ""
        search = false
    }
    // 快速开合时，系统可能在输入框已经退出后才发来第一次 IME 显示通知。
    LaunchedEffect(open, search) {
        if (open && !search) snapshotFlow { ime.getBottom(density) > 0 }.collect { shown ->
            if (shown) keyboard?.hide()
        }
    }
    LaunchedEffect(open) {
        if (open && view == FolderView.Search) search = true
        if (!open && search) closeSearch()
        desktop.setDrawerVisible(open)
    }
    // Activity 已经提供主题底色。侧栏合拢时无需再把全屏背景涂两遍。
    BoxWithConstraints(Modifier.fillMaxSize().clipToBounds()) {
        val leftEdge = with(LocalDensity.current) { WindowInsets.safeDrawing.getLeft(this, androidx.compose.ui.unit.LayoutDirection.Ltr).toDp() }
        val width = ((maxWidth - leftEdge) * .84f).coerceAtMost(380.dp) + leftEdge
        val pixels = with(LocalDensity.current) { width.toPx().coerceAtLeast(1f) }
        val motion = remember { DrawerMotion(open) }
        val exposed by remember { derivedStateOf { motion.progress() > .001f } }
        val canOpen = enableChatSwipe || homePager != null
        LaunchedEffect(open, canOpen, motion.revision) {
            motion.settle(open, canOpen)
        }
        val latestOpen by rememberUpdatedState(onOpen)
        val latestClose by rememberUpdatedState(onClose)
        val pan = rememberDraggableState { delta -> motion.dragBy(delta / pixels) }
        fun finishSwipe(speed: Float) {
            val shouldOpen = motion.release(open, speed / pixels)
            if (shouldOpen != open) {
                focus.clearFocus()
                if (shouldOpen) {
                    keyboard?.hide()
                    latestOpen()
                } else latestClose()
            }
        }
        // 会话正文沿用子控件优先的手势，代码块横滚与输入框选区不被抽屉截走。
        fun slideGesture(enabled: Boolean): Modifier = Modifier.draggable(
            state = pan, enabled = enabled, orientation = Orientation.Horizontal,
            onDragStarted = { motion.begin(open) }, onDragStopped = { finishSwipe(it) })
        val swipe = slideGesture(open || (exposed && canOpen))
        val openSwipe = when {
            open -> Modifier
            homePager != null -> Modifier.homeDrawerPull(homePager, motion, pixels, ::finishSwipe)
            else -> slideGesture(enableChatSwipe)
        }
        Box(Modifier.fillMaxSize()
            .then(if (open) Modifier.clearAndSetSemantics {} else Modifier)) { content(openSwipe) }
        if (open || exposed) {
            // 全屏铺底，右侧留出独立的点击收起区域，不把正文、输入框和返回箭头推成一条。
            val underlay = androidx.compose.ui.graphics.lerp(colors.background, colors.primary, .1f)
            val shade = androidx.compose.ui.graphics.lerp(underlay, Color.Black, .24f)
            Box(Modifier.fillMaxSize().drawBehind {
                val amount = motion.progress()
                // 不透明侧栏覆盖的区域不用再铺一遍蒙层。为右侧的两个圆角保留背景。
                val left = (pixels * amount - 24.dp.toPx()).coerceAtLeast(0f)
                drawRect(shade.copy(alpha = amount), androidx.compose.ui.geometry.Offset(left, 0f),
                    androidx.compose.ui.geometry.Size(size.width - left, size.height))
            }
                .padding(start = width).semantics { contentDescription = "关闭项目侧栏" }
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {
                    focus.clearFocus(); onClose()
                }.then(swipe))
            Column(Modifier.width(width).fillMaxHeight()
                .graphicsLayer { translationX = pixels * (motion.progress() - 1f) }
                .clip(RoundedCornerShape(topEnd = 24.dp, bottomEnd = 24.dp)).then(swipe)
                // 仅有搜索编辑器时才保留键盘高度。快速取消时，迟到的 IME 动画不能再挤掉折叠列表。
                .background(colors.surface)
                .windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout))
                .then(if (open && search) Modifier.imePadding() else Modifier)
                .padding(horizontal = 14.dp)) {
                if (view == FolderView.Drafts || view == FolderView.Archives) {
                    SavedConversations(view, desktop, onClose, onConnect, onRemote, onProject)
                    return@Column
                }
                val focusSearch = remember { FocusRequester() }
                // 打开后固定项目顺序。切换会话、关闭侧栏的同一帧不让列表重新洗牌。
                var fromProject by remember { mutableStateOf(desktop.project?.id ?: desktop.drawerProjectId) }
                LaunchedEffect(open) {
                    if (open) fromProject = desktop.project?.id ?: desktop.drawerProjectId
                }
                // 从长列表打开对话时，抽屉第一次露出就显示当前项目，松手时不再跳回顶部。
                val browseList = if (fromProject == null) homeList else key(fromProject) { rememberLazyListState() }
                val listState = if (search) searchList else browseList
                LaunchedEffect(open, listState) {
                    if (open) {
                        snapshotFlow { listState.layoutInfo.visibleItemsInfo.map { it.key } }.collect { keys ->
                            // 滚动的每个像素都会刷新 layoutInfo。可见行真正变化后才解码项目标识。
                            desktop.setVisibleFolders(keys.mapNotNullTo(mutableSetOf(), ::folderIdFromKey))
                        }
                    }
                }
                val term = query.trim()
                val searching = search && term.isNotEmpty()
                var searchFolders by remember(term) { mutableStateOf(emptyMap<String,Boolean>()) }
                BackHandler(enabled = search && open) { closeSearch() }
                LaunchedEffect(search) { if (search) focusSearch.requestFocus() }
                var searchRetry by remember { mutableIntStateOf(0) }
                LaunchedEffect(open, searching, desktop.online, searchRetry) {
                    if (open && searching && desktop.online) desktop.fetchSearchTitles()
                }
                LaunchedEffect(search, term) { if (search) searchList.scrollToItem(0) }
                Row(Modifier.fillMaxWidth().heightIn(min = 68.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (search) {
                        OutlinedTextField(query, { query = it }, singleLine = true,
                            modifier = Modifier.weight(1f).focusRequester(focusSearch),
                            placeholder = { Text("搜索项目或会话", maxLines = 1, style = MaterialTheme.typography.bodyMedium) },
                            trailingIcon = if (query.isEmpty()) null else ({
                                IconButton(onClick = { query = "" }) {
                                    MomentumIcon(MomentumGlyph.Close, "清空搜索", Modifier.size(17.dp))
                                }
                            }), shape = MomShape.item)
                    } else {
                        Text("项目与会话", Modifier.weight(1f).padding(start = 10.dp), fontSize = 19.sp,
                            fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (desktop.online && desktop.projects.isNotEmpty()) {
                            IconButton(onClick = onCreate, enabled = desktop.canNavigate) {
                                MomentumIcon(MomentumGlyph.Compose, "新建会话", Modifier.size(22.dp))
                            }
                        }
                    }
                    if (search) {
                        TextButton(onClick = { closeSearch() }, contentPadding = PaddingValues(horizontal = 6.dp),
                            modifier = Modifier.widthIn(min = 48.dp).semantics { contentDescription = "结束搜索" }) {
                            Text("取消", maxLines = 1)
                        }
                    } else IconButton(onClick = { search = true }) {
                        MomentumIcon(MomentumGlyph.Search, "搜索项目", Modifier.size(22.dp))
                    }
                }
                val projects = if (desktop.paired) remember(desktop.projects, fromProject) {
                    prioritizeDrawerProject(desktop.projects, fromProject)
                } else if (BuildConfig.QA_FIXTURES)
                    listOf("Momentum", "Motide", "数码图鉴").map { PcItem(it, it) } else emptyList()
                val hits = if (!searching) emptyMap() else projects.associate { item ->
                    val rows = desktop.folderItems(item.id).orEmpty()
                    item.id to remember(rows, term) { rows.filter { it.name.contains(term, ignoreCase = true) } }
                }
                val results = if (!searching) projects else projects.filter {
                    it.name.contains(term, ignoreCase = true) || !hits[it.id].isNullOrEmpty()
                }
                val indexing = searching && desktop.online && (desktop.searchLoading ||
                    projects.any { desktop.isFolderLoading(it.id) && desktop.folderItems(it.id) == null })
                val incomplete = searching && desktop.online && desktop.searchPartial
                // 搜索切换、筛选和异步补齐都按同一份布局绘制。不能让旧会话单独穿过已换位的项目行。
                val reveal = remember { Animatable(1f) }
                LaunchedEffect(Unit) {
                    snapshotFlow { search }.drop(1).collectLatest {
                        reveal.snapTo(.82f)
                        reveal.animateTo(1f, MomMotion.effects(quick = true))
                    }
                }
                LazyColumn(Modifier.weight(1f).fillMaxWidth().graphicsLayer {
                    compositingStrategy = androidx.compose.ui.graphics.CompositingStrategy.ModulateAlpha
                    alpha = reveal.value
                }, state = listState) {
                    if (!search) {
                        item("home") { DrawerItem("首页", current == null && fromProject == null && !profileSelected, { MomentumIcon(MomentumGlyph.Home, null) }, onHome) }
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
                        Row(Modifier.fillMaxWidth().clip(MomShape.item).clickable(onClick = onConnect)
                            .heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                            Box(Modifier.size(7.dp).background(if (desktop.online) Color(0xFF269871) else colors.outline, MomShape.capsule))
                            Text(if (desktop.paired) desktop.name.ifBlank { "我的电脑" } else "示例工作区", Modifier.weight(1f),
                                maxLines = 1, overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.labelLarge, color = colors.onSurfaceVariant)
                            val status = when {
                                searching -> "匹配"
                                desktop.online -> "在线"
                                desktop.connecting -> "连接中"
                                desktop.paired -> "离线"
                                else -> ""
                            }
                            if (indexing) RunningDots("正在搜索会话") else Text(
                                listOf(status, "${results.size} 个项目").filter { it.isNotEmpty() }.joinToString(" · "),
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
                            val selectedProject = !profileSelected && current != "Mlin" && (fromProject ?: current) == project.id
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
                            val entries = if (searching && matching.isNotEmpty()) matching else desktop.folderItems(project.id)
                            val failure = desktop.folderFailed(project.id)
                            val short = !search && !failure && !entries.isNullOrEmpty() && entries.size <= 8
                            val sessionRow: @Composable (PcItem) -> Unit = { session ->
                                DrawerSessionRow(session, selectedProject && desktop.session?.id == session.id,
                                    enabled = expanded && desktop.canNavigate, opening = desktop.isOpening(project.id, session.id),
                                    running = desktop.online && session.running,
                                    menu = { focus.clearFocus(); editing = project to session }) {
                                    focus.clearFocus()
                                    onRemote(project, session)
                                }
                            }
                            // 少量会话整体裁切展开。搜索切换和长历史仍按稳定键惰性布局。
                            if (short) item(folderRowKey(project.id, "group")) {
                                androidx.compose.animation.AnimatedVisibility(visible = expanded, enter = expandVertically(MomMotion.effects(), Alignment.Top),
                                    exit = shrinkVertically(MomMotion.effects(quick = true), Alignment.Top)) {
                                    Column(if (expanded) Modifier else Modifier.clearAndSetSemantics {}) {
                                        entries.orEmpty().forEach { row -> key(row.id) { sessionRow(row) } }
                                        ArchiveToggle(project, desktop, false)
                                    }
                                }
                            }
                            if (expanded && !short) {
                                // 长列表无需先翻过全部会话才能恢复归档。
                                val archiveFirst = entries.orEmpty().size > 8
                                if (!search && archiveFirst) archiveSection(project, desktop, onRemote)
                                if (entries == null || entries.isEmpty() || failure) {
                                    item(folderRowKey(project.id, "status")) {
                                        if (failure) {
                                            TextButton(onClick = { desktop.retryFolder(project) }, enabled = desktop.online,
                                                modifier = Modifier.padding(start = sessionInset)) { Text("会话同步失败 · 重试") }
                                        } else {
                                            Text(when {
                                                !desktop.online && entries == null -> "等待连接恢复"
                                                entries == null || desktop.isFolderLoading(project.id) -> "正在加载会话…"
                                                else -> "暂无会话"
                                            }, Modifier.padding(start = sessionInset + folderGap, end = 8.dp, top = 8.dp, bottom = 12.dp),
                                                style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                                        }
                                    }
                                }
                                items(entries.orEmpty(), key = { folderRowKey(project.id, "session|${Uri.encode(it.id)}") }) { session ->
                                    sessionRow(session)
                                }
                                if (!search && !archiveFirst) archiveSection(project, desktop, onRemote)
                            } else if (expanded && desktop.archives.projectId == project.id) {
                                archiveSection(project, desktop, onRemote, showToggle = false)
                            }
                        }
                    }
                    // 失败的项目可能恰好被关键词滤掉，仍要允许只重试缺失的摘要。
                    if (incomplete && !indexing) item("partial-search") {
                        Row(Modifier.fillMaxWidth().padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("部分会话尚未同步", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                                color = colors.onSurfaceVariant)
                            TextButton(onClick = { searchRetry++ }) { Text("重新搜索") }
                        }
                    }
                    if (!desktop.paired && !BuildConfig.QA_FIXTURES) item("unpaired") {
                        Text("连接电脑后，这里会显示你的项目。", Modifier.padding(12.dp))
                    } else if (!incomplete && !indexing && results.isEmpty() && (!desktop.paired || desktop.online)) item("no-results") {
                        Text(if (searching) "没有匹配的项目或会话" else "在电脑端打开一个项目后，就能从这里继续。", Modifier.padding(12.dp))
                    }
                }
                HorizontalDivider()
                DrawerItem("更多", profileSelected, { MomentumIcon(MomentumGlyph.Grid, null) }, onProfile)
            }
        }
    }
}

internal fun prioritizeDrawerProject(rows: List<PcItem>, current: String?): List<PcItem> {
    val index = rows.indexOfFirst { it.id == current }
    return if (index <= 0) rows else rows.toMutableList().apply { add(0, removeAt(index)) }
}

internal enum class HomePull { Pending, Drawer, Content }

internal fun homePullDirection(dx: Float, dy: Float, slop: Float): HomePull = when {
    abs(dx) <= slop && abs(dy) <= slop -> HomePull.Pending
    dx > abs(dy) -> HomePull.Drawer
    else -> HomePull.Content
}

private fun PagerState.atHomeBoundary() = !isScrollInProgress && !canScrollBackward &&
    currentPage == Tab.Projects.ordinal && settledPage == currentPage

// 只在首页停稳后观察一次方向。向右超过阈值时先于 Pager 接管本次触摸，
// 其余方向立即退出。已经归属于抽屉的手势即使反向也只能收回抽屉。
private fun Modifier.homeDrawerPull(
    pager: PagerState, motion: DrawerMotion, pixels: Float, release: (Float) -> Unit
) = pointerInput(pager, motion, pixels) {
    val velocity = VelocityTracker()
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        if (BuildConfig.QA_FIXTURES && android.util.Log.isLoggable("MomentumSwipe", android.util.Log.DEBUG)) {
            android.util.Log.d("MomentumSwipe", "home=${pager.atHomeBoundary()} drawer=${(motion.progress() * 1000).toInt()}")
        }
        if (down.isConsumed || !pager.atHomeBoundary()) return@awaitEachGesture
        val slop = viewConfiguration.touchSlop
        velocity.resetTracking()
        velocity.addPosition(down.uptimeMillis, down.position)
        var claimed = false
        var completed = false
        try {
            while (true) {
                val change = awaitPointerEvent(PointerEventPass.Initial).changes.singleOrNull() ?: break
                if (change.id != down.id || change.isConsumed) break
                velocity.addPosition(change.uptimeMillis, change.position)
                if (!claimed) {
                    if (!change.pressed || !pager.atHomeBoundary()) break
                    val delta = change.position - down.position
                    when (homePullDirection(delta.x, delta.y, slop)) {
                        HomePull.Pending -> continue
                        HomePull.Content -> break
                        HomePull.Drawer -> {
                            claimed = true
                            motion.begin(false)
                            motion.dragBy((delta.x - slop) / pixels)
                        }
                    }
                } else {
                    motion.dragBy((change.position.x - change.previousPosition.x) / pixels)
                }
                completed = change.changedToUpIgnoreConsumed()
                change.consume()
                if (completed) break
            }
        } finally {
            if (claimed) {
                if (completed && pager.atHomeBoundary()) release(velocity.calculateVelocity().x)
                else motion.cancel()
            }
        }
    }
}

// 手势开始、松手分别触发一次动画交接。即使短拖在同一帧内结束，仍会从手指落点吸附回去。
@Stable
internal class DrawerMotion(open: Boolean) {
    private val slide = Animatable(if (open) 1f else 0f)
    private var drag by mutableStateOf<Float?>(null)
    private var origin: Boolean? = null
    private var speed = 0f
    var revision by mutableIntStateOf(0)
        private set

    fun progress() = (drag ?: slide.value).coerceIn(0f, 1f)

    fun begin(open: Boolean) {
        origin = open
        drag = progress()
        speed = 0f
        revision++
    }

    fun dragBy(delta: Float) {
        if (origin != null) drag = (progress() + delta).coerceIn(0f, 1f)
    }

    fun cancel() {
        if (origin == null) return
        origin = null
        speed = 0f
        revision++
    }

    fun release(open: Boolean, velocity: Float): Boolean {
        val from = origin ?: return open
        origin = null
        revision++
        if (open != from) return open
        val destination = drawerDestination(open, progress(), velocity)
        if (destination == (velocity > 0f)) speed = velocity.coerceIn(-4f, 4f)
        return destination
    }

    suspend fun settle(open: Boolean, canOpen: Boolean) {
        if (origin == open && (open || canOpen)) return
        // 返回键或页面切换可以先于手指结束拖动。旧手势松手时不能再次打开抽屉。
        origin = null
        drag?.let {
            slide.snapTo(it)
            drag = null
        }
        val target = if (open) 1f else 0f
        val velocity = speed
        speed = 0f
        if (slide.value != target) slide.animateTo(target, MomMotion.track(), initialVelocity = velocity)
    }
}

internal fun drawerDestination(open: Boolean, offset: Float, speed: Float): Boolean = when {
    // 刚超过系统阈值的短拖和已反向拉回起点的手势不能被残余速度带走。
    !open && offset < .05f -> false
    open && offset > .95f -> true
    speed > 1.15f -> true
    speed < -1.15f -> false
    else -> offset >= if (open) .70f else .35f
}

private fun folderRowKey(id: String, kind: String): String = "folder|${Uri.encode(id)}|$kind"

private fun folderIdFromKey(key: Any): String? = (key as? String)
    ?.takeIf { it.startsWith("folder|") }
    ?.substringAfter('|')?.substringBefore('|')?.let(Uri::decode)

// 文件夹和会话共用标题起点，状态统一放在右侧，不在文字前再留一列。
private val folderEdge = 10.dp
private val folderIconSize = 23.dp
private val folderGap = 12.dp
private val sessionInset = folderEdge + folderIconSize
private val trailingSize = 14.dp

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
            color = Color.Transparent,
            contentColor = colors.onSurface) {
            Row(Modifier.fillMaxWidth().heightIn(min = 49.dp).padding(horizontal = folderEdge),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(folderGap)) {
                MomentumIcon(if (expanded) MomentumGlyph.FolderOpen else MomentumGlyph.Folder,
                    contentDescription = null, modifier = Modifier.size(folderIconSize), tint = tint)
                Text(project.name, Modifier.weight(1f), fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    fontWeight = if (current || expanded) FontWeight.SemiBold else FontWeight.Medium,
                    color = if (current) colors.primary else colors.onSurface)
                val angle = animateFloatAsState(if (expanded) 90f else 0f, MomMotion.track(), label = "folder-chevron")
                MomentumIcon(MomentumGlyph.Chevron, null,
                    Modifier.size(trailingSize).graphicsLayer { rotationZ = angle.value }, colors.onSurfaceVariant)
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
private fun DrawerSessionRow(item: PcItem, selected: Boolean, enabled: Boolean, opening: Boolean, running: Boolean,
                             menu: () -> Unit, action: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val press = remember { MutableInteractionSource() }
    Surface(onClick = action, enabled = enabled, interactionSource = press,
        modifier = Modifier.fillMaxWidth().padding(start = sessionInset, top = 1.dp, bottom = 1.dp).momPress(press)
            .then(if (selected) Modifier.semantics { stateDescription = "当前会话" } else Modifier),
        shape = MomShape.item,
        color = if (selected) colors.primaryContainer else Color.Transparent,
        contentColor = if (selected) colors.onPrimaryContainer else colors.onSurface) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .padding(start = folderGap),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(item.name, Modifier.weight(1f), fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                color = if (selected) colors.onPrimaryContainer else colors.onSurfaceVariant)
            // 固定尾部宽度，运行状态变化不会改变标题宽度或省略位置。
            Box(Modifier.size(48.dp), Alignment.Center) {
                if (opening) RunningDots("正在加载会话", colors.primary)
                else if (item.awaitingInput && enabled) MomentumIcon(MomentumGlyph.Activity, "等待确认", Modifier.size(trailingSize), colors.secondary)
                else if (running) RunningDots("任务执行中", colors.primary)
                else IconButton(onClick = menu, enabled = enabled) {
                    MomentumIcon(MomentumGlyph.More, "${item.name}的操作", Modifier.size(trailingSize), colors.onSurfaceVariant)
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.SavedConversations(
    view: FolderView, desktop: DesktopState, close: () -> Unit, connect: () -> Unit,
    open: (PcItem, PcItem) -> Unit, choose: (String) -> Unit
) {
    val archived = view == FolderView.Archives
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(if (archived) "已归档" else "草稿", Modifier.weight(1f).padding(start = 10.dp),
            fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
        IconButton(onClick = close) { MomentumIcon(MomentumGlyph.Close, "关闭列表") }
    }
    LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
        if (!desktop.online) item {
            DrawerItem(if (desktop.paired) "重新连接" else "连接电脑", false,
                { MomentumIcon(MomentumGlyph.Devices, null) }, connect)
        } else if (archived) {
            if (desktop.projects.isEmpty()) item { Text("电脑上暂无项目", Modifier.padding(12.dp)) }
            desktop.projects.forEach { archiveSection(it, desktop, open, byProject = true) }
        } else {
            val drafts = desktop.draftTargets()
            val assistant = desktop.assistant
            val hasAssistant = assistant.granted && assistant.draft.isNotBlank()
            if (hasAssistant) item("assistant") {
                DrawerItem("Mlin", false, { Icon(painterResource(R.drawable.ic_mai), null) }) { choose("Mlin") }
            }
            if (!hasAssistant && drafts.isEmpty()) item {
                Text("暂无草稿。切换会话时，未发送的内容会留在手机上。", Modifier.padding(12.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            items(drafts, key = { (project, row) -> folderRowKey(project.id, "draft|" + Uri.encode(row.id)) }) { (project, row) ->
                ListItem(headlineContent = { Text(row.name, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                    supportingContent = { Text(project.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    modifier = Modifier.clip(MomShape.item).clickable(enabled = desktop.canNavigate) { open(project, row) })
            }
        }
    }
}

@Composable
private fun ArchiveToggle(project: PcItem, desktop: DesktopState, byProject: Boolean) {
    val archive = desktop.archives
    val expanded = archive.projectId == project.id
    val colors = MaterialTheme.colorScheme
    val angle = animateFloatAsState(if (expanded) 90f else 0f, MomMotion.track(), label = "展开归档")
    Row(Modifier.fillMaxWidth().padding(start = if (byProject) 0.dp else sessionInset).clip(MomShape.item)
        .clickable(enabled = desktop.online && archive.restoring == null) {
            if (expanded) archive.close() else archive.show(project.id)
        }.heightIn(min = 48.dp).padding(start = folderGap, end = folderEdge)
        .semantics { stateDescription = if (expanded) "已展开" else "已折叠" },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        Icon(painterResource(R.drawable.ic_archive_box), null, Modifier.size(16.dp), colors.onSurfaceVariant)
        Text(if (byProject) project.name else "已归档会话", Modifier.weight(1f), maxLines = 2,
            overflow = TextOverflow.Ellipsis, fontSize = if (byProject) 16.sp else 13.sp, color = colors.onSurfaceVariant)
        if (expanded && !archive.loading && archive.error == null) Text(archive.titles.size.toString(),
            style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
        MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(trailingSize).graphicsLayer { rotationZ = angle.value },
            colors.onSurfaceVariant)
    }
}

private fun LazyListScope.archiveSection(
    project: PcItem, desktop: DesktopState, open: (PcItem, PcItem) -> Unit, byProject: Boolean = false,
    showToggle: Boolean = true
) {
    val archive = desktop.archives
    if (showToggle) item(folderRowKey(project.id, "archives")) { ArchiveToggle(project, desktop, byProject) }
    if (archive.projectId != project.id) return
    if (archive.error != null || archive.loading || archive.titles.isEmpty()) {
        item(folderRowKey(project.id, "archive-status")) {
            val error = archive.error
            Row(Modifier.fillMaxWidth().padding(start = sessionInset + folderGap, end = folderEdge)
                .heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
                if (archive.loading) {
                    RunningDots("正在读取归档标题")
                    Spacer(Modifier.width(6.dp))
                }
                Text(error ?: if (archive.loading) "正在读取标题…" else "暂无已归档会话", Modifier.weight(1f),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (error != null) TextButton(onClick = { archive.show(project.id) }, enabled = desktop.online) { Text("刷新") }
            }
        }
    }
    items(archive.titles, key = { folderRowKey(project.id, "archive|" + Uri.encode(it.id)) }) { title ->
        val colors = MaterialTheme.colorScheme
        var confirm by remember { mutableStateOf(false) }
        val restoring = archive.restoring == title.id
        Surface(onClick = { confirm = true }, enabled = desktop.canNavigate && archive.restoring == null,
            modifier = Modifier.fillMaxWidth().padding(start = sessionInset, bottom = 3.dp),
            color = colors.surfaceVariant.copy(alpha = .43f), shape = MomShape.item) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = folderGap, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(title.title, Modifier.weight(1f), fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (restoring) RunningDots("正在恢复会话", colors.primary)
                else Text("恢复", color = colors.primary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            }
        }
        if (confirm) AlertDialog(onDismissRequest = { confirm = false },
            title = { Text("恢复此会话？") },
            text = { Text("电脑端将恢复「${title.title}」，确认后才会读取会话内容。") },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text("取消") } },
            confirmButton = { TextButton(enabled = desktop.canNavigate && archive.restoring == null, onClick = {
                confirm = false
                archive.restore(project.id, title) { desktop.afterRestore(project, title, open) }
            }) { Text("恢复并打开") } })
    }
}

@Composable
private fun DrawerItem(title: String, selected: Boolean, icon: @Composable () -> Unit, action: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Surface(onClick = action, shape = MomShape.item,
        color = if (selected) colors.primaryContainer else Color.Transparent,
        contentColor = if (selected) colors.onPrimaryContainer else colors.onSurface) {
        Row(Modifier.fillMaxWidth().heightIn(min = 50.dp).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            icon()
            Text(title, fontSize = 16.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProjectPicker(desktop: DesktopState, dismiss: () -> Unit, select: (PcItem, PcItem) -> Unit) {
    val colors = MaterialTheme.colorScheme
    ModalBottomSheet(onDismissRequest = dismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.surface) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 16.dp)) {
            Text("新建会话", fontSize = 21.sp, fontWeight = FontWeight.SemiBold)
            Text(if (desktop.online) "选择一个项目" else "等待电脑重新连接", color = colors.onSurfaceVariant,
                modifier = Modifier.padding(top = 4.dp, bottom = 12.dp), style = MaterialTheme.typography.bodyMedium)
            var filter by remember { mutableStateOf("") }
            if (desktop.projects.size > 6 || filter.isNotEmpty()) {
                OutlinedTextField(filter, { filter = it }, modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
                    singleLine = true, shape = MomShape.item, placeholder = { Text("按名称搜索项目") },
                    leadingIcon = { MomentumIcon(MomentumGlyph.Search, null, Modifier.size(20.dp)) })
            }
            val visible = desktop.projects.filter { it.name.contains(filter.trim(), ignoreCase = true) }
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 420.dp)) {
                if (visible.isEmpty()) item {
                    Text(if (filter.isBlank()) "电脑端暂无项目" else "没有匹配的项目", Modifier.padding(12.dp))
                }
                items(visible, key = { it.id }) { project ->
                    Surface(onClick = { select(project, PcItem("", "新会话")) }, enabled = desktop.canNavigate,
                        color = Color.Transparent, shape = MomShape.item) {
                        Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(horizontal = 8.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            MomentumIcon(MomentumGlyph.Folder, null, Modifier.size(22.dp), colors.primary)
                            Text(project.name, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
                            MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(14.dp), colors.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}
