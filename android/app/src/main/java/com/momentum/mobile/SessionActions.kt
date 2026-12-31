package com.momentum.mobile

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

internal fun validSessionName(title: String): Boolean = title.trim().length in 1..200

private enum class SessionAction { Menu, Rename, Archive }

@Composable
internal fun SessionActions(desktop: DesktopState, project: PcItem, row: PcItem, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    var page by remember { mutableStateOf(SessionAction.Menu) }
    var title by remember { mutableStateOf(row.name) }
    var pending by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val rename = page == SessionAction.Rename
    val acceptedName = !rename || (validSessionName(title) && title.trim() != row.name)
    fun submit() {
        if (!acceptedName || pending || page == SessionAction.Menu) return
        pending = true
        error = null
        scope.launch {
            val problem = desktop.changeSessionTitleOrArchive(project, row, if (rename) title else null)
            pending = false
            if (problem == null) close() else error = problem
        }
    }
    AlertDialog(onDismissRequest = { if (!pending) close() }, shape = MomShape.panel,
        title = {
            Text(when (page) {
                SessionAction.Menu -> row.name
                SessionAction.Rename -> "重命名会话"
                SessionAction.Archive -> "归档会话？"
            }, maxLines = 2, overflow = TextOverflow.Ellipsis)
        },
        text = {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when (page) {
                    SessionAction.Menu -> {
                        TextButton(onClick = { page = SessionAction.Rename },
                            modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(10.dp)) {
                            MomentumIcon(MomentumGlyph.Compose, null)
                            Spacer(Modifier.width(10.dp))
                            Text("重命名", Modifier.weight(1f))
                        }
                        TextButton(onClick = { page = SessionAction.Archive },
                            modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(10.dp)) {
                            Icon(androidx.compose.ui.res.painterResource(R.drawable.ic_archive_box), null, Modifier.size(24.dp))
                            Spacer(Modifier.width(10.dp))
                            Text("归档", Modifier.weight(1f))
                        }
                    }
                    SessionAction.Rename -> OutlinedTextField(title, {
                        if (!pending) { title = it; error = null }
                    }, enabled = !pending, singleLine = true, label = { Text("会话名称") },
                        isError = !validSessionName(title), supportingText = { Text("${title.trim().length} / 200") },
                        modifier = Modifier.fillMaxWidth(), shape = MomShape.item)
                    SessionAction.Archive -> Text("「${row.name}」将移入此项目的已归档会话，之后可以恢复。")
                }
                error?.let {
                    Row(Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ResultMark(true, MaterialTheme.colorScheme.error)
                        Text(it, color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        },
        confirmButton = {
            if (page != SessionAction.Menu) TextButton(
                onClick = ::submit, enabled = acceptedName && !pending && desktop.online && !desktop.busy
            ) {
                if (pending) RunningDots("正在等待电脑确认")
                else Text(when {
                    error != null -> "重试"
                    rename -> "保存"
                    else -> "确认归档"
                })
            }
        },
        dismissButton = { TextButton(onClick = close, enabled = !pending) { Text("取消") } })
}

// 用固定大小的标记呈现真实回执，失败提示保留到用户处理。绘制动画不改变行宽。
@Composable
internal fun ResultMark(failed: Boolean, tint: Color) {
    var ready by remember(failed) { mutableStateOf(false) }
    LaunchedEffect(failed) { ready = true }
    val phase = animateFloatAsState(if (ready) 1f else 0f, MomMotion.effects(quick = true), label = "操作回执")
    Canvas(Modifier.size(18.dp)) {
        val w = 1.65.dp.toPx()
        drawCircle(tint, radius = size.minDimension * .43f, style = Stroke(w))
        val p = phase.value
        if (failed) {
            drawLine(tint, Offset(size.width * .5f, size.height * .28f),
                Offset(size.width * .5f, size.height * (.28f + .26f * p)), w, StrokeCap.Round)
            drawCircle(tint, w * .6f, Offset(size.width * .5f, size.height * .71f))
        } else {
            val a = Offset(size.width * .27f, size.height * .51f)
            val b = Offset(size.width * .44f, size.height * .67f)
            val c = Offset(size.width * .74f, size.height * .34f)
            drawLine(tint, a, a + (b - a) * (p * 3).coerceAtMost(1f), w, StrokeCap.Round)
            if (p > 1f / 3) drawLine(tint, b, b + (c - b) * ((p * 3 - 1) * .5f), w, StrokeCap.Round)
        }
    }
}
