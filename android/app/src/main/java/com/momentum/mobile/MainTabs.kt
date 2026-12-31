package com.momentum.mobile

import androidx.compose.animation.core.AnimationState
import androidx.compose.animation.core.animateTo
import androidx.compose.foundation.gestures.ScrollScope
import androidx.compose.foundation.gestures.TargetedFlingBehavior
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.PagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import kotlin.math.abs
import kotlin.math.sign
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.semantics

internal enum class Tab(val title: String) { Projects("会话"), Mlin("Mlin"), Profile("更多") }

// 每个页签只对应一个物理页面。首页左侧交给项目抽屉，末页到边界即停。
internal val tabPageCount = Tab.entries.size
internal fun pageTab(page: Int): Tab = Tab.entries[page.coerceIn(0, Tab.entries.lastIndex)]

internal fun dockPagePosition(page: Int, offset: Float): Float =
    (page + offset).coerceIn(0f, Tab.entries.lastIndex.toFloat())

internal fun homeTint(page: Int, offset: Float): Float =
    (1f - dockPagePosition(page, offset)).coerceIn(0f, 1f)

internal fun dockStretch(position: Float): Float {
    val t = position.coerceIn(0f, Tab.entries.lastIndex.toFloat()) % 1f
    return 4f * t * (1f - t)
}

private const val tabSnapThreshold = .34f

// Pager 的最后一个布局位置可能落后于手指。完整越过半屏，或最后一段才越过
// 吸附阈值时，按松手位置确定相邻页。短甩和回拉沿用原生判断，正数表示前进。
internal fun tabReleaseTarget(
    start: Int, move: Float, end: Float, vertical: Float, width: Int, slop: Float
): Int? {
    if (width <= 0 || start !in Tab.entries.indices || abs(move) <= slop) return null
    val threshold = width * tabSnapThreshold
    val travel = abs(end)
    val sampled = abs(move)
    if (sampled >= threshold && travel <= slop && abs(vertical) < sampled) return start
    if (travel < threshold || travel <= abs(vertical) || move * end <= 0f || sampled > travel + slop) return null
    val crossedOnRelease = sampled < threshold && travel - sampled > slop
    if (travel < width * .5f && !crossedOnRelease) return null
    return (start + end.sign.toInt()).takeIf { it in Tab.entries.indices }
}

// 只给当前拖动的原生 fling 提供一次目标，不另起翻页任务。新的触摸能随时取消吸附。
private class TabFling(
    val pager: PagerState, private val normal: TargetedFlingBehavior
) : TargetedFlingBehavior {
    var releasePage: Int? = null

    override suspend fun ScrollScope.performFling(
        initialVelocity: Float, onRemainingDistanceUpdated: (Float) -> Unit
    ): Float {
        val destination = releasePage
        releasePage = null
        val stride = pager.layoutInfo.pageSize + pager.layoutInfo.pageSpacing
        if (destination == null || stride <= 0) {
            val scroll = this
            return with(normal) { scroll.performFling(initialVelocity, onRemainingDistanceUpdated) }
        }
        val distance = (destination - pager.currentPage - pager.currentPageOffsetFraction) * stride
        val velocity = (initialVelocity * distance.sign).coerceIn(0f, stride * 4f) * distance.sign
        var consumed = 0f
        onRemainingDistanceUpdated(distance)
        AnimationState(0f, velocity).animateTo(distance, MomMotion.track()) {
            val step = value.coerceIn(minOf(0f, distance), maxOf(0f, distance)) - consumed
            consumed += scrollBy(step)
            onRemainingDistanceUpdated(distance - consumed)
            if (abs(distance - consumed) < .5f) cancelAnimation()
        }
        return 0f
    }
}

private fun Modifier.trackTabRelease(fling: TabFling, layoutDirection: LayoutDirection): Modifier = pointerInput(fling, layoutDirection) {
    val pager = fling.pager
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        fling.releasePage = null
        if (down.isConsumed || pager.isScrollInProgress || abs(pager.currentPageOffsetFraction) > .01f) return@awaitEachGesture
        val start = pager.currentPage
        val direction = if (layoutDirection == LayoutDirection.Ltr) -1f else 1f
        var move = 0f
        while (true) {
            val change = awaitPointerEvent(PointerEventPass.Initial).changes.singleOrNull() ?: break
            if (change.id != down.id || change.isConsumed) break
            val delta = change.position - down.position
            if (change.changedToUpIgnoreConsumed()) {
                fling.releasePage = tabReleaseTarget(start, move, delta.x * direction, delta.y, size.width, viewConfiguration.touchSlop)
                break
            }
            move = delta.x * direction
        }
    }
}

@Composable
internal fun MainTabs(
    pager: PagerState, enabled: Boolean, modifier: Modifier,
    content: @Composable (tab: Tab, selected: Boolean) -> Unit
) {
    val native = PagerDefaults.flingBehavior(
        state = pager, snapAnimationSpec = MomMotion.track(), snapPositionalThreshold = tabSnapThreshold
    )
    val fling = remember(pager, native, enabled) { TabFling(pager, native) }
    val reviewed = if (BuildConfig.QA_FIXTURES) modifier.pagerReview(pager, enabled) else modifier
    val swipe = if (enabled) reviewed.trackTabRelease(fling, LocalLayoutDirection.current) else reviewed
    HorizontalPager(
        state = pager,
        overscrollEffect = null,
        modifier = swipe.semantics { collectionInfo = CollectionInfo(1, Tab.entries.size) },
        userScrollEnabled = enabled,
        flingBehavior = fling
    ) { page ->
        val active = pager.settledPage == page
        // 邻页可被原生预取，只有停稳的页面响应返回、参与读屏和激活网络访问。
        val tab = pageTab(page)
        val accessibility = if (active) Modifier.semantics {
            collectionItemInfo = CollectionItemInfo(0, 1, tab.ordinal, 1)
        } else Modifier.clearAndSetSemantics {}.focusProperties { canFocus = false }
        Box(Modifier.fillMaxSize().then(accessibility)) { content(tab, active) }
    }
}
