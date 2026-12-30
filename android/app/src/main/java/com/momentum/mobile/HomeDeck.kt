package com.momentum.mobile

import androidx.compose.animation.core.AnimationState
import androidx.compose.animation.core.animateDecay
import androidx.compose.animation.core.animateTo
import androidx.compose.animation.rememberSplineBasedDecay
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.*

internal fun deckTarget(fraction: Float, speed: Float, wasOpen: Boolean): Boolean = when {
    speed > 1.35f -> true
    speed < -1.35f -> false
    else -> fraction >= if (wasOpen) .64f else .36f
}

internal fun deckReveal(progress: Float, start: Float, end: Float): Float {
    val x = ((progress - start) / (end - start)).coerceIn(0f, 1f)
    return x * x * (3f - 2f * x)
}

// 后排等上方卡面让出标题区再显示内容，避免文字从另一张卡的底缘穿出。
internal fun deckBodyReveal(index: Int, progress: Float): Float {
    if (index == 0) return deckReveal(progress, .23f, .63f)
    val depth = (index - 1).coerceAtMost(2)
    return deckReveal(progress, .59f + .04f * depth, .87f + .04f * depth)
}

internal fun deckOffset(index: Int, progress: Float, lip: Int, strides: IntArray): Float {
    var y = 0f
    for (i in 0 until index) {
        val step = if (i < 2) lip else 0
        y += step + (strides[i] - step) * deckReveal(progress, .05f + i * .04f, .97f)
    }
    return y
}

// 一个坐标贯穿叠放、展开、滚动。拖动直接改变它，松手才启用衰减或吸附。
@Stable
internal class DeckMotion(val initialOpen: Boolean = false) {
    var fraction by mutableFloatStateOf(if (initialOpen) 1f else 0f)
        private set
    var scroll by mutableFloatStateOf(0f)
        private set
    var pull by mutableFloatStateOf(0f)
        private set
    var travel = 1f
    var maxScroll by mutableFloatStateOf(0f)
    var animation: Job? = null
    var targetOpen by mutableStateOf(initialOpen)
    val position get() = fraction * travel + scroll.coerceAtMost(maxScroll) + pull
    // 横向离开时可能正处在纵向动画中。暂停在目标态，不把半展开或边缘拉伸保留到下次访问。
    fun leavePage() {
        animation?.cancel()
        animation = null
        moveTo(if (targetOpen) travel + scroll else 0f)
    }
    fun moveTo(px: Float, elastic: Boolean = false) {
        val limit = travel + maxScroll
        val next = px.coerceIn(0f, limit)
        fraction = (next / travel).coerceIn(0f, 1f)
        scroll = (next - travel).coerceIn(0f, maxScroll)
        pull = if (elastic) (px - next).coerceIn(-travel * .13f, travel * .13f) else 0f
    }
    fun dragBy(delta: Float) {
        val amount = position + delta
        val bounded = amount.coerceIn(0f, travel + maxScroll)
        val beyond = amount - bounded
        val previous = if (beyond * pull > 0) pull else 0f
        moveTo(bounded + previous + (beyond - previous) * .18f, true)
    }
    suspend fun settle(open: Boolean, speed: Float = 0f) {
        targetOpen = open
        val end = if (open) travel else 0f
        val start = position
        val v = speed.coerceIn(-travel * 3f, travel * 3f)
        AnimationState(start, v).animateTo(end, MomMotion.spatial()) {
            // 松手后的微量越界只移动整体，不让内容从已展开变回半透明。
            if (open && value > travel && start <= travel) {
                moveTo(travel)
                pull = (value - travel).coerceAtMost(travel * .05f)
            } else moveTo(value, elastic = true)
        }
        moveTo(end)
    }
}

@Composable
internal fun WorkDeck(
    motion: DeckMotion, modifier: Modifier, onOpenChange: (Boolean) -> Unit,
    greeting: @Composable () -> Unit, cards: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val decay = rememberSplineBasedDecay<Float>()
    val drag = rememberDraggableState { delta -> motion.dragBy(-delta) }
    // 系统返回、点击和松手共用同一条动画路径，新的触摸可在任意帧接管。
    val expanded by remember(motion) { derivedStateOf { motion.fraction >= .995f } }
    val action by rememberUpdatedState(onOpenChange)
    val moving by remember(motion) { derivedStateOf { motion.fraction > .001f && motion.fraction < .999f } }
    Layout(content = {
        greeting()
        cards()
    }, modifier = modifier.clipToBounds().semantics {
        if (expanded) {
            collapse("收起工作卡片") { action(false); true }
            verticalScrollAxisRange = ScrollAxisRange(
                { motion.scroll.coerceAtMost(motion.maxScroll) }, { motion.maxScroll })
            scrollBy { _, y ->
                motion.animation?.cancel()
                motion.moveTo((motion.position + y).coerceAtLeast(motion.travel))
                true
            }
        } else expand("展开工作卡片") { action(true); true }
    }.draggable(drag, Orientation.Vertical, startDragImmediately = moving,
        onDragStarted = { motion.animation?.cancel() },
        onDragStopped = { velocity ->
            val speed = -velocity
            motion.animation = scope.launch {
                if (motion.fraction >= 1f && (motion.scroll > 0 || speed > 0f)) {
                    motion.targetOpen = true
                    motion.moveTo(motion.position)
                    AnimationState(motion.position, speed).animateDecay(decay) {
                        val bounded = value.coerceIn(motion.travel, motion.travel + motion.maxScroll)
                        motion.moveTo(bounded)
                        if (bounded != value) cancelAnimation()
                    }
                } else {
                    val open = deckTarget(motion.fraction, speed / motion.travel, motion.targetOpen)
                    motion.settle(open, speed)
                }
            }
        })) { children, constraints ->
        val width = constraints.maxWidth
        val height = constraints.maxHeight
        val child = Constraints.fixedWidth(width)
        // 展开内容的尺寸由内层独立测量；拖动不改变文本宽度，不反复排版。
        val items = children.drop(1).map { it.measure(child) }
        val inset = 12.dp.roundToPx()
        val spacing = 12.dp.roundToPx()
        val lip = 8.dp.roundToPx()
        // 横屏、分屏与大字号下先留出首卡的可点击区域，问候区按剩余高度自适应。
        val compactCard = max(48.dp.roundToPx(), 22.sp.roundToPx() + 19.sp.roundToPx() + 3.dp.roundToPx()) + 26.dp.roundToPx()
        val reserve = max(110.dp.roundToPx(), compactCard + 2 * lip + inset)
        val title = children.first().measure(child.copy(maxHeight = (height - reserve - inset).coerceAtLeast(0)))
        val rest = ((height * .48f).roundToInt() - title.height).coerceIn(inset,
            (height - title.height - reserve).coerceAtLeast(inset))
        motion.travel = (rest - inset).coerceAtLeast(100.dp.roundToPx()).toFloat()
        val extent = inset + title.height + items.sumOf { it.height + spacing } + inset
        motion.maxScroll = (extent - height).coerceAtLeast(0).toFloat()
        // 只在尺寸或卡组变化时计算间距。位移、缩放与淡入直接更新已有图层，
        // 滚动与拖动期间不重新执行父布局和每一张卡片的放置逻辑。
        val titleHeight = title.height
        val strides = IntArray(items.size) { i -> items[i].height + spacing }
        fun top(p: Float) = rest + (inset - rest) * p - motion.scroll.coerceAtMost(motion.maxScroll) - motion.pull
        layout(width, height) {
            title.placeRelativeWithLayer(0, 0) {
                compositingStrategy = CompositingStrategy.ModulateAlpha
                translationY = top(motion.fraction)
                alpha = 1f - .86f * (motion.scroll / titleHeight.coerceAtLeast(1)).coerceIn(0f, 1f)
            }
            items.forEachIndexed { i, card ->
                card.placeRelativeWithLayer(0, 0, zIndex = (items.size - i).toFloat()) {
                    val p = motion.fraction
                    val fan = if (i == 0) p else deckReveal(p, (i - 1) * .045f, 1f)
                    val y = top(p) + titleHeight + deckOffset(i, p, lip, strides)
                    compositingStrategy = CompositingStrategy.ModulateAlpha
                    translationY = y
                    scaleX = 1f - i.coerceAtMost(2) * .049f * (1f - fan)
                    alpha = when {
                        y >= height || y + size.height <= 0f -> 0f
                        i < 3 -> 1f
                        else -> deckReveal(p, .12f, .65f)
                    }
                }
            }
        }
    }
}

// 从固定高度的文本层中揭开卡片。仅在画布上插值圆角和高度，避免路径阴影、离屏遮罩和文字重排。
@Composable
internal fun DeckFace(motion: DeckMotion, index: Int, modifier: Modifier, wash: Brush, rim: Color,
    compact: @Composable () -> Unit, detail: @Composable () -> Unit) {
    var compactPixels by remember { mutableIntStateOf(0) }
    Layout(content = { compact(); detail() }, modifier = modifier.drawWithCache {
        val line = Stroke(1.dp.toPx())
        val radius = CornerRadius(24.dp.toPx())
        val tint = Color.Black.copy(alpha = .045f)
        val dy = androidx.compose.ui.geometry.Offset(0f, 2.dp.toPx())
        onDrawWithContent {
            val p = motion.fraction
            val h = compactPixels + (size.height - compactPixels) * p
            val bounds = Size(size.width, h)
            if (p == 0f || p == 1f) drawRoundRect(tint, topLeft = dy, size = bounds, cornerRadius = radius)
            drawRoundRect(wash, size = bounds, cornerRadius = radius)
            drawRoundRect(rim, size = bounds, cornerRadius = radius, style = line)
            if (p >= .999f || p == 0f) drawContent()
            else clipRect(bottom = h) { this@onDrawWithContent.drawContent() }
        }
    }) { children, constraints ->
        val fixed = Constraints.fixedWidth(constraints.maxWidth)
        val front = children[0].measure(fixed)
        val body = children[1].measure(fixed)
        compactPixels = front.height
        layout(constraints.maxWidth, max(front.height, body.height)) {
            body.placeRelativeWithLayer(0, 0) {
                val fadeIn = deckBodyReveal(index, motion.fraction)
                compositingStrategy = CompositingStrategy.ModulateAlpha
                alpha = fadeIn
                translationY = -(1f - fadeIn) * 8.dp.toPx()
            }
            if (index == 0) front.placeRelativeWithLayer(0, 0) {
                val fadeOut = deckReveal(motion.fraction, .05f, .30f)
                compositingStrategy = CompositingStrategy.ModulateAlpha
                alpha = 1f - fadeOut
                translationY = fadeOut * 5.dp.toPx()
            }
        }
    }
}
