package com.momentum.mobile

import android.os.Bundle
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.lifecycle.ViewModel
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.graphics.Brush
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

class MainActivity : ComponentActivity() {
    private val desktop by viewModels<DesktopState>()
    private val workspace by viewModels<WorkspaceState>()
    private var noticeRoute by mutableStateOf<WorkRef?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) openFromNotification(intent)
        enableEdgeToEdge()
        setContent {
            MomentumTheme {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    Workspace(workspace, noticeRoute, { noticeRoute = null }, desktop)
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        desktop.setForeground(true)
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
            noticeRoute = desktop.notifications.resolve(intent.data?.lastPathSegment)
            intent.action = null
            intent.data = null
        }
        if (BuildConfig.DEBUG) {
            intent.getStringExtra("qaPairingUri")?.let {
                intent.removeExtra("qaPairingUri")
                desktop.connect(it)
            }
        }
    }
}

private enum class Tab(val title: String) { Projects("项目"), Mlin("Mlin"), Profile("我的") }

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
private fun Workspace(workspace: WorkspaceState, noticeRoute: WorkRef?, handled: () -> Unit, desktop: DesktopState) {
    var tab by rememberSaveable { mutableStateOf(Tab.Projects) }
    var choosing by rememberSaveable { mutableStateOf(false) }
    var conversation by rememberSaveable { mutableStateOf<String?>(null) }
    val active = conversation
    val homeVisible = tab == Tab.Projects && active == null && desktop.session == null
    var devices by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(homeVisible, choosing, devices) { desktop.setHomeVisible(homeVisible && !choosing && !devices) }
    if (devices) DeviceSheet(desktop) { devices = false }
    desktop.error?.let { message ->
        AlertDialog(onDismissRequest = { desktop.error = null }, title = { Text("电脑连接") },
            text = { Text(message) }, confirmButton = { TextButton(onClick = { desktop.error = null }) { Text("知道了") } })
    }
    val focus = androidx.compose.ui.platform.LocalFocusManager.current
    LaunchedEffect(noticeRoute, desktop.online, desktop.paired, desktop.busy) {
        val route = noticeRoute ?: return@LaunchedEffect
        if (!desktop.paired) { handled(); return@LaunchedEffect }
        if (!desktop.online || desktop.busy) return@LaunchedEffect
        handled()
        val target = desktop.projects.find { it.id == route.projectId }
        if (target == null) { desktop.error = "该项目当前不可访问"; return@LaunchedEffect }
        val item = desktop.folderItems(target.id)?.find { it.id == route.sessionId } ?: PcItem(route.sessionId, "任务会话")
        desktop.openFromFolder(target, item) {
            focus.clearFocus()
            choosing = false
            devices = false
            tab = Tab.Projects
            conversation = null
        }
    }
    val openDrawer = {
        focus.clearFocus()
        choosing = true
    }
    val backFromDesktop = {
        desktop.leave()
        choosing = true
        tab = Tab.Projects
    }
    BackHandler(enabled = desktop.session != null || active != null || choosing || tab != Tab.Projects) {
        when {
            choosing -> { choosing = false }
            desktop.session != null -> backFromDesktop()
            active != null -> conversation = null
            else -> tab = Tab.Projects
        }
    }
    val openRemote: (PcItem, PcItem) -> Unit = { target, item ->
        desktop.openFromFolder(target, item) {
            choosing = false
            conversation = null
            tab = Tab.Projects
        }
    }
    ProjectDrawer(choosing, desktop.project?.id ?: active, desktop, onClose = { choosing = false },
        enableHomeSwipe = homeVisible && !devices && desktop.error == null, onOpen = openDrawer,
        onConnect = { choosing = false; devices = true },
        onHome = { desktop.leave(); conversation = null; tab = Tab.Projects; choosing = false },
        onProfile = { desktop.leave(); conversation = null; tab = Tab.Profile; choosing = false },
        onRemote = openRemote,
        onProject = { name ->
            desktop.leave()
            conversation = name
            choosing = false
        }) {
        Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
            if (desktop.session != null) {
                DesktopPage(desktop, openDrawer, backFromDesktop)
                return@Column
            }
            if (active != null) {
                key(active) {
                    ChatScreen(
                        title = active, messages = workspace.messages(active),
                        options = workspace.options(active), onOptions = { workspace.configure(active, it) },
                        draft = workspace.draft(active), onDraft = { workspace.edit(active, it) },
                        onSend = { workspace.send(active) },
                        onBack = { conversation = null }, onProjects = openDrawer
                    )
                }
                return@Column
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (tab) {
                    Tab.Projects -> Home(desktop, !choosing && !devices, openDrawer, { devices = true }, openRemote)
                    Tab.Mlin -> Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center) {
                        Icon(painterResource(R.drawable.ic_mai), null, Modifier.size(58.dp))
                        Text("Mlin", fontSize = 24.sp, fontWeight = FontWeight.Medium)
                        TextButton(onClick = { conversation = "Mlin" }) { Text("打开示例对话") }
                    }
                    Tab.Profile -> Profile(desktop, { devices = true }) { tab = Tab.Mlin }
                }
            }
            if (!WindowInsets.isImeVisible) Navigation(tab) { desktop.cancelOpening(); tab = it }
        }
    }
}

@Composable
private fun Navigation(tab: Tab, onSelect: (Tab) -> Unit) {
    val colors = MaterialTheme.colorScheme
    Surface(Modifier.padding(horizontal = 28.dp, vertical = 9.dp).widthIn(max = 360.dp)
        .fillMaxWidth(), shape = MomShape.capsule, color = momentumFrostColor(),
        border = BorderStroke(1.dp, colors.outlineVariant.copy(alpha = .58f)), shadowElevation = 2.dp) {
        val feedback = LocalHapticFeedback.current
        var finger by remember { mutableStateOf<Float?>(null) }
        val action = rememberUpdatedState(onSelect)
        val preview = finger?.let { Tab.entries[(it * 3).toInt().coerceIn(0, 2)] } ?: tab
        val scale by animateFloatAsState(if (finger == null) 1f else 1.035f, MomMotion.press(), label = "长按")
        BoxWithConstraints(Modifier.padding(4.dp).selectableGroup().pointerInput(Unit) {
            fun move(px: Float) {
                val value = (px / size.width).coerceIn(0f, .9999f)
                if (finger == null || (value * 3).toInt() != ((finger ?: 0f) * 3).toInt())
                    feedback.performHapticFeedback(HapticFeedbackType.LongPress)
                finger = value
            }
            detectDragGesturesAfterLongPress(onDragStart = { move(it.x) },
                onDragCancel = { finger = null },
                onDragEnd = {
                    finger?.let { action.value(Tab.entries[(it * 3).toInt().coerceIn(0, 2)]) }
                    finger = null
                }) { change, _ -> change.consume(); move(change.position.x) }
        }) {
            val width = maxWidth / Tab.entries.size
            val target = width * (finger?.let { (it * 3f - .5f).coerceIn(0f, 2f) } ?: tab.ordinal.toFloat())
            val settled by animateDpAsState(target, if (finger != null) androidx.compose.animation.core.snap() else MomMotion.track(),
                label = "选中背景")
            val x = if (finger != null) target else settled
            val fill = remember(colors) { Brush.linearGradient(listOf(colors.primaryContainer,
                androidx.compose.ui.graphics.lerp(colors.primaryContainer, colors.secondaryContainer, .24f))) }
            Box(Modifier.offset(x = x).width(width).height(48.dp).graphicsLayer { scaleX = scale; scaleY = scale }
                .background(fill, MomShape.capsule))
            Row {
                Tab.entries.forEach { item ->
                    val tint by animateColorAsState(
                        if (item == preview) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                        label = "图标颜色"
                    )
                    val interaction = remember(item) { MutableInteractionSource() }
                    Box(Modifier.width(width).height(48.dp).clip(MomShape.capsule).momPress(interaction)
                        .selectable(selected = item == tab, interactionSource = interaction,
                            indication = androidx.compose.foundation.LocalIndication.current, role = Role.Tab, onClick = { onSelect(item) }),
                        contentAlignment = Alignment.Center) {
                        when (item) {
                            Tab.Mlin -> Icon(painterResource(R.drawable.ic_mai), item.title, tint = tint)
                            Tab.Projects -> MomentumIcon(MomentumGlyph.Folder, item.title, Modifier.size(27.dp), tint)
                            Tab.Profile -> MomentumIcon(MomentumGlyph.Profile, item.title, Modifier.size(27.dp), tint)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun PageHeader(title: String, onBack: () -> Unit, onProjects: () -> Unit) {
    Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) { MomentumIcon(MomentumGlyph.Back, "返回") }
        Text(title, fontWeight = FontWeight.Medium, fontSize = 17.sp, maxLines = 1,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        IconButton(onClick = onProjects) { MomentumIcon(MomentumGlyph.Menu, "浏览项目") }
    }
}
