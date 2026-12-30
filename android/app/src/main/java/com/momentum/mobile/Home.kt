package com.momentum.mobile

import androidx.activity.compose.BackHandler
import android.text.format.DateUtils
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

internal data class HomeSession(val project: PcItem, val session: PcItem)
internal data class HomeOverview(val waiting: List<HomeSession>, val running: List<HomeSession>, val recent: List<HomeSession>)

// Running/idle is all the desktop protocol guarantees. Never imply idle == completed.
internal fun homeOverview(items: List<HomeSession>): HomeOverview {
    val sorted = items.filter { it.session.id.isNotBlank() }.sortedByDescending { it.session.updatedAt }
    return HomeOverview(sorted.filter { it.session.awaitingInput },
        sorted.filter { it.session.running && !it.session.awaitingInput },
        sorted.filter { !it.session.running && !it.session.awaitingInput && it.session.updatedAt > 0L })
}

internal data class HomeCard(val kind: WorkKind, val title: String, val subject: String, val detail: String,
    val action: String, val target: HomeSession? = null, val loading: Boolean = false)

internal fun homeCards(work: HomeOverview?, paired: Boolean, online: Boolean, hasProjects: Boolean,
    offlineStatus: String, partial: Boolean = false): List<HomeCard> = buildList {
    if (!online) {
        add(if (paired) HomeCard(WorkKind.Computer, "恢复电脑连接", "回到你的工作", offlineStatus, "设备管理")
            else HomeCard(WorkKind.Computer, "连接你的电脑", "从手机继续工作",
                "在电脑端打开「连接手机」，扫描二维码。项目和会话会显示在这里。", "设备管理"))
        return@buildList
    }
    if (work == null) {
        // 首轮摘要未完成时不放可误触的新任务卡，仍可通过侧栏新建。
        add(if (partial) HomeCard(WorkKind.Recent, "最近活动", "暂时无法读取项目", "检查电脑连接后再试。", "重新同步")
            else HomeCard(WorkKind.Recent, "最近活动", "正在同步项目", "正在读取电脑端的会话摘要…",
                if (hasProjects) "选择项目新建会话" else "浏览项目", loading = true))
        return@buildList
    }
    fun addEntry(kind: WorkKind, label: String, entries: List<HomeSession>, action: String) {
        val first = entries.firstOrNull() ?: return
        val title = if (kind == WorkKind.Recent) label else label + " · " + entries.size
        val other = if (entries.size > 1 && kind != WorkKind.Recent) "   另有 " + (entries.size-1) + " 项" else ""
        add(HomeCard(kind, title, first.session.name, first.project.name + other, action, first))
    }
    addEntry(WorkKind.Approval, "等待确认", work.waiting, "查看会话")
    addEntry(WorkKind.Running, "正在进行", work.running, "查看进度")
    addEntry(WorkKind.Recent, "最近活动", work.recent, "继续查看")
    if (work.recent.isEmpty() && hasProjects) {
        add(if (partial) HomeCard(WorkKind.Recent, "最近活动", "部分项目未同步", "暂时无法获取全部会话。", "重新同步")
            else HomeCard(WorkKind.Recent, "最近活动", "暂无近期会话", "你可以从项目中查找以往的会话。", "浏览项目"))
    }
    add(HomeCard(WorkKind.Create, "新任务", "开始一项新任务",
        if (hasProjects) "选择项目，打开一段新会话。" else "先在电脑端创建或打开项目。",
        if (hasProjects) "选择项目" else "刷新项目"))
}

internal inline fun showHomeSync(connecting: Boolean, initialSummary: Boolean, syncing: () -> Boolean) =
    connecting || initialSummary && syncing()

@Composable
internal fun Home(pc: DesktopState, allowBack: Boolean, projects: () -> Unit, devices: () -> Unit, newChat: () -> Unit, open: (PcItem, PcItem) -> Unit,
                  motion: DeckMotion) {
    val colors = MaterialTheme.colorScheme
    val scope = rememberCoroutineScope()
    var showTasks by remember { mutableStateOf(false) }
    val settled by remember(motion) { derivedStateOf { motion.fraction > .985f } }
    fun move(expand: Boolean) {
        motion.animate(scope) { settle(expand) }
    }
    var clock by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) { delay(60_000); clock = System.currentTimeMillis() }
    }
    val status = when {
        !pc.paired -> "未连接"
        !pc.online -> if (pc.connecting) "正在恢复连接，任务状态暂不可用。" else "电脑离线，任务状态暂不可用。"
        pc.homePartial -> "部分项目未同步"
        pc.homeSnapshot == null -> "正在同步项目"
        else -> pc.name.ifBlank { "已连接" }
    }
    val snapshot = pc.homeSnapshot.takeIf { pc.online }
    val work = snapshot ?: remember { homeOverview(emptyList()) }
    val cards = remember(snapshot, pc.paired, pc.online, pc.projects.size, status, pc.homePartial) {
        homeCards(snapshot, pc.paired, pc.online, pc.projects.isNotEmpty(), status, pc.homePartial)
    }
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            ProjectsButton(projects)
            HomeHeading(motion, allowBack && !showTasks, pc.paired, pc.online,
                if (pc.online) status else if (pc.connecting) "正在重连" else "电脑离线",
                syncing = showHomeSync(pc.connecting, snapshot == null) { pc.homeSyncing },
                modifier = Modifier.weight(1f), collapse = { move(false) })
            FilledIconButton(onClick = devices, modifier = Modifier.size(48.dp),
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = momentumFrostColor())) {
                MomentumIcon(if (pc.paired) MomentumGlyph.Devices else MomentumGlyph.Scan, "设备管理", Modifier.size(23.dp), colors.onSurface)
            }
        }
        val fade = remember(colors) { Brush.verticalGradient(listOf(Color.Transparent, colors.background)) }
        val showFade by remember(motion) { derivedStateOf {
            motion.fraction > .98f && motion.scroll + 1 < motion.maxScroll
        } }
        WorkDeck(motion, Modifier.weight(1f).widthIn(max = 572.dp).fillMaxWidth().padding(horizontal = 18.dp)
            .drawWithContent {
                drawContent()
                // 滚动内容靠近固定底栏时柔和退场，末卡滚到边界后完整显示。
                if (showFade) {
                    val h = 22.dp.toPx()
                    translate(top = size.height - h) { drawRect(fade, Offset.Zero, Size(size.width, h)) }
                }
            }, ::move, interactive = allowBack && !showTasks,
            greeting = {
                val liveProjects = pc.projects.size.takeIf { snapshot != null && !pc.homePartial }
                HomeGreeting(clock, liveProjects, snapshot)
            }) {
            cards.forEachIndexed { index, card ->
                key(card.kind) {
                    val whenUpdated = card.target?.session?.updatedAt ?: 0L
                    val detail = remember(card, clock) {
                        if (whenUpdated in 1_000_000_000_000L..clock) card.detail + " · " +
                            DateUtils.getRelativeTimeSpanString(whenUpdated, clock, DateUtils.MINUTE_IN_MILLIS)
                        else card.detail
                    }
                    WorkCard(motion, card.copy(detail = detail), index, settled, allowBack && !showTasks,
                        card.target == null || pc.canNavigate, { move(true) }) {
                        when {
                            card.target != null -> open(card.target.project, card.target.session)
                            card.kind == WorkKind.Computer -> devices()
                            (card.kind == WorkKind.Create || card.loading) && pc.projects.isNotEmpty() -> newChat()
                            card.kind == WorkKind.Create || pc.homePartial -> pc.retryHome()
                            else -> projects()
                        }
                    }
                }
            }
        }
        val count = work.waiting.size + work.running.size
        // 从首份摘要到齐前就预留同一行。不让任务按钮的出现改变卡组的拖动距离。
        if (pc.online) {
            Row(Modifier.widthIn(max = 572.dp).fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
                if (pc.homePartial && snapshot != null) {
                    TextButton(onClick = pc::retryHome, enabled = !pc.homeSyncing,
                        modifier = Modifier.weight(1f, fill = false)) {
                        Text(if (count > 1) "重试同步" else "部分项目未同步 · 重试", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (count > 1) {
                    TextButton(onClick = { showTasks = true }, modifier = Modifier.weight(2f, fill = false)) {
                        Text("查看全部任务 · $count", Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Spacer(Modifier.width(4.dp))
                        MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(14.dp))
                    }
                } else if (snapshot != null && !pc.homePartial && pc.projects.isNotEmpty()) {
                    TextButton(onClick = newChat, enabled = pc.canNavigate) {
                        MomentumIcon(MomentumGlyph.Compose, null, Modifier.size(18.dp))
                        Spacer(Modifier.width(7.dp))
                        Text("新建会话", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
    if (showTasks) TaskOverview(work, pc.online, pc.canNavigate, { showTasks = false }) { entry ->
        showTasks = false
        open(entry.project, entry.session)
    }
}

// 两个标题共用固定槽位，透明度和位移直接跟随手指。后台刷新沿用上次确认的在线状态。
@Composable
private fun HomeHeading(motion: DeckMotion, allowBack: Boolean, paired: Boolean, online: Boolean, status: String,
                        syncing: Boolean, modifier: Modifier, collapse: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val expanded by remember(motion) { derivedStateOf { motion.fraction > .52f } }
    BackHandler(enabled = expanded && allowBack) { collapse() }
    Box(modifier.heightIn(min = 48.dp), contentAlignment = Alignment.Center) {
        if (paired) Row(Modifier.graphicsLayer {
            compositingStrategy = CompositingStrategy.ModulateAlpha
            val faded = deckReveal(motion.fraction, .33f, .53f)
            alpha = 1f - faded
            translationY = -5.dp.toPx() * faded
        }.then(if (expanded) Modifier.clearAndSetSemantics {} else Modifier),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(Modifier.size(13.dp, 8.dp), contentAlignment = Alignment.Center) {
                if (syncing && allowBack && !expanded) RunningDots()
                else {
                    val dot by animateColorAsState(if (online) Color(0xFF269871) else colors.outline,
                        MomMotion.effects(), label = "电脑在线状态")
                    Box(Modifier.size(7.dp).background(dot, MomShape.capsule))
                }
            }
            Text(status, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, color = colors.onSurfaceVariant)
        }
        TextButton(onClick = collapse, enabled = expanded, modifier = Modifier.graphicsLayer {
            compositingStrategy = CompositingStrategy.ModulateAlpha
            val reveal = deckReveal(motion.fraction, .51f, .71f)
            alpha = reveal
            translationY = 5.dp.toPx() * (1f - reveal)
        }.then(if (expanded) Modifier else Modifier.clearAndSetSemantics {})) {
            Text("工作总览", fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = colors.onSurface)
            Spacer(Modifier.width(5.dp))
            MomentumIcon(MomentumGlyph.Chevron, "收起卡片", Modifier.size(14.dp).graphicsLayer { rotationZ = 90f })
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TaskOverview(work: HomeOverview, online: Boolean, canOpen: Boolean,
                         close: () -> Unit, onSelect: (HomeSession) -> Unit) {
    val colors = MaterialTheme.colorScheme
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true),
        containerColor = colors.background) {
        LazyColumn(Modifier.fillMaxWidth().navigationBarsPadding(), contentPadding = PaddingValues(horizontal = 18.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            item {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("全部任务", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                    IconButton(onClick = close) { MomentumIcon(MomentumGlyph.Close, "关闭", Modifier.size(20.dp)) }
                }
            }
            if (!online || work.running.isEmpty() && work.waiting.isEmpty()) item {
                Text(if (online) "暂时没有正在进行的任务。" else "正在等待电脑重新连接。",
                    Modifier.padding(vertical = 20.dp), color = colors.onSurfaceVariant)
            }
            for ((title, entries) in listOf("等待确认" to work.waiting, "正在进行" to work.running)) {
                if (entries.isEmpty()) continue
                item { Text(title, Modifier.padding(vertical = 6.dp), color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.labelLarge) }
                items(entries, key = { android.net.Uri.encode(it.project.id) + "/" + android.net.Uri.encode(it.session.id) }) { entry ->
                    Surface(onClick = { onSelect(entry) }, enabled = canOpen, color = colors.surface, shape = MomShape.item) {
                        Row(Modifier.fillMaxWidth().padding(14.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            WorkArtwork(if (entry.session.awaitingInput) WorkKind.Approval else WorkKind.Running, 38.dp)
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(entry.session.name, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                Text(entry.project.name, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                    style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                            }
                            MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(17.dp), colors.outline)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WorkCard(motion: DeckMotion, card: HomeCard, index: Int, expanded: Boolean, active: Boolean,
                     enabled: Boolean, expand: () -> Unit, activate: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val accent = if (card.kind == WorkKind.Approval) colors.secondary else colors.primary
    val interaction = remember { MutableInteractionSource() }
    val wash = remember(colors, card.kind) { Brush.linearGradient(listOf(
        lerp(colors.surface, accent, .055f), colors.surface, lerp(colors.surface, accent, .085f))) }
    val lead = index == 0 && !expanded
    val role = if (expanded || lead) Modifier else Modifier.clearAndSetSemantics {}
    DeckFace(motion, index, Modifier.fillMaxWidth().momPress(interaction).then(role), wash,
        lerp(colors.outlineVariant, accent, .2f).copy(.56f), compact = {
        Row(Modifier.fillMaxWidth().then(if (lead) Modifier
            .clickable(interaction, indication = null, role = Role.Button, onClick = expand)
            .semantics { stateDescription = "已折叠" } else Modifier.clearAndSetSemantics {})
            .padding(horizontal = 14.dp, vertical = 13.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            WorkArtwork(card.kind, 48.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(card.title, fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(card.subject, fontSize = 13.sp, lineHeight = 19.sp, color = colors.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            MomentumIcon(MomentumGlyph.Chevron, "展开工作卡片", Modifier.size(18.dp)
                .graphicsLayer { rotationZ = -90f }, colors.onSurfaceVariant)
        }
    }) {
        Column(Modifier.fillMaxWidth().then(if (expanded) Modifier
            .clickable(interaction, indication = null, enabled = enabled, role = Role.Button, onClick = activate)
            .semantics { stateDescription = "已展开" } else Modifier.clearAndSetSemantics {}).padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(card.title, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.labelLarge,
                            color = accent, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (card.kind == WorkKind.Running || card.loading) {
                            // 运行中的点单独绘制，避免动画反复重绘标题、卡面和插图。
                            Box(Modifier.size(13.dp, 8.dp).graphicsLayer {}) {
                                if (expanded && active) RunningDots(tint = accent)
                            }
                        }
                    }
                    Text(card.subject, fontSize = 19.sp, fontWeight = FontWeight.SemiBold, lineHeight = 26.sp,
                        minLines = if (card.kind == WorkKind.Recent) 2 else 1, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                WorkArtwork(card.kind, 58.dp)
            }
            Text(card.detail, fontSize = 14.sp, lineHeight = 21.sp, color = colors.onSurfaceVariant,
                maxLines = if (card.kind == WorkKind.Recent && !card.loading) 1 else 4, overflow = TextOverflow.Ellipsis)
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).background(accent.copy(alpha = .095f), MomShape.capsule)
                .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                Text(card.action, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = accent)
                Spacer(Modifier.width(6.dp))
                MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(15.dp), accent)
            }
        }
    }
}
