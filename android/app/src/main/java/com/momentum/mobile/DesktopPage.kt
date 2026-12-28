package com.momentum.mobile

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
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
    fun dismiss() { if (pc.connecting) pc.stop(); close() }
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
                TextButton(onClick = { pc.stop() }) { Text("取消连接") }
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

@Composable
fun DesktopPage(pc: DesktopState, drawer: () -> Unit) {
    val project = pc.project ?: return
    val selected = pc.session
    if (selected == null) {
        Column(Modifier.fillMaxSize()) {
            PageHeader(project.name, pc::back, drawer)
            if (pc.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            TextButton(onClick = { pc.open(PcItem("", "新会话")) }, enabled = !pc.busy && pc.online,
                modifier = Modifier.padding(horizontal = 12.dp)) { Text("＋ 新建会话") }
            LazyColumn {
                items(pc.sessions.size) { index ->
                    val item = pc.sessions[index]
                    Surface(onClick = { pc.open(item) }, enabled = !pc.busy && pc.online) {
                        ListItem(headlineContent = { Text(item.name) })
                    }
                }
            }
        }
    } else {
        ChatScreen(selected.name, emptyList(), pc.draft, { pc.draft = it }, pc.options, pc::configure,
            pc::send, pc::back, drawer, pc)
    }
}
