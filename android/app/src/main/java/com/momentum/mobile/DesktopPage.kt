package com.momentum.mobile

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DeviceSheet(pc: DesktopState, close: () -> Unit) {
    val scanner = rememberLauncherForActivityResult(ScanContract()) { result ->
        result.contents?.let { pc.connect(it) }
    }
    var manual by remember { mutableStateOf(false) }
    var host by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    var port by remember { mutableStateOf("47778") }
    fun dismiss() { if (pc.pairingInProgress) pc.stop(); close() }
    ModalBottomSheet(onDismissRequest = { dismiss() }, sheetState = rememberModalBottomSheetState(true)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(22.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("我的电脑", style = MaterialTheme.typography.headlineSmall)
            Text(pc.status, color = MaterialTheme.colorScheme.primary)
            if (pc.connecting) {
                if (pc.code.isNotEmpty()) {
                    Text(pc.code, style = MaterialTheme.typography.displaySmall)
                    Text("核对两端的 6 位数字，完全一致后再在电脑上确认。")
                } else LinearProgressIndicator(Modifier.fillMaxWidth())
                if (pc.pairingInProgress) TextButton(onClick = { pc.stop() }) { Text("取消连接") }
                else {
                    Text("可关闭此窗口，连接将在后台自动恢复。")
                    TextButton(onClick = { pc.stop() }) { Text("停止自动连接") }
                }
            } else if (pc.paired) {
                if (pc.online) Button(onClick = close) { Text("完成") }
                else Button(onClick = { pc.connect() }) { Text("重新连接") }
                TextButton(onClick = { pc.stop(true) }) { Text("在本机移除配对") }
            } else {
                Text("在电脑端打开「连接手机」，扫描 App 二维码。已配置中继时可直接使用手机流量。")
                Button(onClick = { scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setBeepEnabled(false).setOrientationLocked(false).setPrompt("扫描 Momentum 电脑端的 App 二维码")) },
                    modifier = Modifier.fillMaxWidth()) {
                    Icon(Icons.Rounded.QrCodeScanner, null)
                    Spacer(Modifier.width(8.dp))
                    Text("扫码连接")
                }
                TextButton(onClick = { manual = !manual }) { Text("手动配对") }
                if (manual) {
                    Text("仅限同一局域网，公网中继请扫码。")
                    OutlinedTextField(host, { host = it.trim() }, singleLine = true, label = { Text("电脑局域网 IP") })
                    OutlinedTextField(port, { port = it.take(5) }, singleLine = true, label = { Text("端口") })
                    OutlinedTextField(token, { token = it.trim().take(6) }, singleLine = true, label = { Text("配对码") })
                    Button(onClick = { pc.connect("momentum://pair?h=$host&p=$port&c=$token") },
                        enabled = token.length == 6 && host.isNotEmpty()) { Text("发起配对") }
                }
            }
        }
    }
}

// Same neutral 3-dot wave as the desktop sidebar: 3 dp dots with 2 dp gaps,
// 1.32 s period, 140 ms phase offset and a subtle 1.75 dp lift.
private val dotEase = CubicBezierEasing(.42f, 0f, .58f, 1f)
internal fun sessionDotLift(phase: Float): Float = when {
    phase < .26f -> dotEase.transform(phase / .26f)
    phase < .54f -> 1f - dotEase.transform((phase - .26f) / .28f)
    else -> 0f
}

@Composable
private fun RunningDots(label: String? = null) {
    val clock by rememberInfiniteTransition(label = "会话执行中").animateFloat(
        initialValue = 0f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(1320, easing = LinearEasing), RepeatMode.Restart),
        label = "同步桌面三点波浪")
    val tint = MaterialTheme.colorScheme.onSurfaceVariant
    Canvas(Modifier.size(width = 13.dp, height = 8.dp)
        .then(if (label == null) Modifier else Modifier.semantics { contentDescription = label })) {
        repeat(3) { index ->
            val phase = (clock + (2 - index) * 140f / 1320f) % 1f
            val lift = sessionDotLift(phase)
            drawCircle(tint.copy(alpha = .66f + .34f * lift), 1.5.dp.toPx(),
                Offset((1.5f + 5f * index).dp.toPx(), size.height / 2 - 1.75.dp.toPx() * lift))
        }
    }
}

@Composable
fun ConnectionNotice(pc: DesktopState) {
    val tint = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 8.dp).heightIn(min = 42.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (pc.connecting) RunningDots()
        val text = when {
            pc.online && pc.projectClosed -> "电脑端项目已关闭"
            pc.retrying -> "连接中断，正在自动重连…"
            pc.connecting -> "正在连接电脑…"
            else -> "连接已暂停"
        }
        Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = tint)
        if (pc.online && pc.projectClosed) TextButton(onClick = pc::reopenProject, enabled = !pc.busy) { Text("打开项目") }
        else if (!pc.connecting && pc.paired) TextButton(onClick = { pc.connect() }) { Text("重新连接") }
    }
}

@Composable
fun DesktopPage(pc: DesktopState, drawer: () -> Unit) {
    val project = pc.project ?: return
    val selected = pc.session
    if (selected == null) {
        val colors = MaterialTheme.colorScheme
        Column(Modifier.fillMaxSize()) {
            PageHeader(project.name, pc::back, drawer)
            if (!pc.online || pc.projectClosed) ConnectionNotice(pc)
            if (pc.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 10.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text("会话", Modifier.weight(1f), color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.labelLarge)
                TextButton(onClick = { pc.open(PcItem("", "新会话")) },
                    enabled = !pc.busy && pc.online && !pc.projectClosed) { Text("＋ 新建会话") }
            }
            if (pc.sessions.isEmpty() && !pc.busy && pc.online && !pc.projectClosed) {
                Text("当前项目还没有会话", Modifier.padding(18.dp), color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium)
            }
            LazyColumn(Modifier.fillMaxWidth()) {
                items(pc.sessions, key = { it.id }) { item ->
                    Surface(onClick = { pc.open(item) }, enabled = !pc.busy && pc.online && !pc.projectClosed,
                        color = Color.Transparent, contentColor = colors.onBackground) {
                        Row(Modifier.fillMaxWidth().heightIn(min = 49.dp).padding(horizontal = 18.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                            // Reserve the slot even when idle; titles never jump as a task starts/ends.
                            Box(Modifier.width(13.dp), Alignment.Center) {
                                if (item.running && pc.online && !pc.projectClosed) RunningDots("任务执行中")
                            }
                            Text(item.name, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f))
                        }
                    }
                }
            }
        }
    } else {
        ChatScreen(selected.name, emptyList(), pc.draft, { pc.draft = it }, pc.options, pc::configure,
            pc::send, pc::back, drawer, pc)
    }
}
