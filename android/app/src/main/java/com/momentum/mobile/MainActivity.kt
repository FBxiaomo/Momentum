package com.momentum.mobile

import android.os.Bundle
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
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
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
    private val workspace by viewModels<WorkspaceState>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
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
                    Workspace(workspace)
                }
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
private fun Workspace(workspace: WorkspaceState) {
    var tab by rememberSaveable { mutableStateOf(Tab.Projects) }
    var choosing by rememberSaveable { mutableStateOf(false) }
    var conversation by rememberSaveable { mutableStateOf<String?>(null) }
    var homeDraft by rememberSaveable { mutableStateOf("") }
    val active = conversation
    BackHandler(enabled = active != null || choosing || tab != Tab.Projects) {
        when {
            active != null -> conversation = null
            choosing -> choosing = false
            else -> tab = Tab.Projects
        }
    }
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
        if (active != null) {
            key(active) {
                ChatScreen(
                    title = active, messages = workspace.messages(active),
                    options = workspace.options(active), onOptions = { workspace.configure(active, it) },
                    draft = workspace.draft(active), onDraft = { workspace.edit(active, it) },
                    onSend = { workspace.send(active) },
                    onBack = { conversation = null }
                )
            }
            return@Column
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (tab) {
                Tab.Projects -> if (choosing) {
                    Projects(onBack = { choosing = false }) { name ->
                        if (homeDraft.isNotBlank()) {
                            workspace.addTask(name, homeDraft)
                            homeDraft = ""
                        }
                        conversation = name
                        choosing = false
                    }
                } else {
                    Home(homeDraft, { homeDraft = it }, { choosing = true }, { tab = Tab.Profile })
                }
                Tab.Mlin -> Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center) {
                    Icon(painterResource(R.drawable.ic_mai), null, Modifier.size(58.dp))
                    Text("Mlin", fontSize = 24.sp, fontWeight = FontWeight.Medium)
                    TextButton(onClick = { conversation = "Mlin" }) { Text("打开示例对话") }
                }
                Tab.Profile -> Profile { tab = Tab.Mlin }
            }
        }
        if (!WindowInsets.isImeVisible) Navigation(tab) { tab = it }
    }
}

@Composable
private fun Navigation(tab: Tab, onSelect: (Tab) -> Unit) {
    Surface(Modifier.padding(horizontal = 24.dp, vertical = 12.dp).widthIn(max = 480.dp)
        .fillMaxWidth(), shape = CircleShape, shadowElevation = 5.dp) {
        BoxWithConstraints(Modifier.padding(4.dp).selectableGroup()) {
            val width = maxWidth / Tab.entries.size
            val x by animateDpAsState(width * tab.ordinal,
                spring(dampingRatio = 0.78f, stiffness = 900f), label = "选中背景")
            Box(Modifier.offset(x = x).width(width).height(52.dp)
                .background(MaterialTheme.colorScheme.surfaceVariant, CircleShape))
            Row {
                Tab.entries.forEach { item ->
                    val tint by animateColorAsState(
                        if (item == tab) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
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
fun PageHeader(title: String, onBack: () -> Unit) {
    Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "返回") }
        Text(title, fontWeight = FontWeight.Medium, fontSize = 17.sp, maxLines = 1,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(end = 14.dp))
    }
}

@Composable
private fun Projects(onBack: () -> Unit, onOpen: (String) -> Unit) {
    Column {
        PageHeader("选择项目", onBack)
        Text("示例工作区", Modifier.padding(20.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        listOf("Momentum", "Motide", "数码图鉴").forEach { project ->
            Surface(onClick = { onOpen(project) }, modifier = Modifier.padding(horizontal = 18.dp, vertical = 4.dp),
                shape = RoundedCornerShape(18.dp)) {
                ListItem(headlineContent = { Text(project) }, leadingContent = { Icon(Icons.Rounded.Folder, null) },
                    trailingContent = { Icon(Icons.AutoMirrored.Rounded.ArrowForward, null) })
            }
        }
    }
}

@Composable
private fun Profile(onMlin: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(20.dp)) {
        Text("我的", fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(22.dp))
        Surface(shape = RoundedCornerShape(20.dp)) {
            ListItem(headlineContent = { Text("我的电脑") }, supportingContent = { Text("离线演示") },
                leadingContent = { Icon(Icons.Rounded.Computer, null) })
        }
        Spacer(Modifier.height(22.dp))
        Surface(shape = RoundedCornerShape(20.dp)) {
            Column {
                Surface(onClick = onMlin) {
                    ListItem(headlineContent = { Text("Mlin") },
                        leadingContent = { Icon(painterResource(R.drawable.ic_mai), null, Modifier.size(25.dp)) })
                }
                ListItem(headlineContent = { Text("关于 Momentum") }, supportingContent = { Text("Android · 体验版") },
                    leadingContent = { Icon(Icons.Rounded.Info, null) })
            }
        }
    }
}
