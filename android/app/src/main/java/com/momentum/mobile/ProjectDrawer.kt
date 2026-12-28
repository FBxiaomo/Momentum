package com.momentum.mobile

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun ProjectDrawer(
    open: Boolean, current: String?, desktop: DesktopState, onClose: () -> Unit, onConnect: () -> Unit, onHome: () -> Unit,
    onProfile: () -> Unit, onRemote: (PcItem) -> Unit, onProject: (String) -> Unit, content: @Composable () -> Unit
) {
    val focus = LocalFocusManager.current
    val colors = MaterialTheme.colorScheme
    BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding().imePadding().clipToBounds().background(colors.surfaceVariant)) {
        val width = (maxWidth * .82f).coerceAtMost(380.dp)
        val pixels = with(LocalDensity.current) { width.toPx() }
        var drag by remember(open) { mutableStateOf<Float?>(null) }
        val slide by animateFloatAsState(drag ?: if (open) 1f else 0f,
            spring(dampingRatio = .9f, stiffness = 620f), label = "项目侧栏")
        val progress = slide.coerceIn(0f, 1f)
        val x = width * progress
        val gap = 7.dp * progress
        val visiblePage = maxWidth - x - gap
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
        if (open || progress > 0f) {
            Column(Modifier.offset(x = x - width).width(width).fillMaxHeight().clip(RoundedCornerShape(topEnd = 26.dp, bottomEnd = 26.dp)).then(swipe)
                .background(colors.surface).padding(horizontal = 14.dp)) {
                var search by remember { mutableStateOf(false) }
                var query by remember { mutableStateOf("") }
                Row(Modifier.fillMaxWidth().height(68.dp).padding(start = 10.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text("选择项目", Modifier.weight(1f), fontSize = 23.sp, fontWeight = FontWeight.SemiBold)
                    IconButton(onClick = { search = !search; query = "" }) {
                        Icon(if (search) Icons.Rounded.Close else Icons.Rounded.Search,
                            if (search) "结束搜索" else "搜索项目")
                    }
                }
                if (search) OutlinedTextField(query, { query = it }, singleLine = true,
                    modifier = Modifier.fillMaxWidth(), placeholder = { Text("输入项目名称") },
                    shape = RoundedCornerShape(18.dp))
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                    if (!search) {
                        DrawerItem("首页", current == null, { Icon(Icons.Rounded.Home, null) }, onHome)
                        if (!desktop.online && !desktop.connecting) DrawerItem(if (desktop.paired) "重新连接" else "连接电脑", false,
                            { Icon(Icons.Rounded.Devices, null) }, onConnect)
                        DrawerItem("Mlin", current == "Mlin", {
                            Icon(painterResource(R.drawable.ic_mai), null, Modifier.size(25.dp))
                        }) { onProject("Mlin") }
                        HorizontalDivider(Modifier.padding(vertical = 12.dp))
                    }
                    if (desktop.paired || BuildConfig.DEBUG) Text(if (desktop.paired) desktop.name else "示例工作区", Modifier.padding(12.dp), style = MaterialTheme.typography.labelLarge,
                        color = colors.onSurfaceVariant)
                    val projects = if (desktop.paired) desktop.projects else if (BuildConfig.DEBUG)
                        listOf("Momentum", "Motide", "数码图鉴").map { PcItem(it, it) } else emptyList()
                    val results = projects.filter { it.name.contains(query.trim(), ignoreCase = true) }
                    results.forEach { project ->
                        DrawerItem(project.name, current == project.id, { Icon(Icons.Rounded.FolderOpen, null) }) {
                            focus.clearFocus()
                            if (desktop.paired) onRemote(project) else onProject(project.name)
                        }
                    }
                    if (!desktop.paired && !BuildConfig.DEBUG) Text("连接电脑后，这里会显示你的项目。", Modifier.padding(12.dp))
                    else if (desktop.paired && !desktop.online) Text(if (desktop.connecting) "正在自动连接电脑…" else "电脑离线", Modifier.padding(12.dp), color = colors.onSurfaceVariant)
                    else if (results.isEmpty()) Text("没有匹配的项目", Modifier.padding(12.dp))
                }
                HorizontalDivider()
                DrawerItem("我的", false, { Icon(Icons.Rounded.AccountCircle, null) }, onProfile)
            }
        }
        // Keep the original page at its full width and retain its editor and list state.
        Box(Modifier.fillMaxSize().offset(x = x + gap)) {
            Surface(modifier = Modifier.fillMaxSize(),
                shape = RoundedCornerShape(topStart = 30.dp * progress, bottomStart = 30.dp * progress),
                shadowElevation = 0.dp, color = colors.background) {
                Box(Modifier.fillMaxSize().then(if (open) Modifier.clearAndSetSemantics {} else Modifier)) { content() }
                if (open || progress > 0f) {
                    Box(Modifier.fillMaxHeight().width(visiblePage).background(Color.Black.copy(alpha = .36f * progress))
                        .semantics { contentDescription = "关闭项目侧栏" }
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { focus.clearFocus(); onClose() }.then(swipe))
                }
            }
        }
    }
}

@Composable
private fun DrawerItem(title: String, selected: Boolean, icon: @Composable () -> Unit, action: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Surface(onClick = action, shape = RoundedCornerShape(15.dp),
        color = if (selected) colors.primary.copy(alpha = .12f) else Color.Transparent,
        contentColor = if (selected) colors.primary else colors.onSurface) {
        Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            icon()
            Text(title, fontSize = 17.sp)
        }
    }
}
