package com.momentum.mobile

import android.os.Bundle
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.core.view.WindowCompat
import android.content.res.Configuration
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.lifecycle.ViewModel
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlin.math.roundToInt
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

class MainActivity : ComponentActivity() {
    private val desktop by viewModels<DesktopState>()
    private val workspace by viewModels<WorkspaceState>()
    private val updates by viewModels<UpdateCenter>()
    private var noticeRoute by mutableStateOf<String?>(null)
    private var buttonBackdrop = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) openFromNotification(intent)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
        setContent {
            MomentumTheme {
                val density = LocalDensity.current
                val nav = WindowInsets.navigationBars.getBottom(density)
                val buttons = WindowInsets.tappableElement.getBottom(density)
                val protectButtons = Build.VERSION.SDK_INT >= 29 && !isSystemInDarkTheme() &&
                    buttons > 0 && nav >= with(density) { 34.dp.roundToPx() }
                SideEffect {
                    if (buttonBackdrop != protectButtons) {
                        buttonBackdrop = protectButtons
                        updateSystemBars()
                    }
                }
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    Box(Modifier.fillMaxSize()) {
                        Workspace(workspace, noticeRoute, { noticeRoute = null }, desktop, updates)
                        // 部分系统即使收到浅色导航栏标志也仍画白键。仅为可点击的三键区铺渐变，
                        // 状态栏、手势条、内容和输入框都不加遮罩。
                        if (protectButtons) Spacer(Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                            .height(with(density) { nav.toDp() }).background(Brush.verticalGradient(
                                0f to Color.Transparent, .34f to Color(0x98403B51), 1f to Color(0xAD39354A))))
                    }
                }
            }
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) updateSystemBars()
    }

    private fun updateSystemBars() {
        // 从扫码窗口、权限弹层或输入法返回后再次同步系统图标，浅色三键导航保持可读。
        val light = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK != Configuration.UI_MODE_NIGHT_YES
        val bars = WindowCompat.getInsetsController(window, window.decorView)
        bars.isAppearanceLightStatusBars = light
        if (Build.VERSION.SDK_INT >= 26) bars.isAppearanceLightNavigationBars = light && !buttonBackdrop
    }

    override fun onStart() {
        super.onStart()
        desktop.setForeground(true)
    }

    override fun onPause() {
        // 快速切后台再回来可能只有 pause/resume。限时授权正文须在失焦时就移除。
        desktop.assistant.inForeground(false)
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        desktop.assistant.inForeground(true)
    }

    override fun onStop() {
        desktop.setForeground(false)
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        openFromNotification(intent)
    }

    private fun openFromNotification(intent: Intent) {
        if (intent.action == TASK_OPEN) {
            noticeRoute = intent.data?.lastPathSegment
            intent.action = null
            intent.data = null
        }
        if (BuildConfig.QA_FIXTURES) {
            intent.getStringExtra("qaPairingUri")?.let {
                intent.removeExtra("qaPairingUri")
                desktop.connect(it)
            }
        }
    }
}

class WorkspaceState : ViewModel() {
    private val options = mutableStateMapOf<String, ChatOptions>()

    fun options(project: String) = options[project] ?: ChatOptions()
    fun configure(project: String, value: ChatOptions) {
        options[project] = value
    }
    private val drafts = mutableStateMapOf<String, String>()
    private val histories = mutableStateMapOf<String, List<String>>()

    fun draft(project: String) = drafts[project].orEmpty()
    fun messages(project: String) = histories[project].orEmpty()

    fun edit(project: String, value: String) {
        if (value.isEmpty()) drafts.remove(project) else drafts[project] = value
    }

    fun addTask(project: String, task: String) {
        if (task.isBlank()) return
        edit(project, listOfNotNull(drafts[project], task).joinToString("\n"))
    }

    fun send(project: String) {
        val text = draft(project).trim()
        if (text.isEmpty()) return
        histories[project] = messages(project) + text
        drafts.remove(project)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Workspace(workspace: WorkspaceState, noticeRoute: String?, handled: () -> Unit, desktop: DesktopState,
                      updates: UpdateCenter) {
    val pager = rememberPagerState(initialPage = Tab.Projects.ordinal, pageCount = { tabPageCount })
    val tab by remember(pager) { derivedStateOf { pageTab(pager.settledPage) } }
    val scope = rememberCoroutineScope()
    // 切换页面时保留滚动位置和卡片展开程度。
    val profileScroll = rememberScrollState()
    val deck = rememberSaveable(saver = androidx.compose.runtime.saveable.Saver<DeckMotion, Boolean>(
        save = { it.targetOpen }, restore = { DeckMotion(it) })) { DeckMotion() }
    var viewingDocuments by remember { mutableStateOf(false) }
    var choosing by rememberSaveable { mutableStateOf(false) }
    var folderView by rememberSaveable { mutableStateOf(FolderView.Projects) }
    var conversation by rememberSaveable { mutableStateOf<String?>(null) }
    val active = conversation
    val homeVisible = tab == Tab.Projects && active == null && desktop.session == null
    var devices by rememberSaveable { mutableStateOf(false) }
    var pickingProject by rememberSaveable { mutableStateOf(false) }
    val hasChat = active != null || desktop.session != null
    val chatVisible = tab == Tab.Projects && hasChat
    val pageInteractive = !choosing && !devices && !pickingProject && desktop.error == null
    // 搜索键盘只属于侧栏，不能改变背后首页的卡片高度和底栏位置。
    val pageHasEditor = !choosing && (chatVisible || tab == Tab.Mlin)
    val editingPage = pageHasEditor && WindowInsets.isImeVisible
    // 对话里的横滚代码、选区和抽屉先处理手势。底栏始终可显式切页。
    val canSlide = pageInteractive && !editingPage && !chatVisible
    LaunchedEffect(tab, chatVisible) { if (tab != Tab.Mlin || chatVisible) viewingDocuments = false }
    LaunchedEffect(homeVisible) { if (!homeVisible) deck.leavePage() }
    LaunchedEffect(homeVisible, choosing, devices) { desktop.setHomeVisible(homeVisible && !choosing && !devices) }
    if (devices) DeviceSheet(desktop) { devices = false }
    desktop.error?.let { message ->
        AlertDialog(onDismissRequest = { desktop.error = null }, title = { Text("电脑连接") },
            text = { Text(message) }, confirmButton = { TextButton(onClick = { desktop.error = null }) { Text("知道了") } })
    }
    val focus = androidx.compose.ui.platform.LocalFocusManager.current
    fun selectTab(next: Tab, animate: Boolean = true) {
        focus.clearFocus()
        if (!animate) {
            pager.requestScrollToPage(next.ordinal)
            return
        }
        scope.launch { pager.animateScrollToPage(next.ordinal, animationSpec = MomMotion.track()) }
    }
    LaunchedEffect(noticeRoute, desktop.deviceReady, desktop.online, desktop.paired, desktop.busy) {
        val ticket = noticeRoute ?: return@LaunchedEffect
        if (!desktop.deviceReady) return@LaunchedEffect
        if (!desktop.paired) { handled(); return@LaunchedEffect }
        if (!desktop.online || desktop.busy) return@LaunchedEffect
        val route = desktop.notifications.resolve(ticket)
        handled()
        if (route == null) return@LaunchedEffect
        val target = desktop.projects.find { it.id == route.projectId }
        if (target == null) { desktop.error = "该项目当前不可访问"; return@LaunchedEffect }
        val item = desktop.folderItems(target.id)?.find { it.id == route.sessionId } ?: PcItem(route.sessionId, "任务会话")
        desktop.openFromFolder(target, item) {
            choosing = false
            devices = false
            pickingProject = false
            selectTab(Tab.Projects, animate = false)
            conversation = null
        }
    }
    fun browse(view: FolderView) {
        focus.clearFocus()
        folderView = view
        choosing = true
    }
    val openDrawer = { browse(FolderView.Projects) }
    val goHome = {
        desktop.leave()
        conversation = null
        choosing = false
        selectTab(Tab.Projects, animate = false)
    }
    BackHandler(enabled = desktop.session != null || active != null || choosing || tab != Tab.Projects) {
        when {
            choosing -> { choosing = false }
            chatVisible -> {
                desktop.rememberDrawerProject()
                goHome()
                openDrawer()
            }
            else -> selectTab(Tab.Projects)
        }
    }
    val openRemote: (PcItem, PcItem) -> Unit = { target, item ->
        desktop.openFromFolder(target, item) {
            pickingProject = false
            choosing = false
            conversation = null
            selectTab(Tab.Projects, animate = false)
        }
    }
    val newChat = { focus.clearFocus(); pickingProject = true }
    if (pickingProject) ProjectPicker(desktop, { pickingProject = false }, openRemote)
    val current = when (tab) {
        Tab.Projects -> desktop.project?.id ?: active
        Tab.Mlin -> "Mlin"
        Tab.Profile -> null
    }
    ProjectDrawer(choosing, current, desktop, view = folderView, onClose = { choosing = false },
        profileSelected = tab == Tab.Profile, onCreate = newChat,
        enableChatSwipe = chatVisible && pageInteractive, onOpen = openDrawer,
        homePager = pager.takeIf { homeVisible && canSlide && !viewingDocuments },
        onConnect = { choosing = false; devices = true },
        onHome = goHome,
        onProfile = { selectTab(Tab.Profile, animate = false); choosing = false },
        onRemote = openRemote,
        onProject = { name ->
            if (name == "Mlin") {
                selectTab(Tab.Mlin, animate = false)
            } else if (BuildConfig.QA_FIXTURES) {
                desktop.leave()
                conversation = name
                selectTab(Tab.Projects, animate = false)
            }
            choosing = false
        }) { drawerGesture ->
        val colors = MaterialTheme.colorScheme
        val backdrop = remember(colors) { Brush.verticalGradient(listOf(
            androidx.compose.ui.graphics.lerp(colors.background, colors.primaryContainer, .36f),
            colors.background)) }
        // 原渐变的下半屏是纯底色，直接复用最外层 Surface。仍从状态栏起绘制。
        if (!hasChat) Spacer(Modifier.fillMaxWidth().fillMaxHeight(.5f).graphicsLayer {
            compositingStrategy = androidx.compose.ui.graphics.CompositingStrategy.ModulateAlpha
            alpha = homeTint(pager.currentPage, pager.currentPageOffsetFraction)
        }.background(backdrop))
        Column(Modifier.fillMaxSize()
            .windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout))
            .then(if (pageHasEditor) Modifier.imePadding() else Modifier),
            horizontalAlignment = Alignment.CenterHorizontally) {
            MainTabs(pager, canSlide && !viewingDocuments,
                Modifier.weight(1f).fillMaxWidth().then(if (homeVisible) drawerGesture else Modifier)) { page, selected ->
                when (page) {
                    Tab.Projects -> when {
                        desktop.session != null -> DesktopPage(desktop, openDrawer, goHome, drawerGesture)
                        active != null -> key(active) {
                            ChatScreen(
                                title = active, messages = workspace.messages(active),
                                options = workspace.options(active), onOptions = { workspace.configure(active, it) },
                                draft = workspace.draft(active), onDraft = { text, _ -> workspace.edit(active, text) },
                                onSend = { workspace.send(active) },
                                onHome = goHome, onProjects = openDrawer, modifier = drawerGesture
                            )
                        }
                        else -> Home(desktop, selected && !choosing && !devices && !pickingProject,
                            openDrawer, { devices = true }, newChat, openRemote, deck)
                    }
                    Tab.Mlin -> AssistantPage(desktop, { devices = true }, openDrawer,
                        selected, viewingDocuments) { viewingDocuments = it }
                    Tab.Profile -> Profile(desktop, updates, { devices = true }, ::browse, profileScroll,
                        onCreate = { if (desktop.online) newChat() else devices = true })
                }
            }
            if (!editingPage) Navigation(tab, pager) {
                if (it == Tab.Projects && chatVisible && !pager.isScrollInProgress) openDrawer()
                else selectTab(it)
            }
        }
    }
}

@Composable
private fun Navigation(tab: Tab, pager: PagerState, onSelect: (Tab) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val feedback = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val settled = remember { Animatable(tab.ordinal.toFloat()) }
    var finger by remember { mutableStateOf<Float?>(null) }
    var drop by remember { mutableStateOf<Tab?>(null) }
    val swiping by pager.interactionSource.collectIsDraggedAsState()
    var drift by remember { mutableFloatStateOf(0f) }
    val frames = rememberDockFrameHistory()
    var lensReady by remember(frames) { mutableStateOf(false) }
    val holding by remember { derivedStateOf { finger != null } }
    val selected by rememberUpdatedState(tab)
    val action by rememberUpdatedState(onSelect)
    val preview by remember(pager) { derivedStateOf {
        finger?.let { Tab.entries[it.roundToInt().coerceIn(0, 2)] } ?: drop ?: pageTab(pager.currentPage)
    } }
    val allowLift = holding && (Build.VERSION.SDK_INT < 26 || android.animation.ValueAnimator.areAnimatorsEnabled())
    val lift = animateFloatAsState(if (allowLift) 1f else 0f, MomMotion.press(), label = "底栏玻璃抬起")
    val position = { finger ?: if (drop != null) settled.value else dockPagePosition(pager.currentPage, pager.currentPageOffsetFraction) }
    // 位置直接跟手；形变只影响绘制，不让每个 MOVE 重新组合整条导航栏。
    val stretch = remember { Animatable(0f) }
    LaunchedEffect(stretch) {
        snapshotFlow { drift }.drop(1).collectLatest { stretch.animateTo(it, MomMotion.track()) }
    }
    val inset = with(LocalDensity.current) { 10.dp.toPx() }
    // 按住底栏时以手指为准；松手从当前位置吸附，避免从首尾页反向跳回原来的选中项。
    LaunchedEffect(drop, holding, swiping) {
        val target = drop ?: return@LaunchedEffect
        if (!holding && !swiping) {
            settled.animateTo(target.ordinal.toFloat(), MomMotion.track())
            snapshotFlow { pager.isScrollInProgress }.first { !it }
        }
        drop = null
    }
    // 读取逐帧位置只发生在底栏绘制阶段，页面只在用户松手时切换一次。
    val labelRoom = with(LocalDensity.current) { (14.sp.toDp() - 14.dp).coerceAtLeast(0.dp) }
    Row(Modifier.padding(horizontal = 14.dp).widthIn(max = 376.dp).fillMaxWidth().height(72.dp + labelRoom)
        .selectableGroup().pointerInput(inset, frames) {
            val velocity = VelocityTracker()
            var lastTime = 0L
            fun move(px: Float, time: Long) {
                val slot = dockPosition(px, size.width.toFloat(), inset)
                val last = finger
                if (last == null || last.roundToInt() != slot.roundToInt())
                    feedback.performHapticFeedback(HapticFeedbackType.LongPress)
                if (last != null && time > lastTime) drift = dockStretch(slot - last, time - lastTime)
                lastTime = time
                finger = slot
                velocity.addPosition(time, androidx.compose.ui.geometry.Offset(slot,0f))
            }
            fun release(commit: Boolean) {
                val current = finger ?: return
                val destination = dockDestination(current, velocity.calculateVelocity().x)
                scope.launch(start = CoroutineStart.UNDISPATCHED) {
                    settled.snapTo(current)
                    drop = if (commit) Tab.entries[destination] else selected
                    if (commit && (destination != selected.ordinal || pager.isScrollInProgress)) {
                        action(Tab.entries[destination])
                    }
                    drift = 0f
                    finger = null
                }
            }
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val held = awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
                // 每次长按只判定一次，不在移动过程中来回切换材质。
                lensReady = frames.ready
                if (BuildConfig.QA_FIXTURES) android.util.Log.i("MomentumDock", frames.diagnostic())
                velocity.resetTracking()
                move(held.position.x, held.uptimeMillis)
                var commit = false
                try {
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        val change = event.changes.firstOrNull { it.id == held.id } ?: break
                        if (change.isConsumed || event.changes.count { it.pressed } > 1) break
                        // 系统可合并 MOVE，必须使用 UP 里的最终落点，不能拿上一帧的高亮代替。
                        val up = change.changedToUpIgnoreConsumed()
                        move(change.position.x, change.uptimeMillis)
                        change.consume()
                        if (up) {
                            commit = change.position.y in (-size.height.toFloat())..(size.height * 2f)
                            break
                        }
                    }
                } finally { release(commit) }
            }
        }
        .dockLens(isSystemInDarkTheme(), colors.surface, colors.primaryContainer, colors.outline, colors.primary,
            holding = holding, ready = lensReady,
            position = position,
            lift = { lift.value }, stretch = { stretch.value })
        .padding(horizontal = 10.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Tab.entries.forEach { item ->
            val interaction = remember(item) { MutableInteractionSource() }
            Box(Modifier.weight(1f).fillMaxHeight().clip(MomShape.capsule).momPress(interaction)
                .selectable(selected = item == tab, interactionSource = interaction,
                    indication = null, role = Role.Tab, onClick = {
                        if (item != tab || pager.isScrollInProgress || item == Tab.Projects) {
                            drop = null
                            onSelect(item)
                        }
                    }),
                contentAlignment = Alignment.Center) {
                DockLabel(item, item == preview, position, lift)
            }
        }
    }
}

// 颜色动画和图标缩放局限在单个页签，避免刷新父级手势与镜头材质。
@Composable
private fun DockLabel(item: Tab, active: Boolean, position: () -> Float, lift: State<Float>) {
    val colors = MaterialTheme.colorScheme
    val tint = animateColorAsState(if (active) colors.primary else colors.onSurfaceVariant, MomMotion.effects(quick = true),
        label = "底栏图标颜色")
    val focusScale = animateFloatAsState(if (active) 1.02f else 1f, MomMotion.press(), label = "底栏图标抬起")
    Column(Modifier.graphicsLayer {
        val power = lift.value.coerceIn(0f, 1f)
        val proximity = if (power > .001f) power * dockMagnification(item.ordinal, position()) else 0f
        scaleX = focusScale.value + .125f * proximity
        scaleY = focusScale.value + .115f * proximity
        translationY = -1.dp.toPx() * proximity
    }, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        val icon = Modifier.size(21.dp)
        when (item) {
            Tab.Mlin -> Icon(painterResource(R.drawable.ic_mai), null, icon, tint.value)
            Tab.Projects -> MomentumIcon(MomentumGlyph.Chat, null, icon, tint.value)
            Tab.Profile -> MomentumIcon(MomentumGlyph.Grid, null, icon, tint.value)
        }
        Text(item.title, fontSize = 11.sp, lineHeight = 14.sp, maxLines = 1, color = tint.value,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium)
    }
}

@Composable
internal fun ProjectsButton(open: () -> Unit) {
    FilledIconButton(onClick = open, modifier = Modifier.size(48.dp),
        colors = IconButtonDefaults.filledIconButtonColors(containerColor = momentumFrostColor())) {
        MomentumIcon(MomentumGlyph.Menu, "浏览项目", Modifier.size(23.dp), MaterialTheme.colorScheme.onSurface)
    }
}
