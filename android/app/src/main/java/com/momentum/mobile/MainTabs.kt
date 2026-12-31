package com.momentum.mobile

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.PagerState
import androidx.compose.runtime.Composable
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
    HorizontalPager(
        state = pager,
        overscrollEffect = null,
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
