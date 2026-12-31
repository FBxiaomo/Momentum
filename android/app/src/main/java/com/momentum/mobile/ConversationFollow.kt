package com.momentum.mobile

import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch

// 跟随开关与列表位置一起跨页保存，不能因为回到会话或键盘改变高度就打断阅读。
@Composable
internal fun rememberConversationFollow(list: LazyListState, onDrag: () -> Unit = {}): MutableState<Boolean> {
    val following = rememberSaveable { mutableStateOf(true) }
    val dragging by list.interactionSource.collectIsDraggedAsState()
    val atEnd by remember(list) {
        derivedStateOf { list.layoutInfo.totalItemsCount > 0 && !list.canScrollForward }
    }
    LaunchedEffect(dragging, atEnd) {
        if (dragging) {
            following.value = false
            onDrag()
        } else if (atEnd) following.value = true
    }
    LaunchedEffect(list) {
        // 只响应实际行高和视口变化，避免每个文本增量都抢占滚动。
        snapshotFlow {
            val l = list.layoutInfo
            Triple(l.totalItemsCount, l.visibleItemsInfo.lastOrNull()?.size, l.viewportEndOffset - l.afterContentPadding)
        }.conflate().collect {
            if (following.value && !list.isScrollInProgress && list.canScrollForward) list.showTail(false)
        }
    }
    return following
}

private suspend fun LazyListState.showTail(animate: Boolean) {
    val last = layoutInfo.totalItemsCount - 1
    if (last < 0) return
    if (animate) animateScrollToItem(last)
    else if (layoutInfo.visibleItemsInfo.lastOrNull()?.index != last) scrollToItem(last)
    val info = layoutInfo
    val tail = info.visibleItemsInfo.lastOrNull() ?: return
    val delta = tail.offset + tail.size + info.afterContentPadding - info.viewportEndOffset
    if (tail.index == last && delta > 0) scrollBy(delta.toFloat())
}

@Composable
internal fun BoxScope.LatestMessageButton(list: LazyListState, bottom: Dp, reached: () -> Unit) {
    val scope = rememberCoroutineScope()
    Surface(onClick = { scope.launch { list.showTail(true); reached() } },
        modifier = Modifier.align(Alignment.BottomEnd).padding(end = 14.dp, bottom = bottom + 5.dp).size(48.dp),
        shape = MomShape.capsule, shadowElevation = 4.dp) {
        Box(contentAlignment = Alignment.Center) { MomentumIcon(MomentumGlyph.Latest, "回到最新消息") }
    }
}
