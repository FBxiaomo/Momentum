package com.momentum.mobile

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.PagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.semantics

internal enum class Tab(val title: String) { Projects("首页"), Mlin("Mlin"), Profile("我的") }

// 每个页签只对应一个物理页面。首页左侧交给项目抽屉，末页到边界即停。
internal val tabPageCount = Tab.entries.size
internal fun pageTab(page: Int): Tab = Tab.entries[page.coerceIn(0, Tab.entries.lastIndex)]

internal fun dockPagePosition(page: Int, offset: Float): Float =
    (page + offset).coerceIn(0f, Tab.entries.lastIndex.toFloat())

internal fun homeTint(page: Int, offset: Float): Float =
    (1f - dockPagePosition(page, offset)).coerceIn(0f, 1f)

@Composable
internal fun MainTabs(
    pager: PagerState, enabled: Boolean, modifier: Modifier,
    content: @Composable (tab: Tab, selected: Boolean) -> Unit
) {
    // 仅隔离模拟器显式开启。只记录相对位移和换页状态，不读文本、触点位置或设备信息。
    val probe = if (BuildConfig.QA_FIXTURES && android.util.Log.isLoggable("MomentumSwipe", android.util.Log.DEBUG)) {
        LaunchedEffect(pager, enabled) {
            snapshotFlow {
                "enabled=$enabled scrolling=${pager.isScrollInProgress} page=${pager.currentPage} " +
                    "settled=${pager.settledPage} target=${pager.targetPage}"
            }.collect { android.util.Log.d("MomentumSwipe", it) }
        }
        Modifier.pointerInput(pager, enabled) {
            awaitEachGesture {
                val start = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                val width = size.width.coerceAtLeast(1)
                val page = pager.currentPage
                var count = 0
                var consumed = 0
                var moved = 0
                var last = 0
                var elapsed = 0L
                try {
                    do {
                        val event = awaitPointerEvent(PointerEventPass.Final)
                        val change = event.changes.firstOrNull { it.id == start.id } ?: break
                        elapsed = change.uptimeMillis - start.uptimeMillis
                        last = ((change.position.x - start.position.x) * 1000 / width).toInt()
                        if (change.pressed && change.previousPressed) {
                            moved = last
                            count++
                            if (change.isConsumed) consumed++
                        }
                    } while (change.pressed)
                } finally {
                    android.util.Log.d("MomentumSwipe", "from=$page enabled=$enabled ms=$elapsed moves=$count " +
                        "consumed=$consumed move=$moved end=$last offset=${(pager.currentPageOffsetFraction * 1000).toInt()}")
                }
            }
        }
    } else Modifier
    HorizontalPager(
        state = pager,
        overscrollEffect = null,
        modifier = modifier.then(probe).semantics { collectionInfo = CollectionInfo(1, Tab.entries.size) },
        userScrollEnabled = enabled,
        flingBehavior = PagerDefaults.flingBehavior(
            state = pager, snapAnimationSpec = MomMotion.track(), snapPositionalThreshold = .34f
        )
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
