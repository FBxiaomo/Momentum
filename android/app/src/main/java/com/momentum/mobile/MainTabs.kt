package com.momentum.mobile

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.PagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.flow.collect
import kotlin.math.abs

internal enum class Tab(val title: String) { Projects("首页"), Mlin("Mlin"), Profile("我的") }

// 只有首尾各一个过渡页。松手停稳后无动画归位，不会随使用时长累积页面状态。
internal val tabPageCount = Tab.entries.size + 2
internal fun canonicalPage(tab: Tab) = tab.ordinal + 1
internal fun pageTab(page: Int): Tab = Tab.entries[(page + Tab.entries.size - 1) % Tab.entries.size]

internal fun nearestPage(page: Int, tab: Tab): Int {
    val canonical = canonicalPage(tab)
    return when {
        tab == Tab.Profile && page <= 1 -> 0
        tab == Tab.Projects && page >= tabPageCount - 2 -> tabPageCount - 1
        else -> canonical
    }
}

// currentPage 在手指跨过中心线时改变。按两端的真实页签插值，跨首尾也不跳。
internal fun dockPagePosition(page: Int, offset: Float): Float {
    val from = pageTab(page).ordinal
    val next = (page + if (offset < 0f) -1 else 1).coerceIn(0, tabPageCount - 1)
    return from + (pageTab(next).ordinal - from) * abs(offset).coerceIn(0f, 1f)
}

internal fun homeTint(page: Int, offset: Float): Float {
    val distance = abs(offset).coerceIn(0f, 1f)
    return when {
        pageTab(page) == Tab.Projects -> 1f - distance
        pageTab(page + if (offset < 0f) -1 else 1) == Tab.Projects -> distance
        else -> 0f
    }
}

@Composable
internal fun MainTabs(
    pager: PagerState, enabled: Boolean, modifier: Modifier,
    content: @Composable (tab: Tab, selected: Boolean) -> Unit
) {
    LaunchedEffect(pager) {
        snapshotFlow { if (pager.isScrollInProgress) null else pager.currentPage }.collect { page ->
            if (page == 0 || page == tabPageCount - 1) {
                pager.requestScrollToPage(canonicalPage(pageTab(page)))
            }
        }
    }
    HorizontalPager(
        state = pager,
        // 循环用的两个过渡位置不计入读屏的总页数。
        modifier = modifier.semantics { collectionInfo = CollectionInfo(1, Tab.entries.size) },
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
