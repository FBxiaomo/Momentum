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
import androidx.compose.foundation.background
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.*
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
import java.util.Calendar

class MainActivity : ComponentActivity() {
    private val desktop by viewModels<DesktopState>()
    private val workspace by viewModels<WorkspaceState>()
    private var previewNavigation by mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) openFromNotification(intent)
        enableEdgeToEdge()
        setContent {
            val dark = isSystemInDarkTheme()
            val colors = if (dark) darkColorScheme(
                primary = Color(0xFFB59BFF), background = Color(0xFF151518),
                surface = Color(0xFF222226), surfaceVariant = Color(0xFF333339)
            ) else lightColorScheme(
                primary = Color(0xFF7E5BEF), background = Color(0xFFF9F9FA),
                surface = Color.White, surfaceVariant = Color(0xFFEFEFF1)
            )
            MaterialTheme(colorScheme = colors) {
                Surface(Modifier.fillMaxSize(), color = colors.background) {
                    Workspace(workspace, previewNavigation, desktop)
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
        if (intent.action == TaskLivePreview.OPEN_ACTION) previewNavigation++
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
private fun Workspace(workspace: WorkspaceState, previewNavigation: Int, desktop: DesktopState) {
    var tab by rememberSaveable { mutableStateOf(Tab.Projects) }
    var choosing by rememberSaveable { mutableStateOf(false) }
    var conversation by rememberSaveable { mutableStateOf<String?>(null) }
    var homeDraft by rememberSaveable { mutableStateOf("") }
    val active = conversation
    var devices by rememberSaveable { mutableStateOf(false) }
    if (devices) DeviceSheet(desktop) { devices = false }
    desktop.error?.let { message ->
        AlertDialog(onDismissRequest = { desktop.error = null }, title = { Text("电脑连接") },
            text = { Text(message) }, confirmButton = { TextButton(onClick = { desktop.error = null }) { Text("知道了") } })
    }
    val focus = androidx.compose.ui.platform.LocalFocusManager.current
    LaunchedEffect(previewNavigation) {
        if (previewNavigation > 0) {
            focus.clearFocus()
            choosing = false
            tab = Tab.Projects
            desktop.leave()
            conversation = TaskLivePreview.PROJECT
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
            choosing -> choosing = false
            desktop.session != null -> backFromDesktop()
            active != null -> conversation = null
            else -> tab = Tab.Projects
        }
    }
    ProjectDrawer(choosing, desktop.project?.id ?: active, desktop, onClose = { choosing = false },
        onConnect = { choosing = false; devices = true },
        onHome = { desktop.leave(); conversation = null; tab = Tab.Projects; choosing = false },
        onProfile = { desktop.leave(); conversation = null; tab = Tab.Profile; choosing = false },
        onRemote = { target, item ->
            val transfer = if (item.id.isEmpty()) homeDraft else ""
            desktop.openFromFolder(target, item, transfer) {
                choosing = false
                conversation = null
                tab = Tab.Projects
                if (transfer.isNotBlank()) homeDraft = ""
            }
        },
        onProject = { name ->
            desktop.leave()
            if (active == null && homeDraft.isNotBlank() && name != "Mlin") {
                workspace.addTask(name, homeDraft)
                homeDraft = ""
            }
            conversation = name
            choosing = false
        }) {
        Column(Modifier.fillMaxSize()) {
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
                    Tab.Projects -> Home(homeDraft, { homeDraft = it }, openDrawer, { devices = true })
                    Tab.Mlin -> Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center) {
                        Icon(painterResource(R.drawable.ic_mai), null, Modifier.size(58.dp))
                        Text("Mlin", fontSize = 24.sp, fontWeight = FontWeight.Medium)
                        TextButton(onClick = { conversation = "Mlin" }) { Text("打开示例对话") }
                    }
                    Tab.Profile -> Profile(desktop, { devices = true }) { tab = Tab.Mlin }
                }
            }
            if (!WindowInsets.isImeVisible) Navigation(tab) { tab = it }
        }
    }
}

@Composable
private fun Navigation(tab: Tab, onSelect: (Tab) -> Unit) {
    Surface(Modifier.padding(horizontal = 24.dp, vertical = 12.dp).widthIn(max = 480.dp)
        .fillMaxWidth(), shape = CircleShape, shadowElevation = 5.dp) {
        val feedback = LocalHapticFeedback.current
        var finger by remember { mutableStateOf<Float?>(null) }
        val action = rememberUpdatedState(onSelect)
        val preview = finger?.let { Tab.entries[(it * 3).toInt().coerceIn(0, 2)] } ?: tab
        val scale by animateFloatAsState(if (finger == null) 1f else 1.09f, spring(.7f, 650f), label = "长按")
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
            val x by animateDpAsState(width * (finger?.let { (it * 3f - .5f).coerceIn(0f, 2f) } ?: tab.ordinal.toFloat()),
                spring(dampingRatio = 0.78f, stiffness = 900f), label = "选中背景")
            Box(Modifier.offset(x = x).width(width).height(52.dp).graphicsLayer { scaleX = scale; scaleY = scale }
                .background(MaterialTheme.colorScheme.surfaceVariant, CircleShape))
            Row {
                Tab.entries.forEach { item ->
                    val tint by animateColorAsState(
                        if (item == preview) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                        label = "图标颜色"
                    )
                    Box(Modifier.width(width).height(52.dp).clip(CircleShape)
                        .selectable(item == tab, role = Role.Tab, onClick = { onSelect(item) }),
                        contentAlignment = Alignment.Center) {
                        when (item) {
                            Tab.Mlin -> Icon(painterResource(R.drawable.ic_mai), item.title, tint = tint)
                            Tab.Projects -> Icon(Icons.Rounded.Folder, item.title, Modifier.size(27.dp), tint)
                            Tab.Profile -> Icon(Icons.Rounded.Person, item.title, Modifier.size(27.dp), tint)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Home(draft: String, onDraft: (String) -> Unit, projects: () -> Unit, devices: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(horizontal = 18.dp)) {
        Row(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            FilledIconButton(onClick = projects, modifier = Modifier.size(48.dp),
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = MaterialTheme.colorScheme.surface)) {
                Icon(Icons.Rounded.Menu, "浏览项目", tint = MaterialTheme.colorScheme.onSurface)
            }
            FilledIconButton(onClick = devices, modifier = Modifier.size(48.dp),
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = MaterialTheme.colorScheme.surface)) {
                Icon(Icons.Rounded.Devices, "设备管理", tint = MaterialTheme.colorScheme.onSurface)
            }
        }
        Column(Modifier.weight(1f).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center) {
            val hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
            Text(when (hour) { in 6..11 -> "早上好"; in 12..17 -> "下午好"; else -> "晚上好" },
                fontSize = 22.sp, fontWeight = FontWeight.Medium)
            Spacer(Modifier.height(5.dp))
            Text("今天想推进哪件事？", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 21.sp)
        }
        Composer(draft, onDraft, "写下你的任务", "选择项目", projects, projects)
    }
}

@Composable
fun PageHeader(title: String, onBack: () -> Unit, onProjects: () -> Unit) {
    Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "返回") }
        Text(title, fontWeight = FontWeight.Medium, fontSize = 17.sp, maxLines = 1,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        IconButton(onClick = onProjects) { Icon(Icons.Rounded.Menu, "浏览项目") }
    }
}

@Composable
private fun Profile(desktop: DesktopState, devices: () -> Unit, onMlin: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(20.dp)) {
        Text("我的", fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(22.dp))
        Surface(onClick = devices, shape = RoundedCornerShape(20.dp)) {
            ListItem(headlineContent = { Text("我的电脑") }, supportingContent = { Text(desktop.status) },
                leadingContent = { Icon(Icons.Rounded.Computer, null) })
        }
        Spacer(Modifier.height(22.dp))
        Surface(shape = RoundedCornerShape(20.dp)) {
            Column {
                Surface(onClick = onMlin) {
                    ListItem(headlineContent = { Text("Mlin") },
                        leadingContent = { Icon(painterResource(R.drawable.ic_mai), null, Modifier.size(25.dp)) })
                }
                TaskPreviewSetting()
                ListItem(headlineContent = { Text("关于 Momentum") }, supportingContent = { Text("Android · 体验版") },
                    leadingContent = { Icon(painterResource(R.drawable.launcher_brand), null, Modifier.size(26.dp)) })
            }
        }
    }
}
