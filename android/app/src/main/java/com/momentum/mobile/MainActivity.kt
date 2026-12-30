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

private enum class Tab(val title: String) { Projects("首页"), Mlin("Mlin"), Profile("我的") }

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
    var tab by rememberSaveable { mutableStateOf(Tab.Projects) }
    val pages = androidx.compose.runtime.saveable.rememberSaveableStateHolder()
    var choosing by rememberSaveable { mutableStateOf(false) }
    var conversation by rememberSaveable { mutableStateOf<String?>(null) }
    val active = conversation
    val homeVisible = tab == Tab.Projects && active == null && desktop.session == null
    var devices by rememberSaveable { mutableStateOf(false) }
    var pickingProject by rememberSaveable { mutableStateOf(false) }
    var fromDrawer by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(homeVisible, choosing, devices) { desktop.setHomeVisible(homeVisible && !choosing && !devices) }
    if (devices) DeviceSheet(desktop) { devices = false }
    desktop.error?.let { message ->
        AlertDialog(onDismissRequest = { desktop.error = null }, title = { Text("电脑连接") },
            text = { Text(message) }, confirmButton = { TextButton(onClick = { desktop.error = null }) { Text("知道了") } })
    }
    val focus = androidx.compose.ui.platform.LocalFocusManager.current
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
            focus.clearFocus()
            choosing = false
            devices = false
            pickingProject = false
            fromDrawer = false
            tab = Tab.Projects
            conversation = null
        }
    }
    val openDrawer = {
        focus.clearFocus()
        choosing = true
    }
    val goHome = {
        focus.clearFocus()
        desktop.leave()
        conversation = null
        choosing = false
        tab = Tab.Projects
    }
    BackHandler(enabled = desktop.session != null || active != null || choosing || tab != Tab.Projects) {
        when {
            choosing -> { choosing = false }
            desktop.session != null -> { goHome(); choosing = fromDrawer }
            active != null -> conversation = null
            else -> tab = Tab.Projects
        }
    }
    val openRemote: (PcItem, PcItem) -> Unit = { target, item ->
        desktop.openFromFolder(target, item) {
            focus.clearFocus()
            pickingProject = false
            fromDrawer = choosing
            choosing = false
            conversation = null
            tab = Tab.Projects
        }
    }
    val newChat = { focus.clearFocus(); pickingProject = true }
    if (pickingProject) ProjectPicker(desktop, { pickingProject = false }, openRemote)
    ProjectDrawer(choosing, desktop.project?.id ?: active ?: if (tab == Tab.Mlin) "Mlin" else null, desktop, onClose = { choosing = false },
        profileSelected = tab == Tab.Profile, onCreate = newChat,
        enableHomeSwipe = homeVisible && !devices && !pickingProject && desktop.error == null, onOpen = openDrawer,
        onConnect = { choosing = false; devices = true },
        onHome = goHome,
        onProfile = { desktop.leave(); conversation = null; tab = Tab.Profile; choosing = false },
        onRemote = openRemote,
        onProject = { name ->
            desktop.leave()
            if (name == "Mlin") {
                conversation = null
                tab = Tab.Mlin
            } else if (BuildConfig.QA_FIXTURES) conversation = name
            choosing = false
        }) { drawerGesture ->
        val colors = MaterialTheme.colorScheme
        val backdrop = remember(colors) { Brush.verticalGradient(listOf(
            androidx.compose.ui.graphics.lerp(colors.background, colors.primaryContainer, .36f),
            colors.background, colors.background)) }
        // 只为可操作内容保留安全区，背景与抽屉都穿过状态栏和底部手势区。
        Column(Modifier.fillMaxSize().then(if (homeVisible) Modifier.background(backdrop) else Modifier)
            .windowInsetsPadding(WindowInsets.safeDrawing), horizontalAlignment = Alignment.CenterHorizontally) {
            if (desktop.session != null) {
                DesktopPage(desktop, openDrawer, goHome)
                return@Column
            }
            if (active != null) {
                key(active) {
                    ChatScreen(
                        title = active, messages = workspace.messages(active),
                        options = workspace.options(active), onOptions = { workspace.configure(active, it) },
                        draft = workspace.draft(active), onDraft = { workspace.edit(active, it) },
                        onSend = { workspace.send(active) },
                        onHome = goHome, onProjects = openDrawer
                    )
                }
                return@Column
            }
            pages.SaveableStateProvider(tab.name) {
                val entry = remember { Animatable(0f) }
                LaunchedEffect(Unit) { entry.animateTo(1f, MomMotion.track()) }
                // 水平抽屉手势只覆盖正文，避免在慢帧或长按边界截获底栏指针。
                Box(Modifier.weight(1f).fillMaxWidth().then(drawerGesture).graphicsLayer {
                    translationY = (1f - entry.value) * 10.dp.toPx()
                }) {
                    when (tab) {
                        Tab.Projects -> Home(desktop, !choosing && !devices && !pickingProject, openDrawer, { devices = true }, newChat, openRemote)
                        Tab.Mlin -> AssistantPage(desktop, { devices = true }, openDrawer)
                        Tab.Profile -> Profile(desktop, updates, { devices = true }, openDrawer) { tab = Tab.Mlin }
                    }
                }
            }
            if (!WindowInsets.isImeVisible) Navigation(tab) { desktop.cancelOpening(); tab = it }
        }
    }
}

@Composable
private fun Navigation(tab: Tab, onSelect: (Tab) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val feedback = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val settled = remember { Animatable(tab.ordinal.toFloat()) }
    var finger by remember { mutableStateOf<Float?>(null) }
    var drift by remember { mutableFloatStateOf(0f) }
    val holding by remember { derivedStateOf { finger != null } }
    val selected by rememberUpdatedState(tab)
    val action by rememberUpdatedState(onSelect)
    val preview by remember { derivedStateOf {
        finger?.let { Tab.entries[it.roundToInt().coerceIn(0, 2)] } ?: selected
    } }
    val lift = animateFloatAsState(if (holding) 1f else 0f, MomMotion.press(), label = "底栏玻璃抬起")
    val stretch = animateFloatAsState(drift, MomMotion.track(), label = "底栏玻璃形变")
    val inset = with(LocalDensity.current) { 10.dp.toPx() }
    LaunchedEffect(tab, holding) {
        if (!holding) settled.animateTo(tab.ordinal.toFloat(), MomMotion.track())
    }
    // 读取逐帧位置只发生在底栏绘制阶段，页面只在用户松手时切换一次。
    val labelRoom = with(LocalDensity.current) { (14.sp.toDp() - 14.dp).coerceAtLeast(0.dp) }
    Row(Modifier.padding(horizontal = 14.dp).widthIn(max = 376.dp).fillMaxWidth().height(72.dp + labelRoom)
        .selectableGroup().pointerInput(inset) {
            val velocity = VelocityTracker()
            fun move(px: Float, time: Long) {
                val slot = dockPosition(px, size.width.toFloat(), inset)
                val last = finger
                if (last == null || last.roundToInt() != slot.roundToInt())
                    feedback.performHapticFeedback(HapticFeedbackType.LongPress)
                if (last != null) drift = ((slot - last) * 6f).coerceIn(-1f, 1f)
                finger = slot
                velocity.addPosition(time, androidx.compose.ui.geometry.Offset(slot,0f))
            }
            fun release(commit: Boolean) {
                val current = finger ?: return
                val destination = dockDestination(current, velocity.calculateVelocity().x)
                scope.launch(start = CoroutineStart.UNDISPATCHED) {
                    settled.snapTo(current)
                    if (commit && destination != selected.ordinal) action(Tab.entries[destination])
                    drift = 0f
                    finger = null
                }
            }
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val held = awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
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
            holding = holding, position = { finger ?: settled.value }, lift = { lift.value }, stretch = { stretch.value })
        .padding(horizontal = 10.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Tab.entries.forEach { item ->
            val tint = animateColorAsState(if (item == preview) colors.primary else colors.onSurfaceVariant, MomMotion.effects(quick = true),
                label = "底栏图标颜色")
            val focusScale = animateFloatAsState(if (item != preview) 1f else if (holding) 1.09f else 1.02f,
                MomMotion.press(), label = "底栏图标抬起")
            val interaction = remember(item) { MutableInteractionSource() }
            Box(Modifier.weight(1f).fillMaxHeight().clip(MomShape.capsule).momPress(interaction)
                .selectable(selected = item == tab, interactionSource = interaction,
                    indication = null, role = Role.Tab, onClick = { if (item != tab) onSelect(item) }),
                contentAlignment = Alignment.Center) {
                Column(Modifier.graphicsLayer { scaleX = focusScale.value; scaleY = focusScale.value },
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    val icon = Modifier.size(21.dp)
                    when (item) {
                        Tab.Mlin -> Icon(painterResource(R.drawable.ic_mai), null, icon, tint.value)
                        Tab.Projects -> MomentumIcon(MomentumGlyph.Home, null, icon, tint.value)
                        Tab.Profile -> MomentumIcon(MomentumGlyph.Profile, null, icon, tint.value)
                    }
                    Text(item.title, fontSize = 11.sp, lineHeight = 14.sp, maxLines = 1, color = tint.value,
                        fontWeight = if (item == preview) FontWeight.SemiBold else FontWeight.Medium)
                }
            }
        }
    }
}

@Composable
internal fun ProjectsButton(open: () -> Unit) {
    FilledIconButton(onClick = open, modifier = Modifier.size(48.dp),
        colors = IconButtonDefaults.filledIconButtonColors(containerColor = momentumFrostColor())) {
        MomentumIcon(MomentumGlyph.Menu, "浏览项目", Modifier.size(23.dp), MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
fun PageHeader(title: String, onHome: () -> Unit, onProjects: () -> Unit, pc: DesktopState? = null) {
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        ProjectsButton(onProjects)
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (pc != null) {
                val projectName = pc.project?.name.orEmpty()
                val state = when {
                    pc.loadingConversation && pc.lines.isNotEmpty() -> "正在刷新"
                    !pc.online -> "连接中断"
                    pc.question != null -> "待回答"
                    pc.session?.running == true -> "执行中"
                    else -> null
                }
                Text(listOfNotNull(projectName, state).joinToString(" · "), style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (pc != null && pc.session?.running == true && pc.online && !pc.unavailable) {
            var stopping by remember { mutableStateOf(false) }
            TextButton(onClick = { stopping = true }, enabled = !pc.busy) { Text("停止") }
            if (stopping) AlertDialog(onDismissRequest = { stopping = false }, title = { Text("停止这次任务？") },
                text = { Text("电脑将中断当前回复并清空该会话的待发送队列。") },
                confirmButton = { TextButton(onClick = { stopping = false; pc.stopReply() }) { Text("停止任务") } },
                dismissButton = { TextButton(onClick = { stopping = false }) { Text("继续运行") } })
        }
        IconButton(onClick = onHome) { MomentumIcon(MomentumGlyph.Home, "回到首页", Modifier.size(22.dp)) }
    }
}
