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
import androidx.compose.foundation.background
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.ImeAction
import android.net.Uri
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DeviceSheet(pc: DesktopState, close: () -> Unit) {
    val scanner = rememberLauncherForActivityResult(ScanContract()) { result ->
        result.contents?.let { pc.connect(it) }
    }
    var manual by rememberSaveable { mutableStateOf(false) }
    var host by rememberSaveable { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    var port by rememberSaveable { mutableStateOf("47778") }
    var confirmRemoval by remember { mutableStateOf(false) }
    // Pair codes are ephemeral. Do not put the token into saved instance state or logs.
    val validPort = port.toIntOrNull()?.let { it in 1..65535 } == true
    val validToken = token.length == 6 && token.all { it in 'A'..'Z' || it in '2'..'9' }
    if (confirmRemoval) AlertDialog(onDismissRequest = { confirmRemoval = false },
        title = { Text("移除本机配对？") }, text = { Text("下次连接需要重新扫码。电脑上的项目与会话不会删除。在线时将同时请求撤销 Mlin 对话授权，离线时请在电脑「连接手机」中撤销。") },
        confirmButton = { TextButton(onClick = { confirmRemoval = false; pc.removePairing() }) { Text("移除配对") } },
        dismissButton = { TextButton(onClick = { confirmRemoval = false }) { Text("保留") } })
    fun dismiss() { if (pc.pairingInProgress) pc.stop(); close() }
    val colors = MaterialTheme.colorScheme
    ModalBottomSheet(onDismissRequest = { dismiss() }, sheetState = rememberModalBottomSheetState(true),
        containerColor = MaterialTheme.colorScheme.surface, contentColor = MaterialTheme.colorScheme.onSurface) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)
            .padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("我的电脑", Modifier.weight(1f), fontSize = 21.sp, fontWeight = FontWeight.SemiBold)
                IconButton(onClick = { dismiss() }) { MomentumIcon(MomentumGlyph.Close, "关闭设备管理", Modifier.size(19.dp)) }
            }
            Surface(Modifier.fillMaxWidth(), shape = MomShape.item, color = colors.primaryContainer.copy(.4f)) {
                Row(Modifier.padding(horizontal = 12.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    WorkArtwork(WorkKind.Computer, 52.dp)
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(if (pc.paired && !pc.pairingInProgress) pc.name.ifBlank { "已配对的电脑" } else "连接电脑",
                            fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (pc.connecting) RunningDots() else
                                Box(Modifier.size(7.dp).background(if (pc.online) Color(0xFF269871) else colors.outline, MomShape.capsule))
                            Text(when {
                                pc.connecting -> pc.status
                                pc.online -> "在线 · ${pc.projects.size} 个项目"
                                pc.paired -> "已配对 · 当前离线"
                                else -> "未配对"
                            }, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                        }
                    }
                }
            }
            if (pc.connecting) {
                if (pc.code.isNotEmpty()) {
                    Surface(Modifier.fillMaxWidth(), shape = MomShape.item, color = colors.surfaceVariant.copy(.5f)) {
                        Text(pc.code, Modifier.padding(horizontal = 10.dp, vertical = 12.dp), textAlign = TextAlign.Center,
                            fontSize = 30.sp, letterSpacing = 5.sp, fontWeight = FontWeight.SemiBold, color = colors.onSurface)
                    }
                    Text("核对两端的 6 位数字，完全一致后再在电脑上确认。")
                } else LinearProgressIndicator(Modifier.fillMaxWidth())
                if (pc.pairingInProgress) TextButton(onClick = { pc.stop() }) { Text("取消连接") }
                else {
                    val retryAt = pc.retryAt
                    if (retryAt > 0L) {
                        val seconds by produceState(0L, retryAt) {
                            do {
                                val remaining = retryAt - android.os.SystemClock.elapsedRealtime()
                                value = (remaining.coerceAtLeast(0) + 999) / 1000
                                if (remaining <= 0) break
                                kotlinx.coroutines.delay(minOf(remaining, 1000L))
                            } while (true)
                        }
                        Text(if (seconds > 0) "${seconds} 秒后重试，也可以先回到会话。" else "等待恢复连接…")
                    } else Text("可以先回到会话，连接成功后会自动同步。")
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        TextButton(onClick = { pc.stop() }) { Text("停止自动连接") }
                        if (pc.retrying) TextButton(enabled = retryAt > 0L, onClick = { pc.connect() }) { Text("立即重试") }
                    }
                }
            } else if (pc.paired) {
                Button(onClick = { if (pc.online) close() else pc.connect() },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp)) { Text(if (pc.online) "完成" else "重新连接") }
                TextButton(onClick = { confirmRemoval = true }, modifier = Modifier.fillMaxWidth()) {
                    Text("在本机移除配对", color = colors.error)
                }
            } else {
                Text("在电脑端打开「连接手机」，扫描 App 二维码。已配置中继时可直接使用手机流量。")
                Button(onClick = { scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setBeepEnabled(false).setOrientationLocked(false).setPrompt("扫描 Momentum 电脑端的 App 二维码")) },
                    modifier = Modifier.fillMaxWidth()) {
                    MomentumIcon(MomentumGlyph.Scan, null)
                    Spacer(Modifier.width(8.dp))
                    Text("扫码连接")
                }
                TextButton(onClick = { manual = !manual; if (!manual) token = "" }, modifier = Modifier.fillMaxWidth()) {
                    Text(if (manual) "收起手动配对" else "手动配对")
                }
                if (manual) {
                    Text("仅限同一局域网，公网中继请扫码。")
                    OutlinedTextField(host, { host = it.trim() }, Modifier.fillMaxWidth(), shape = MomShape.item,
                        singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                        label = { Text("电脑局域网 IP") })
                    OutlinedTextField(port, { port = it.filter { ch -> ch in '0'..'9' }.take(5) }, Modifier.fillMaxWidth(),
                        shape = MomShape.item, singleLine = true, isError = port.isNotEmpty() && !validPort,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Next),
                        label = { Text("端口") })
                    OutlinedTextField(token, { token = it.trim().uppercase().take(6) }, Modifier.fillMaxWidth(),
                        shape = MomShape.item, singleLine = true, isError = token.length == 6 && !validToken,
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, keyboardType = KeyboardType.Ascii,
                            imeAction = ImeAction.Done), label = { Text("配对码") })
                    Button(onClick = { pc.connect(Uri.Builder().scheme("momentum").authority("pair")
                        .appendQueryParameter("h", host).appendQueryParameter("p", port).appendQueryParameter("c", token).build().toString()) },
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = validToken && validPort && host.isNotBlank()) { Text("发起配对") }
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
internal fun RunningDots(label: String? = null, tint: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    val clock by rememberInfiniteTransition(label = "会话执行中").animateFloat(
        initialValue = 0f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(1320, easing = LinearEasing), RepeatMode.Restart),
        label = "同步桌面三点波浪")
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
            pc.online && pc.unavailable -> pc.unavailableReason.orEmpty()
            pc.retrying -> "连接中断，正在自动重连…"
            pc.connecting -> "正在连接电脑…"
            else -> "连接已暂停"
        }
        Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = tint)
        if (pc.online && pc.unavailable) TextButton(onClick = pc::retryAccess, enabled = !pc.busy) { Text("重试") }
        else if (!pc.connecting && pc.paired) TextButton(onClick = { pc.connect() }) { Text("重新连接") }
    }
}

@Composable
fun DesktopPage(pc: DesktopState, drawer: () -> Unit, home: () -> Unit, modifier: Modifier = Modifier) {
    val selected = pc.session ?: return
    // The drawer is the only project/session list. The main surface hosts the selected chat.
    key(pc.chatViewGeneration) {
        ChatScreen(selected.name, emptyList(), pc.draft, { pc.draft = it }, pc.options, pc::configure,
            pc::send, home, drawer, modifier = modifier, pc = pc)
    }
}
