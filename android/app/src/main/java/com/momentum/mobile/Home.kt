package com.momentum.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.animation.*
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Calendar
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal data class HomeSession(val project: PcItem, val session: PcItem)
internal data class HomeOverview(val waiting: List<HomeSession>, val running: List<HomeSession>, val recent: List<HomeSession>)

// Running/idle is all the desktop protocol guarantees. Never imply idle == completed.
internal fun homeOverview(items: List<HomeSession>): HomeOverview {
    val sorted = items.filter { it.session.id.isNotBlank() }.sortedByDescending { it.session.updatedAt }
    return HomeOverview(sorted.filter { it.session.awaitingInput },
        sorted.filter { it.session.running && !it.session.awaitingInput },
        sorted.filter { !it.session.running && !it.session.awaitingInput && it.session.updatedAt > 0L })
}

// Gregorian dates match desktop's fixed holiday catalog. Lunar festivals use Android ICU
// local Chinese-calendar dates rather than a hard-coded Gregorian table.
internal fun homeGreeting(month: Int, day: Int, hour: Int, lunarMonth: Int = 0, lunarDay: Int = 0,
                          leapMonth: Boolean = false): Pair<String, String> = when {
    month == 12 && day == 24 -> "平安夜快乐" to "愿今天的每一份努力都有温暖的回响。"
    month == 12 && day == 25 -> "Merry Christmas!" to "今天也给灵感留一份礼物。"
    month == 12 && day == 31 -> "今年辛苦啦" to "明年的灵感，已经在路上。"
    month == 1 && day == 1 -> "新年快乐！" to "新的一年，慢慢把想法变成现实。"
    !leapMonth && lunarMonth == 1 && lunarDay in 1..5 -> "春节快乐！" to "愿新的计划都有好开头。"
    !leapMonth && lunarMonth == 1 && lunarDay == 15 -> "元宵节快乐" to "把想法一点点点亮吧。"
    !leapMonth && lunarMonth == 5 && lunarDay == 5 -> "端午安康" to "忙碌之余，记得给自己留点时间。"
    !leapMonth && lunarMonth == 8 && lunarDay == 15 -> "中秋快乐" to "今天也别忘了抬头看看月亮。"
    month == 5 && day == 1 -> "劳动节快乐" to "认真工作，也记得好好休息。"
    month == 10 && day == 1 -> "国庆快乐" to "给今天的自己放一点松弛感。"
    hour in 0..4 -> "嘿，夜行的灵感家" to "还有什么小宇宙没有关灯？"
    hour in 5..10 -> "早上好，灵感已上线" to "今天想让哪个想法成真？"
    hour in 11..13 -> "午间好" to "给忙碌的大脑补充一点能量吧。"
    hour in 14..17 -> "下午好" to "再向前一小步，也很了不起。"
    hour in 18..21 -> "晚上好" to "来看看今天又走了多远。"
    else -> "夜深啦" to "不赶时间，慢慢来。"
}

private fun localGreeting(): Pair<String, String> {
    val now = Calendar.getInstance()
    val lunar = android.icu.util.ChineseCalendar(android.icu.util.TimeZone.getTimeZone(now.timeZone.id))
    lunar.timeInMillis = now.timeInMillis
    return homeGreeting(now.get(Calendar.MONTH) + 1, now.get(Calendar.DAY_OF_MONTH), now.get(Calendar.HOUR_OF_DAY),
        lunar.get(android.icu.util.Calendar.MONTH) + 1, lunar.get(android.icu.util.Calendar.DAY_OF_MONTH),
        lunar.get(android.icu.util.Calendar.IS_LEAP_MONTH) != 0)
}

internal data class HomeCard(val kind: WorkKind, val title: String, val subject: String, val detail: String,
    val action: String, val target: HomeSession? = null)

internal fun homeCards(work: HomeOverview, paired: Boolean, online: Boolean, hasProjects: Boolean,
    offlineStatus: String): List<HomeCard> = buildList {
    if (!online) {
        add(if (paired) HomeCard(WorkKind.Computer, "恢复电脑连接", "回到你的工作", offlineStatus, "设备管理")
            else HomeCard(WorkKind.Computer, "连接你的电脑", "从手机继续工作",
                "在电脑端打开「连接手机」，扫描二维码。项目和会话会显示在这里。", "设备管理"))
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
    add(HomeCard(WorkKind.Create, "新任务", "开始一项新任务",
        if (hasProjects) "选择项目，打开一段新会话。" else "先在电脑端创建或打开项目。", "选择项目"))
}

@Composable
internal fun Home(pc: DesktopState, allowBack: Boolean, projects: () -> Unit, devices: () -> Unit, open: (PcItem, PcItem) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val scope = rememberCoroutineScope()
    val motion = rememberSaveable(saver = androidx.compose.runtime.saveable.Saver<DeckMotion, Boolean>(
        save = { it.targetOpen }, restore = { DeckMotion(it) })) { DeckMotion() }
    val expanded by remember(motion) { derivedStateOf { motion.fraction > .52f } }
    val settled by remember(motion) { derivedStateOf { motion.fraction > .985f } }
    fun move(expand: Boolean) {
        motion.animation?.cancel()
        motion.animation = scope.launch { motion.settle(expand) }
    }
    var greeting by remember { mutableStateOf(localGreeting()) }
    LaunchedEffect(Unit) {
        while (true) { delay(60_000); greeting = localGreeting() }
    }
    BackHandler(enabled = expanded && allowBack) { move(false) }
    val status = when {
        !pc.paired -> "未连接"
        !pc.online -> if (pc.connecting) "正在恢复连接，任务状态暂不可用。" else "电脑离线，任务状态暂不可用。"
        !pc.homeProjectListReady || pc.homeSyncedCount < pc.projects.size -> "正在同步项目"
        else -> pc.name.ifBlank { "已连接" }
    }
    val work by remember(pc) { derivedStateOf {
        if (pc.online && pc.homeProjectListReady) homeOverview(pc.homeSessions()) else homeOverview(emptyList())
    } }
    val cards = remember(work, pc.paired, pc.online, pc.projects.size, status) {
        homeCards(work, pc.paired, pc.online, pc.projects.isNotEmpty(), status)
    }
    val wash = remember(colors) { Brush.verticalGradient(listOf(
        lerp(colors.background, colors.primaryContainer, .36f), colors.background, colors.background)) }
    Column(Modifier.fillMaxSize().background(wash), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            val rotation = animateFloatAsState(if (expanded) 90f else 0f, MomMotion.track(), label = "卡片收起")
            FilledIconButton(onClick = { if (expanded) move(false) else projects() }, modifier = Modifier.size(48.dp),
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = momentumFrostColor())) {
                MomentumIcon(if (expanded) MomentumGlyph.Chevron else MomentumGlyph.Menu,
                    if (expanded) "收起卡片" else "浏览项目",
                    Modifier.size(23.dp).graphicsLayer { rotationZ = rotation.value }, colors.onSurface)
            }
            AnimatedContent(targetState = expanded, modifier = Modifier.weight(1f), label = "工作总览",
                transitionSpec = { fadeIn(tween(MomMotion.fadeMillis)) togetherWith fadeOut(tween(MomMotion.fadeMillis)) }) { show ->
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    if (show) Text("工作总览", fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                    else if (pc.paired) Row(verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (pc.connecting || pc.homeSyncing) RunningDots()
                        else Box(Modifier.size(7.dp).background(if (pc.online) Color(0xFF269871) else colors.outline, MomShape.capsule))
                        Text(if (pc.online) status else if (pc.connecting) "正在重连" else "电脑离线",
                            fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, color = colors.onSurfaceVariant)
                    }
                }
            }
            FilledIconButton(onClick = devices, modifier = Modifier.size(48.dp),
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = momentumFrostColor())) {
                MomentumIcon(if (pc.paired) MomentumGlyph.Devices else MomentumGlyph.Scan, "设备管理", Modifier.size(23.dp), colors.onSurface)
            }
        }
        WorkDeck(motion, Modifier.weight(1f).widthIn(max = 572.dp).fillMaxWidth().padding(horizontal = 18.dp), ::move,
            greeting = {
                Column(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 26.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(greeting.first, fontSize = 24.sp, lineHeight = 31.sp, fontWeight = FontWeight.SemiBold,
                        letterSpacing = (-.45f).sp, textAlign = TextAlign.Center)
                    Spacer(Modifier.height(7.dp))
                    Text(greeting.second, color = colors.onSurfaceVariant, fontSize = 15.sp, textAlign = TextAlign.Center)
                }
            }) {
            cards.forEachIndexed { index, card ->
                key(card.kind) {
                    WorkCard(motion, card, index, settled, card.target == null || pc.canNavigate, { move(true) }) {
                        when {
                            card.target != null -> open(card.target.project, card.target.session)
                            card.kind == WorkKind.Computer -> devices()
                            else -> projects()
                        }
                    }
                }
            }
        }
        if (pc.online && work.waiting.size + work.running.size > 1) {
            TextButton(onClick = projects) { Text("浏览全部项目与会话") }
        }
    }
}

@Composable
private fun WorkCard(motion: DeckMotion, card: HomeCard, index: Int, expanded: Boolean,
                     enabled: Boolean, expand: () -> Unit, activate: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val accent = if (card.kind == WorkKind.Approval) colors.secondary else colors.primary
    val interaction = remember { MutableInteractionSource() }
    val wash = remember(colors, card.kind) { Brush.linearGradient(listOf(
        lerp(colors.surface, accent, .055f), colors.surface, lerp(colors.surface, accent, .085f))) }
    val visible = expanded || index == 0
    val role = if (visible) Modifier.semantics { stateDescription = if (expanded) "已展开" else "已折叠" }
        else Modifier.clearAndSetSemantics {}
    Surface(onClick = { if (expanded) activate() else expand() }, enabled = if (expanded) enabled else index == 0,
        interactionSource = interaction, modifier = Modifier.fillMaxWidth().momPress(interaction).then(role),
        shape = MomShape.panel, color = colors.surface, contentColor = colors.onSurface,
        shadowElevation = 2.dp, border = BorderStroke(1.dp, lerp(colors.outlineVariant, accent, .20f).copy(.55f))) {
        Box(Modifier.background(wash)) {
            DeckFace(motion, index, compact = {
                Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 13.dp)
                    .then(if (expanded) Modifier.clearAndSetSemantics {} else Modifier),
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
                Column(Modifier.fillMaxWidth().padding(18.dp)
                    .then(if (expanded) Modifier else Modifier.clearAndSetSemantics {}),
                    verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                if (card.kind == WorkKind.Running && expanded) RunningDots()
                                Text(card.title, style = MaterialTheme.typography.labelLarge, color = accent)
                            }
                            Text(card.subject, fontSize = 19.sp, fontWeight = FontWeight.SemiBold, lineHeight = 26.sp,
                                maxLines = 3, overflow = TextOverflow.Ellipsis)
                        }
                        WorkArtwork(card.kind, 58.dp)
                    }
                    Text(card.detail, fontSize = 14.sp, lineHeight = 21.sp, color = colors.onSurfaceVariant,
                        maxLines = 4, overflow = TextOverflow.Ellipsis)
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
    }
}
