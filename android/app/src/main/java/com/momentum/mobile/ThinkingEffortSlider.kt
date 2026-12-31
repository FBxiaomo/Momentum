package com.momentum.mobile

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.roundToInt

// 首尾圆点与下方等宽标签中心对齐，命中与绘制共用同一段行程。
internal fun effortPosition(x: Float, width: Float, count: Int, rtl: Boolean = false): Float {
    if (width <= 0f || count < 2) return 0f
    val px = if (rtl) width - x else x
    return (px * count / width - .5f).coerceIn(0f, count - 1f)
}

internal fun effortCommit(levels: List<String>, previous: String?, position: Float, cancelled: Boolean): String? {
    if (cancelled || !position.isFinite()) return null
    return levels.getOrNull(position.roundToInt())?.takeUnless { it == previous }
}

// 抬手和 Animatable 接手不一定在同一帧。弹簧未同步前继续用最后一个手指坐标。
internal fun effortDrawPosition(drag: Float?, release: Float?, settled: Float, last: Int): Float =
    (drag ?: release ?: settled).coerceIn(0f, last.toFloat())

@Composable
internal fun ThinkingEffortSlider(
    levels: List<String>, current: String?, enabled: Boolean, saving: Boolean, change: (String) -> Unit
) {
    if (levels.isEmpty()) return
    val colors = MaterialTheme.colorScheme
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val last = levels.lastIndex
    var requested by remember(levels) { mutableStateOf<String?>(null) }
    val shown = if (saving) requested ?: current else current
    val selected = levels.indexOf(shown)
    val position = remember(levels) { Animatable(selected.coerceAtLeast(0).toFloat()) }
    var drag by remember(levels) { mutableStateOf<Float?>(null) }
    var release by remember(levels) { mutableStateOf<Float?>(null) }
    var revision by remember { mutableIntStateOf(0) }
    val dragging by remember(levels) { derivedStateOf { drag != null } }
    val preview by remember(levels) { derivedStateOf { drag?.roundToInt() } }
    val index = preview ?: selected
    val active = enabled && !saving
    val onChange by rememberUpdatedState(change)
    fun choose(value: Float): Boolean {
        if (!active) return false
        val next = effortCommit(levels, current, value, false) ?: return false
        requested = next
        onChange(next)
        return true
    }
    // 拖动只绘制局部预览；松手吸附时从手指的实际位置接续。失败时回到电脑确认的值。
    LaunchedEffect(selected, revision) {
        release?.let { position.snapTo(it) }
        release = null
        position.animateTo(selected.coerceAtLeast(0).toFloat(), MomMotion.track())
    }
    val stretch = animateFloatAsState(if (dragging) 1f else 0f, MomMotion.press(), label = "强度滑块按压")
    val highest = index == last && levels.last() == "max" && last > 0
    val pulse = remember { Animatable(1f) }
    var wasHighest by remember { mutableStateOf(highest) }
    LaunchedEffect(highest) {
        val arrived = highest && !wasHighest
        wasHighest = highest
        if (arrived) {
            pulse.snapTo(0f)
            pulse.animateTo(1f, MomMotion.spatial())
        } else pulse.snapTo(1f)
    }
    // 手机上只在抵达最高档时走一遍流光，静置不再持续重绘弹窗。
    val flow = remember { Animatable(0f) }
    LaunchedEffect(highest) {
        if (highest) {
            flow.snapTo(0f)
            flow.animateTo(1f, tween(2400, easing = LinearEasing))
        }
    }
    val description = thinkingLabel(levels.getOrNull(index) ?: current)
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(description, Modifier.widthIn(min = 46.dp), color = if (highest) colors.secondary else colors.primary,
                fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleMedium)
            if (saving) RunningDots("等待电脑确认", colors.primary)
            Text(when {
                saving -> "等待电脑确认"
                last == 0 -> "当前模型仅支持这一档"
                index < 0 -> "选择可用档位"
                else -> "共 ${levels.size} 档"
            }, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
        }
        Canvas(Modifier.fillMaxWidth().height(56.dp).graphicsLayer()
            .semantics {
                contentDescription = "思考强度滑块"
                stateDescription = description
                progressBarRangeInfo = ProgressBarRangeInfo(index.coerceAtLeast(0).toFloat(), 0f..last.toFloat(), (last - 1).coerceAtLeast(0))
                if (active) setProgress { choose(it.coerceIn(0f, last.toFloat())) } else disabled()
            }
            .onKeyEvent { event ->
                if (!active || event.type != KeyEventType.KeyDown) return@onKeyEvent false
                val target = when (event.key) {
                    Key.DirectionRight -> index + if (rtl) -1 else 1
                    Key.DirectionLeft -> index + if (rtl) 1 else -1
                    Key.DirectionUp -> index + 1
                    Key.DirectionDown -> index - 1
                    Key.MoveHome -> 0
                    Key.MoveEnd -> last
                    else -> return@onKeyEvent false
                }
                choose(target.coerceIn(0, last).toFloat())
                true
            }.focusable(enabled = active)
            .pointerInput(levels, current, active, rtl) {
                if (!active) return@pointerInput
                awaitEachGesture {
                    val down = awaitFirstDown()
                    val width = size.width.toFloat()
                    val start = down.position
                    fun at(x: Float) = effortPosition(x, width, levels.size, rtl)
                    val thumbX = width * (effortDrawPosition(drag, release, position.value, last) + .5f) / levels.size
                    val onHandle = abs(start.x - (if (rtl) width - thumbX else thumbX)) <= 18.dp.toPx()
                    var commit: Float? = null
                    down.consume()
                    if (onHandle) drag = at(start.x)
                    try {
                        while (true) {
                            val event = awaitPointerEvent()
                            val point = event.changes.singleOrNull() ?: break
                            if (point.id != down.id || point.isConsumed) break
                            val x = point.position.x
                            if (point.changedToUpIgnoreConsumed()) {
                                if (point.position.y in -size.height.toFloat()..(size.height * 2f)) commit = at(x)
                                point.consume()
                                break
                            }
                            if (drag == null && abs(x - start.x) < viewConfiguration.touchSlop / 2) continue
                            drag = at(x)
                            point.consume()
                        }
                    } finally {
                        release = drag
                        drag = null
                        revision++
                    }
                    commit?.let { choose(it) }
                }
            }) {
            val step = size.width / levels.size
            val y = size.height / 2f
            val x = effortDrawPosition(drag, release, position.value, last)
            fun center(i: Float): Float = if (rtl) size.width - (i + .5f) * step else (i + .5f) * step
            val cx = center(x)
            val track = 10.dp.toPx()
            val start = step / 2 - track
            val radius = CornerRadius(track)
            drawRoundRect(colors.surfaceVariant, Offset(start, y - track),
                Size(step * last + 2 * track, 2 * track), radius)
            if (index >= 0) {
                val offset = Offset(if (rtl) cx - track else start, y - track)
                val filled = Size(x * step + 2 * track, 2 * track)
                if (highest) {
                    val shift = -size.width * flow.value
                    drawRoundRect(Brush.horizontalGradient(listOf(colors.primary, colors.secondary, colors.tertiary, colors.primary),
                        startX = shift, endX = shift + size.width, tileMode = TileMode.Repeated), offset, filled, radius)
                } else drawRoundRect(colors.primary, offset, filled, radius)
            }
            for (slot in levels.indices) {
                val tint = if (index >= 0 && slot <= x) colors.onPrimary else colors.onSurfaceVariant
                drawCircle(tint.copy(alpha = .7f), 2.dp.toPx(), Offset(center(slot.toFloat()), y))
            }
            if (index < 0) return@Canvas
            val accent = if (highest) colors.secondary else colors.primary
            val k = stretch.value
            val w = (28f + 14f * k).dp.toPx()
            val h = (28f - 2f * k).dp.toPx()
            val origin = Offset(cx - w / 2f, y - h / 2f)
            val corner = CornerRadius(h / 2f)
            val dim = Size(w, h)
            if (highest && pulse.value < 1f) {
                drawCircle(accent.copy(alpha = .72f * (1f - pulse.value)), (14f + 10f * pulse.value).dp.toPx(),
                    Offset(cx, y), style = Stroke(1.5.dp.toPx()))
            }
            drawRoundRect(Color.Black.copy(alpha = .1f), origin + Offset(0f, 2.dp.toPx()), dim, corner)
            drawRoundRect(colors.surface, origin, dim, corner)
            drawRoundRect(accent, origin, dim, corner, style = Stroke(2.dp.toPx()))
        }
        Row(Modifier.fillMaxWidth().selectableGroup()) {
            levels.forEachIndexed { i, level ->
                val chosen = index == i
                Surface(selected = chosen, onClick = { choose(i.toFloat()) }, enabled = active,
                    modifier = Modifier.weight(1f).heightIn(min = 48.dp), shape = MomShape.item,
                    color = if (chosen) colors.primaryContainer else Color.Transparent,
                    contentColor = if (chosen) colors.onPrimaryContainer else colors.onSurfaceVariant) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(thinkingLabel(level), style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }
}
