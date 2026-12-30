package com.momentum.mobile

import androidx.compose.animation.core.AnimationState
import androidx.compose.animation.core.DecayAnimationSpec
import androidx.compose.animation.core.animateDecay
import androidx.compose.animation.core.animateTo
import androidx.compose.animation.rememberSplineBasedDecay
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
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
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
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

private val deckSpacing = 12.dp
private val deckRadius = 24.dp

// 展开的前半程，前卡实际高度增长快于相邻卡间距。只裁去必定被前卡遮住的部分，
// 给圆角、边线和按压缩放留出余量。无需每帧把所有叠放卡面的渐变重复绘制出来。
internal fun coveredTop(index: Int, progress: Float, compactHeight: Int, margin: Float): Float =
    if (index == 0 || progress >= .5f) 0f else (compactHeight * (1f - progress) - margin).coerceAtLeast(0f)

private fun deckStep(index: Int, progress: Float, lip: Int, stride: Int): Float {
    val step = if (index < 2) lip else 0
    return step + (stride - step) * deckReveal(progress, .05f + index * .04f, .97f)
}

internal fun deckOffset(index: Int, progress: Float, lip: Int, strides: IntArray): Float {
    var y = 0f
    for (i in 0 until index) y += deckStep(i, progress, lip, strides[i])
    return y
}

// 折叠态只展示第一张卡的内容。其余卡面沿用同样的行高，不再重复排版隐藏的标题和插图。
private fun Density.compactCardHeight() =
    max(48.dp.roundToPx(), 22.sp.roundToPx() + 19.sp.roundToPx() + 3.dp.roundToPx()) + 2 * 13.dp.roundToPx()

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
        private set
    var targetOpen by mutableStateOf(initialOpen)
    // 首尾过渡页复用同一个 DeckMotion。旧页最后送达的 stop 不能接手新页的动画。
    private var dragOwner: CoroutineScope? = null

    fun beginDrag(owner: CoroutineScope) {
        stopMotion()
        dragOwner = owner
    }

    fun dragging(owner: CoroutineScope) = dragOwner === owner

    fun endDrag(owner: CoroutineScope, speed: Float, decay: DecayAnimationSpec<Float>) {
        if (!dragging(owner)) return
        animate(owner) { finishDrag(speed, decay) }
    }

    fun stopMotion() {
        dragOwner = null
        animation?.cancel()
        animation = null
    }

    fun animate(scope: CoroutineScope, block: suspend DeckMotion.() -> Unit) {
        stopMotion()
        animation = scope.launch(start = CoroutineStart.UNDISPATCHED) { block() }
    }
    val position get() = fraction * travel + scroll.coerceAtMost(maxScroll) + pull
    // 横向离开时可能正处在纵向动画中。暂停在目标态，不把半展开或边缘拉伸保留到下次访问。
    fun leavePage() {
        stopMotion()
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
        // 仅继续向外拉时施加阻尼。反向拖动从手指当前位置直接回收，跨越边界不跳变。
        if (beyond * delta <= 0f) {
            moveTo(amount, elastic = true)
            return
        }
        val previous = if (beyond * pull > 0) pull else 0f
        moveTo(bounded + previous + (beyond - previous) * .18f, elastic = true)
    }
    // 把底部弹性位移归零，保持最后一张卡的滚动位置。恢复过程中可随时被新的触摸接管。
    private suspend fun releasePull() {
        if (pull == 0f) return
        AnimationState(pull).animateTo(0f, MomMotion.effects()) {
            pull = value
            if (abs(value) < .5f) cancelAnimation()
        }
        pull = 0f
    }

    private suspend fun finishDrag(speed: Float, decay: DecayAnimationSpec<Float>) {
        if (fraction < 1f || scroll == 0f && speed <= 0f && pull == 0f) {
            settle(deckTarget(fraction, speed / travel, targetOpen), speed)
            return
        }
        targetOpen = true
        if (pull != 0f) {
            releasePull()
            return
        }
        if (speed == 0f || speed > 0f && scroll >= maxScroll) return
        AnimationState(position, speed).animateDecay(decay) {
            val bounded = value.coerceIn(travel, travel + maxScroll)
            moveTo(bounded)
            if (bounded != value) cancelAnimation()
        }
    }

    suspend fun resumeAfterTouch() {
        if (targetOpen && fraction == 1f) releasePull() else settle(targetOpen)
    }

    suspend fun settle(open: Boolean, speed: Float = 0f) {
        targetOpen = open
        val end = if (open) travel else 0f
        val start = position
        if (start == end) return
        val v = speed.coerceIn(-travel * 3f, travel * 3f)
        AnimationState(start, v).animateTo(end, MomMotion.spatial()) {
            // 松手后的微量越界只移动整体，不让内容从已展开变回半透明。
            if (open && value > travel && start <= travel) {
                moveTo(travel)
                pull = (value - travel).coerceAtMost(travel * .05f)
            } else moveTo(value, elastic = true)
            // Float 动画默认会继续追踪百分之一像素，像素静止后及时停止请求帧。
            if (abs(value - end) < .5f && abs(velocity) < 20f) cancelAnimation()
        }
        moveTo(end)
    }
}

// 按下即暂停惯性，方向仍由原生 draggable 和外层 HorizontalPager 通过 touch slop 决定。
// 只有用来停住惯性的那次轻触要拦截抬手，避免误点正在手指下方经过的任务。
private fun Modifier.pauseDeckOnTouch(motion: DeckMotion, scope: CoroutineScope) = pointerInput(motion) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val interrupted = motion.animation?.takeIf { it.isActive } ?: return@awaitEachGesture
        interrupted.cancel()
        var moved = false
        while (motion.animation === interrupted) {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            if (!moved) moved = event.changes.size > 1 ||
                (event.changes.first().position - down.position).getDistance() > viewConfiguration.touchSlop
            if (event.changes.none { it.pressed }) {
                if (!moved) event.changes.forEach { it.consume() }
                if (motion.animation === interrupted) motion.animate(scope) { resumeAfterTouch() }
                break
            }
        }
    }
}

@Composable
internal fun WorkDeck(
    motion: DeckMotion, modifier: Modifier, onOpenChange: (Boolean) -> Unit, interactive: Boolean,
    greeting: @Composable () -> Unit, cards: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val decay = rememberSplineBasedDecay<Float>()
    val active by rememberUpdatedState(interactive)
    val drag = rememberDraggableState { delta ->
        if (active && motion.dragging(scope)) motion.dragBy(-delta)
    }
    DisposableEffect(motion, interactive) {
        onDispose { if (interactive) motion.leavePage() }
    }
    // 系统返回、点击和松手共用同一条动画路径，新的触摸可在任意帧接管。
    val expanded by remember(motion) { derivedStateOf { motion.fraction >= .995f } }
    val action by rememberUpdatedState(onOpenChange)
    Layout(content = {
        greeting()
        cards()
    }, modifier = modifier.clipToBounds().semantics {
        if (expanded) {
            collapse("收起工作卡片") { action(false); true }
            verticalScrollAxisRange = ScrollAxisRange(
                { motion.scroll.coerceAtMost(motion.maxScroll) }, { motion.maxScroll })
            scrollBy { _, y ->
                motion.stopMotion()
                motion.moveTo((motion.position + y).coerceAtLeast(motion.travel))
                true
            }
        } else expand("展开工作卡片") { action(true); true }
    }.then(if (interactive) Modifier.pauseDeckOnTouch(motion, scope) else Modifier)
        .draggable(drag, Orientation.Vertical, enabled = interactive,
            onDragStarted = { if (active) motion.beginDrag(scope) },
            onDragStopped = { velocity -> if (active) motion.endDrag(scope, -velocity, decay) })) { children, constraints ->
        val width = constraints.maxWidth
        val height = constraints.maxHeight
        val child = Constraints.fixedWidth(width)
        // 展开内容的尺寸由内层独立测量；拖动不改变文本宽度，不反复排版。
        val items = children.drop(1).map { it.measure(child) }
        val inset = 12.dp.roundToPx()
        val spacing = deckSpacing.roundToPx()
        val lip = 8.dp.roundToPx()
        // 横屏、分屏与大字号下先留出首卡的可点击区域，问候区按剩余高度自适应。
        val compactCard = compactCardHeight()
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
    Layout(content = { if (index == 0) compact(); detail() }, modifier = modifier.drawWithCache {
        val line = Stroke(1.dp.toPx())
        val radius = CornerRadius(deckRadius.toPx())
        val margin = (deckRadius + deckSpacing + 6.dp).toPx()
        val tint = Color.Black.copy(alpha = .045f)
        val dy = androidx.compose.ui.geometry.Offset(0f, 2.dp.toPx())
        onDrawWithContent {
            val p = motion.fraction
            val h = compactPixels + (size.height - compactPixels) * p
            val bounds = Size(size.width, h)
            if (p == 0f || p == 1f) clipRect(top = (h - radius.y).coerceAtLeast(0f), bottom = h + dy.y) {
                drawRoundRect(tint, topLeft = dy, size = bounds, cornerRadius = radius)
            }
            val hidden = coveredTop(index, p, compactPixels, margin)
            if (hidden > 0f) {
                // 后卡的正文要到 59% 后才显现，此阶段没有需要绘制的文字层。
                clipRect(top = hidden) {
                    drawRoundRect(wash, size = bounds, cornerRadius = radius)
                    drawRoundRect(rim, size = bounds, cornerRadius = radius, style = line)
                }
            } else {
                drawRoundRect(wash, size = bounds, cornerRadius = radius)
                drawRoundRect(rim, size = bounds, cornerRadius = radius, style = line)
                if (p >= .999f || p == 0f) drawContent()
                else clipRect(bottom = h) { this@onDrawWithContent.drawContent() }
            }
        }
    }) { children, constraints ->
        val fixed = Constraints.fixedWidth(constraints.maxWidth)
        val front = if (index == 0) children.first().measure(fixed) else null
        val body = children.last().measure(fixed)
        val compactHeight = front?.height ?: compactCardHeight()
        compactPixels = compactHeight
        layout(constraints.maxWidth, max(compactHeight, body.height)) {
            body.placeRelativeWithLayer(0, 0) {
                val fadeIn = deckBodyReveal(index, motion.fraction)
                compositingStrategy = CompositingStrategy.ModulateAlpha
                alpha = fadeIn
                translationY = -(1f - fadeIn) * 8.dp.toPx()
            }
            front?.placeRelativeWithLayer(0, 0) {
                val fadeOut = deckReveal(motion.fraction, .05f, .30f)
                compositingStrategy = CompositingStrategy.ModulateAlpha
                alpha = 1f - fadeOut
                translationY = fadeOut * 5.dp.toPx()
            }
        }
    }
}
