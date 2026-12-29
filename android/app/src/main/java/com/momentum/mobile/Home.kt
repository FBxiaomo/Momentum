package com.momentum.mobile

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.background
import androidx.compose.ui.graphics.Brush
import androidx.compose.animation.core.tween
import androidx.compose.ui.graphics.lerp
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Calendar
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

private data class HomeCard(val title: String, val detail: String, val action: String,
                            val glyph: MomentumGlyph, val enabled: Boolean = true,
                            val onClick: () -> Unit)

@Composable
internal fun Home(pc: DesktopState, allowBack: Boolean, projects: () -> Unit, devices: () -> Unit, open: (PcItem, PcItem) -> Unit) {
    val colors = MaterialTheme.colorScheme
    var expanded by rememberSaveable { mutableStateOf(false) }
    var greeting by remember { mutableStateOf(localGreeting()) }
    LaunchedEffect(Unit) {
        while (true) { greeting = localGreeting(); delay(30_000) }
    }
    androidx.activity.compose.BackHandler(enabled = expanded && allowBack) { expanded = false }
    val status = when {
        !pc.paired -> "连接电脑后，可在这里查看任务动态。"
        !pc.online -> if (pc.connecting) "正在恢复连接，任务状态暂不可用。" else "电脑离线，任务状态暂不可用。"
        !pc.homeProjectListReady || pc.homeSyncedCount < pc.projects.size -> "正在同步可访问的项目，状态可能不完整。"
        else -> "与你的电脑端保持同步"
    }
    val work = if (pc.online && pc.homeProjectListReady) homeOverview(pc.homeSessions()) else homeOverview(emptyList())
    val cards = buildList {
        work.waiting.firstOrNull()?.let { entry ->
            add(HomeCard("等待确认 · ${work.waiting.size}", "${entry.project.name} · ${entry.session.name}\n请在电脑端完成确认。", "查看会话",
                MomentumGlyph.Activity, pc.canNavigate) { open(entry.project, entry.session) })
        }
        work.running.firstOrNull()?.let { entry ->
            add(HomeCard("正在进行 · ${work.running.size}", "${entry.project.name} · ${entry.session.name}", "查看进度",
                MomentumGlyph.Activity, pc.canNavigate) { open(entry.project, entry.session) })
        }
        work.recent.firstOrNull()?.let { entry ->
            add(HomeCard("最近活动", "${entry.project.name} · ${entry.session.name}", "继续查看",
                MomentumGlyph.Latest, pc.canNavigate) { open(entry.project, entry.session) })
        }
        if (!pc.paired || !pc.online) {
            add(HomeCard(if (pc.paired) "回到你的工作" else "连接你的电脑",
                if (pc.paired) status else "扫描电脑上的配对码，继续你的项目。", "设备管理", MomentumGlyph.Desktop, onClick = devices))
        } else {
            add(HomeCard("开始一项新任务", if (pc.projects.isEmpty()) "先在电脑端添加项目，便可在手机继续工作。"
                else "选择一个项目，开启新的会话。", "选择项目", MomentumGlyph.Compose, onClick = projects))
        }
    }
    Column(Modifier.fillMaxSize().padding(horizontal = 18.dp)) {
        Row(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            FilledIconButton(onClick = projects, modifier = Modifier.size(48.dp),
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = momentumFrostColor())) {
                MomentumIcon(MomentumGlyph.Menu, "浏览项目", tint = colors.onSurface)
            }
            FilledIconButton(onClick = devices, modifier = Modifier.size(48.dp),
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = momentumFrostColor())) {
                MomentumIcon(MomentumGlyph.Devices, "设备管理", tint = colors.onSurface)
            }
        }
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            val top by animateDpAsState(if (expanded) 20.dp else (maxHeight * .29f).coerceAtLeast(16.dp),
                MomMotion.spatial(), label = "首页工作卡")
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = top, bottom = 16.dp),
                horizontalAlignment = Alignment.CenterHorizontally) {
                Text(greeting.first, fontSize = 23.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center)
                Spacer(Modifier.height(6.dp))
                Text(greeting.second, color = colors.onSurfaceVariant, fontSize = 15.sp, textAlign = TextAlign.Center)
                Spacer(Modifier.height(26.dp))
                AnimatedVisibility(!expanded, enter = fadeIn(tween(MomMotion.fadeMillis)) + expandVertically(MomMotion.spatial()),
                    exit = fadeOut(tween(MomMotionTokens.exitMillis)) + shrinkVertically(MomMotion.spatial())) {
                    val first = cards.first()
                    val press = remember { MutableInteractionSource() }
                    val wash = remember(colors) { Brush.linearGradient(listOf(
                        lerp(colors.surface, colors.primaryContainer, .39f), colors.surface,
                        lerp(colors.surface, colors.secondaryContainer, .26f))) }
                    Box(Modifier.widthIn(max = 540.dp).fillMaxWidth().padding(bottom = if (cards.size > 1) 10.dp else 0.dp)) {
                        // Match the front card so large fonts don't hide the stack.
                        if (cards.size > 1) Box(Modifier.matchParentSize().padding(horizontal = 10.dp)
                            .offset(y = 7.dp).background(lerp(colors.surfaceVariant, colors.primaryContainer, .36f), MomShape.panel))
                        Surface(onClick = { expanded = true }, shape = MomShape.panel, interactionSource = press,
                            border = BorderStroke(1.dp, colors.outlineVariant.copy(alpha = .59f)),
                            color = colors.surface, modifier = Modifier.fillMaxWidth().momPress(press).semantics { stateDescription = "已折叠" }) {
                            Row(Modifier.fillMaxWidth().background(wash).padding(18.dp), verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                MomentumIcon(first.glyph, null, Modifier.size(30.dp), colors.primary)
                                Column(Modifier.weight(1f)) {
                                    Text(first.title, fontSize = 17.sp, fontWeight = FontWeight.Medium)
                                    Text(first.detail, maxLines = 2, overflow = TextOverflow.Ellipsis, color = colors.onSurfaceVariant, fontSize = 13.sp)
                                    Text("展开工作卡片", color = colors.primary, fontSize = 12.sp)
                                }
                                MomentumIcon(MomentumGlyph.Chevron, "展开", Modifier.size(18.dp).graphicsLayer { rotationZ = 90f })
                            }
                        }
                    }
                }
                AnimatedVisibility(expanded, enter = fadeIn(tween(MomMotion.fadeMillis)) + expandVertically(MomMotion.spatial()),
                    exit = fadeOut(tween(MomMotionTokens.exitMillis)) + shrinkVertically(MomMotion.spatial())) {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text("工作总览", color = colors.onSurfaceVariant, fontSize = 13.sp)
                            TextButton(onClick = { expanded = false }) { Text("收起卡片") }
                        }
                        cards.forEach { card ->
                            Surface(Modifier.fillMaxWidth(), shape = MomShape.panel,
                                border = BorderStroke(1.dp, colors.outlineVariant.copy(alpha = .48f)), color = colors.surface) {
                                Column(Modifier.padding(17.dp), verticalArrangement = Arrangement.spacedBy(11.dp)) {
                                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                        Text(card.title, fontSize = 17.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                                        MomentumIcon(card.glyph, null, Modifier.size(24.dp), colors.primary)
                                    }
                                    Text(card.detail, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant,
                                        maxLines = 3, overflow = TextOverflow.Ellipsis)
                                    OutlinedButton(onClick = card.onClick, enabled = card.enabled, modifier = Modifier.fillMaxWidth()) { Text(card.action) }
                                }
                            }
                        }
                        if (work.waiting.size + work.running.size > 1) TextButton(onClick = projects, modifier = Modifier.fillMaxWidth()) {
                            Text("浏览全部项目与会话")
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                if (pc.online || !pc.paired) Text(status, fontSize = 12.sp, color = colors.onSurfaceVariant, textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = 10.dp))
            }
        }
    }
}
