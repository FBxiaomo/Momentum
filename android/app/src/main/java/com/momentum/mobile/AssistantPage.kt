package com.momentum.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.res.painterResource
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun AssistantPage(pc: DesktopState, devices: () -> Unit, projects: () -> Unit,
                           visible: Boolean, documents: Boolean, showDocuments: (Boolean) -> Unit) {
    val state = pc.assistant
    val colors = MaterialTheme.colorScheme
    var confirmClose by remember(state.granted) { mutableStateOf(false) }
    val list = rememberLazyListState()
    DisposableEffect(state, visible) {
        if (visible) state.show(true)
        onDispose { if (visible) state.show(false) }
    }
    if (documents && visible) {
        GrantedDocuments(state, { showDocuments(false); state.clearDocs() })
        return
    }
    if (confirmClose && visible) AlertDialog(onDismissRequest = { confirmClose = false },
        title = { Text("撤销 Mlin 对话授权？") },
        text = { Text("本机的 Mlin 消息和草稿会清空，下次需电脑重新确认。配对和文档授权保留，电脑端已开始的任务会继续执行。") },
        confirmButton = { TextButton(onClick = { confirmClose = false; state.close() }) { Text("撤销授权") } },
        dismissButton = { TextButton(onClick = { confirmClose = false }) { Text("返回") } })
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically) {
            ProjectsButton(projects)
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text("Mlin", fontSize = 19.sp, lineHeight = 23.sp, fontWeight = FontWeight.SemiBold)
                Text(when {
                    !pc.paired -> "尚未连接电脑"
                    !pc.online -> if (pc.connecting) "正在恢复连接" else "电脑离线"
                    state.granted -> (if (state.deviceConsent == true) "已长期授权 · " else "临时授权 · ") + pc.name
                    else -> "在线 · " + pc.name
                }, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
            }
            if (pc.online) TextButton(enabled = visible, onClick = { showDocuments(true); state.documents() }) { Text("授权文档") }
            if (state.granted) IconButton(enabled = visible, onClick = { confirmClose = true }) {
                MomentumIcon(MomentumGlyph.Close, "撤销授权", Modifier.size(19.dp))
            }
        }
        if (state.messages.isEmpty()) {
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center, contentPadding = PaddingValues(24.dp)) {
                item {
                    WorkArtwork(WorkKind.Assistant, 94.dp)
                    Spacer(Modifier.height(14.dp))
                    Text(if (state.granted) "今天需要我做什么？" else "随身的 Mlin",
                        fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(10.dp))
                    Text(when {
                        !pc.paired -> "连接电脑，就能在这里与 Mlin 对话。"
                        !pc.online -> if (pc.connecting) "正在恢复与电脑的连接…" else "连接电脑后继续对话。"
                        state.granted -> "使用电脑端的主会话，只显示本次连接中从本机发起的消息。离开应用后隐藏正文。点右上角可撤销授权。"
                        state.confirmationCode != null -> "请核对电脑上的确认码 ${state.confirmationCode}，一致后再允许。"
                        state.working -> "正在与电脑核对授权状态…"
                        state.deviceConsent == false -> "此电脑仅支持本次连接临时授权，最长 15 分钟。更新电脑端可使用长期授权。回复可能引用主会话上下文。"
                        state.deviceConsent == true -> "电脑确认一次，重连和重启后仍可对话，直到撤销或解除配对。回复可能引用主会话上下文，不开放历史记录。文档需单独授权。"
                        else -> "先向电脑查询本机的 Mlin 对话授权。"
                    }, color = colors.onSurfaceVariant, textAlign = TextAlign.Center, lineHeight = 23.sp,
                        modifier = Modifier.widthIn(max = 340.dp))
                    Spacer(Modifier.height(24.dp))
                    when {
                        !pc.online -> Button(onClick = devices) { Text(if (pc.paired) "设备管理" else "连接电脑") }
                        !state.granted -> Button(onClick = state::authorize, enabled = visible && !state.working) {
                            Text(when {
                                state.working -> "正在连接…"
                                state.deviceConsent == null -> "刷新状态"
                                else -> "请求电脑确认"
                            })
                        }
                    }
                }
            }
        } else {
            LaunchedEffect(state.messages.size, state.messages.lastOrNull()) {
                if (state.messages.isNotEmpty()) list.scrollToItem(state.messages.lastIndex)
            }
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list,
                contentPadding = PaddingValues(horizontal = 18.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)) {
                items(state.messages, key = { it.turn + it.user }) {
                    if (it.user) SentMessage(it.text)
                    else Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(painterResource(R.drawable.ic_mai), null, Modifier.size(20.dp), colors.primary)
                            Text("Mlin", style = MaterialTheme.typography.labelMedium, color = colors.primary)
                        }
                        AssistantReply(it.text)
                    }
                }
                if (state.working) item("typing") { RunningDots("Mlin 正在回复") }
            }
        }
        state.notice?.let { notice ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(notice, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant)
                if (pc.online && state.granted && !state.working) TextButton(enabled = visible, onClick = state::synchronize) { Text("刷新状态") }
            }
        }
        if (state.granted) {
            Surface(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp).widthIn(max = 600.dp),
                shape = MomShape.panel, color = colors.surface, shadowElevation = 2.dp) {
                Row(Modifier.padding(6.dp), verticalAlignment = Alignment.Bottom) {
                    TextField(value = state.draft, enabled = visible, onValueChange = { state.draft = it.take(12_000) },
                        modifier = Modifier.weight(1f), maxLines = 5, placeholder = { Text("发消息给 Mlin") },
                        colors = TextFieldDefaults.colors(
                            focusedContainerColor = colors.surface, unfocusedContainerColor = colors.surface,
                            unfocusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent,
                            focusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent))
                    FilledIconButton(onClick = state::send, enabled = visible && state.draft.isNotBlank() &&
                        !state.working && !state.uncertain && pc.online, modifier = Modifier.size(52.dp)) {
                        if (state.working) RunningDots("Mlin 正在回复")
                        else MomentumIcon(MomentumGlyph.Send, "发送给 Mlin")
                    }
                }
            }
        }
    }
}

@Composable
private fun GrantedDocuments(state: PhoneAssistant, close: () -> Unit) {
    val file = state.document
    val colors = MaterialTheme.colorScheme
    val back = { if (file != null) state.documents() else close() }
    BackHandler { back() }
    Column(Modifier.fillMaxSize().padding(horizontal = 12.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = back) { MomentumIcon(MomentumGlyph.Back, "返回") }
            Text(file?.first ?: "授权文档", Modifier.weight(1f), fontSize = 19.sp,
                maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold)
            TextButton(onClick = { state.documents() }, enabled = !state.reading) { Text("刷新") }
        }
        if (state.reading) LinearProgressIndicator(Modifier.fillMaxWidth())
        LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 16.dp)) {
            if (file != null) item {
                if (file.first.endsWith(".md", ignoreCase = true) || file.first.endsWith(".markdown", ignoreCase = true))
                    AssistantReply(file.second)
                else SelectionContainer { Text(file.second, lineHeight = 24.sp) }
            }
            else {
                item {
                    Text(state.documentError ?: if (state.grants.isNullOrEmpty() && !state.reading)
                        "暂无可用文档。在电脑端 Mlin 向这部手机授权后，可在此刷新。"
                    else "仅显示电脑授权给本机的文档。", color = colors.onSurfaceVariant)
                }
                for (grant in state.grants.orEmpty()) {
                    item { Text(grant.name, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 10.dp)) }
                    items(grant.paths) { path ->
                        Surface(onClick = { state.documents(grant, path) }, shape = MomShape.item) {
                            Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                                Icon(painterResource(R.drawable.ic_attachment_doc), null, Modifier.size(21.dp), tint = colors.primary)
                                Spacer(Modifier.width(10.dp))
                                Text(path, Modifier.weight(1f))
                                MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}
