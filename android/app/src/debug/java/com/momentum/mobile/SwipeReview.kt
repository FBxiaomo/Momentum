package com.momentum.mobile

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.pager.PagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput

@Composable
internal fun Modifier.pagerReview(pager: PagerState, enabled: Boolean): Modifier {
    // 仅隔离模拟器显式开启。只记录相对位移和换页状态，不读文本、触点位置或设备信息。
    return if (android.util.Log.isLoggable("MomentumSwipe", android.util.Log.DEBUG)) {
        LaunchedEffect(pager, enabled) {
            snapshotFlow {
                "enabled=$enabled scrolling=${pager.isScrollInProgress} page=${pager.currentPage} " +
                    "settled=${pager.settledPage} target=${pager.targetPage}"
            }.collect { android.util.Log.d("MomentumSwipe", it) }
        }
        this.pointerInput(pager, enabled) {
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
    } else this
}
