package com.momentum.mobile

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.core.net.toUri
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import top.yukonga.miuix.kmp.basic.Switch as NativeSwitch
import top.yukonga.miuix.kmp.basic.Card as NativeCard
import top.yukonga.miuix.kmp.utils.PressFeedbackType

@Composable
internal fun Profile(desktop: DesktopState, updates: UpdateCenter, devices: () -> Unit, browse: (FolderView) -> Unit,
                     scroll: ScrollState, onCreate: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val largeText = androidx.compose.ui.platform.LocalDensity.current.fontScale >= 1.2f
    var about by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            ProjectsButton { browse(FolderView.Projects) }
            Text("更多", Modifier.weight(1f), fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
            IconButton(onClick = { browse(FolderView.Search) }) {
                MomentumIcon(MomentumGlyph.Search, "搜索项目或会话", Modifier.size(22.dp))
            }
        }
        Column(Modifier.widthIn(max = 580.dp).fillMaxWidth().verticalScroll(scroll)
            .padding(horizontal = if (largeText) 16.dp else 20.dp, vertical = if (largeText) 6.dp else 12.dp),
            verticalArrangement = Arrangement.spacedBy(if (largeText) 8.dp else 14.dp)) {
            NativeCard(onClick = devices, cornerRadius = 25.dp, modifier = Modifier.fillMaxWidth(),
                pressFeedbackType = PressFeedbackType.Sink, showIndication = true) {
                Row(Modifier.background(Brush.linearGradient(listOf(
                    lerp(colors.surface, colors.primaryContainer, .78f), colors.surface,
                    lerp(colors.surface, colors.secondaryContainer, .4f)))).padding(if (largeText) 16.dp else 20.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("我的电脑", color = colors.primary, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                        Text(when {
                            desktop.paired -> desktop.name.ifBlank { "已配对的电脑" }
                            desktop.pairingInProgress -> "等待配对"
                            else -> "连接你的电脑"
                        }, fontSize = 20.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
                            letterSpacing = (-.4f).sp, lineHeight = 25.sp, fontWeight = FontWeight.SemiBold)
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                            if (desktop.connecting) RunningDots() else
                                Box(Modifier.size(7.dp).background(if (desktop.online) Color(0xFF269871) else colors.outline, MomShape.capsule))
                            Text(when {
                                desktop.online -> "已连接 · " + desktop.projects.size + " 个项目"
                                desktop.connecting -> "连接中"
                                desktop.paired -> "已断开 · 管理连接"
                                else -> "扫码配对"
                            }, color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    WorkArtwork(WorkKind.Computer, 76.dp)
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Shortcut("项目", colors.primaryContainer, { browse(FolderView.Projects) }) {
                        MomentumIcon(MomentumGlyph.FolderOpen, null)
                    }
                    Shortcut("新聊天", colors.secondaryContainer, onCreate) {
                        MomentumIcon(MomentumGlyph.Compose, null)
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Shortcut("草稿", colors.tertiaryContainer, { browse(FolderView.Drafts) }) {
                        MomentumIcon(MomentumGlyph.Chat, null)
                    }
                    Shortcut("已归档", colors.surfaceVariant, { browse(FolderView.Archives) }) {
                        Icon(painterResource(R.drawable.ic_archive_box), null, Modifier.size(21.dp))
                    }
                }
            }
            Surface(shape = MomShape.panel, color = colors.surface) {
                Column {
                    TaskNotificationSetting(desktop)
                    DividerInset()
                    ProfileLink("关于与更新", when {
                        updates.stage == UpdateStage.Fetching -> "正在下载 · " + (updates.progress * 100).toInt() + "%"
                        updates.ready -> "已准备好安装 " + updates.asset?.tag.orEmpty()
                        updates.asset != null -> "发现新版本 " + updates.asset?.tag.orEmpty()
                        else -> "Momentum " + BuildConfig.VERSION_NAME
                    }, { about = true }) {
                        WorkArtwork(WorkKind.Update, 32.dp)
                    }
                }
            }
            Text("通知只显示状态，隐藏项目名和正文。",
                color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = 8.dp))
        }
    }
    if (about) UpdateSheet(updates) { about = false }
}

@Composable
private fun DividerInset() = HorizontalDivider(Modifier.padding(start = 56.dp, end = 12.dp),
    color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = .55f))

@Composable
private fun ProfileLink(label: String, value: String, onClick: () -> Unit, icon: @Composable () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    ListItem(modifier = Modifier.momPress(interaction).clickable(interaction, LocalIndication.current, onClick = onClick),
        headlineContent = { Text(label, fontWeight = FontWeight.Medium) },
        supportingContent = { Text(value, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        leadingContent = { Box(Modifier.width(26.dp), contentAlignment = Alignment.Center) { icon() } },
        trailingContent = { MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(18.dp)) },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent))
}

@Composable
private fun RowScope.Shortcut(title: String, tone: Color, action: () -> Unit, icon: @Composable () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val press = remember { MutableInteractionSource() }
    Surface(onClick = action, modifier = Modifier.weight(1f).momPress(press),
        interactionSource = press, shape = MomShape.item, color = lerp(colors.surface, tone, .57f),
        contentColor = colors.onSurface) {
        Row(Modifier.fillMaxWidth().heightIn(min = 68.dp).padding(horizontal = 14.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            CompositionLocalProvider(LocalContentColor provides colors.primary, content = icon)
            Text(title, fontWeight = FontWeight.Medium, fontSize = 15.sp)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun UpdateSheet(center: UpdateCenter, close: () -> Unit) {
    val context = LocalContext.current
    val colors = MaterialTheme.colorScheme
    var choose by rememberSaveable { mutableStateOf("") }
    val asset = center.asset
    val stage = center.stage
    val busy = center.busy
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(APK_TYPE)) { uri ->
        if (uri != null) center.save(uri)
    }
    val install = {
        center.install { intent ->
            try { context.startActivity(intent) }
            catch (_: ActivityNotFoundException) { center.report("无法打开系统安装器，请先保存安装包。") }
            catch (_: SecurityException) { center.report("系统未允许安装，请检查安装权限或保存安装包。") }
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (center.installAllowed()) install()
        else center.report("未获得安装权限。你仍可将安装包保存到系统文件。")
    }
    fun requestInstall() {
        if (center.installAllowed()) install()
        else {
            try { permission.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.fromParts("package", context.packageName, null))) }
            catch (_: ActivityNotFoundException) { center.report("请在系统设置中允许安装，或直接保存安装包。") }
        }
    }
    fun releases() {
        val link = UpdatePolicy.repo + "/releases" + (asset?.let { "/tag/" + it.tag } ?: "")
        try { context.startActivity(Intent(Intent.ACTION_VIEW, link.toUri())) }
        catch (_: ActivityNotFoundException) { center.report("未找到浏览器。请访问 github.com/FBxiaomo/Momentum") }
    }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(true),
        containerColor = colors.background, contentColor = colors.onBackground) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 18.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("关于与更新", modifier = Modifier.weight(1f), fontWeight = FontWeight.SemiBold, fontSize = 22.sp)
                IconButton(onClick = close) { MomentumIcon(MomentumGlyph.Close, "关闭", Modifier.size(20.dp)) }
            }
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Surface(shape = MomShape.panel) {
                    Column(Modifier.fillMaxWidth().background(Brush.linearGradient(listOf(colors.primaryContainer.copy(.6f),
                        colors.surface,colors.secondaryContainer.copy(.34f)))).padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            WorkArtwork(WorkKind.Update, 56.dp)
                            Column(Modifier.weight(1f)) {
                                Text(if (asset != null) "Momentum " + asset.tag.removePrefix("v") else "Momentum",
                                    fontSize = 19.sp, lineHeight = 23.sp, fontWeight = FontWeight.SemiBold)
                                Text("当前版本 " + BuildConfig.VERSION_NAME, color = colors.onSurfaceVariant,
                                    style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        Text(center.status, color = if (stage == UpdateStage.Failed) colors.error else colors.onSurface,
                            style = MaterialTheme.typography.bodyMedium)
                        if (stage == UpdateStage.Fetching) {
                            LinearProgressIndicator(progress = { center.progress }, modifier = Modifier.fillMaxWidth())
                            val total = (asset?.size ?: 0L) / 1_000_000.0
                            Text("%.1f / %.1f MB     %d%%".format(center.progress * total, total, (center.progress*100).toInt()),
                                color = colors.primary, style = MaterialTheme.typography.labelMedium)
                        } else if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                        if (asset != null) {
                            Text(listOf(asset.published, "%.1f MB".format(asset.size/1_000_000.0)).filter { it.isNotBlank() }.joinToString(" · "),
                                color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                            asset.changes.forEach { Text("•  " + it, style = MaterialTheme.typography.bodyMedium) }
                        } else if (center.checkedAt > 0L && !busy) {
                            Text("上次检查  " + DateUtils.formatDateTime(context, center.checkedAt,
                                DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_DATE) +
                                if (center.viaIndex) " · 官网索引" else "",
                                color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
                Surface(shape = MomShape.panel) {
                    Column(Modifier.padding(horizontal = 16.dp, vertical = 5.dp)) {
                        RowSetting("版本渠道", if (center.includeRc) "正式版和候选版" else "正式版", !busy) { choose = "版本渠道" }
                        HorizontalDivider(color = colors.outlineVariant.copy(.42f))
                        RowSetting("下载来源", if (center.mirror) "GH-Proxy 镜像" else "GitHub 官方", !busy) { choose = "下载来源" }
                        HorizontalDivider(color = colors.outlineVariant.copy(.42f))
                        Row(Modifier.fillMaxWidth().toggleable(center.auto, role = Role.Switch, onValueChange = center::setAutomatic)
                            .heightIn(min = 58.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("启动时检查更新", Modifier.weight(1f))
                            NativeSwitch(checked = center.auto, onCheckedChange = center::setAutomatic)
                        }
                    }
                }
                Text("版本信息来自 GitHub 或 Momentum 官网。只在你确认后下载安装包。",
                    Modifier.padding(horizontal = 6.dp), color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            }
            Button(onClick = {
                when {
                    busy -> center.cancel()
                    center.ready -> requestInstall()
                    asset == null -> center.check()
                    BuildConfig.DEBUG -> releases()
                    else -> center.download()
                }
            }, modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)) {
                Text(when {
                    busy -> "取消操作"
                    center.ready -> "立即安装"
                    asset == null -> "检查更新"
                    BuildConfig.DEBUG -> "查看官方安装包"
                    else -> "下载并校验"
                })
            }
            Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
                TextButton(onClick = ::releases) { Text("官方发布页") }
                if (asset != null && !busy) TextButton(onClick = center::check) { Text("重新检查") }
                if (center.ready && asset != null && !busy) TextButton(onClick = {
                    try { save.launch(asset.name) }
                    catch (_: ActivityNotFoundException) { center.report("未找到系统文件选择器。") }
                }) { Text("保存安装包") }
            }
        }
    }
    if (choose.isNotEmpty()) {
        val channel = choose == "版本渠道"
        val options = if (channel) listOf("正式版", "正式版和候选版") else listOf("GitHub 官方", "GH-Proxy 镜像")
        AlertDialog(onDismissRequest = { choose = "" }, title = { Text(choose) }, text = {
            Column {
                options.forEachIndexed { i, name ->
                    val checked = (if (channel) center.includeRc else center.mirror) == (i == 1)
                    RowSetting(name, if (checked) "已选" else "", !busy, arrow = false) {
                        if (channel) center.chooseChannel(i == 1) else center.chooseMirror(i == 1)
                        choose = ""
                    }
                }
                Text(if (channel) "切换渠道不会安装比当前版本更旧的 APK。" else "镜像只传输文件，校验信息来自官方。",
                    Modifier.padding(top = 10.dp), style = MaterialTheme.typography.bodySmall)
            }
        }, confirmButton = { TextButton(onClick = { choose = "" }) { Text("返回") } })
    }
}

@Composable
private fun RowSetting(label: String, value: String, enabled: Boolean, arrow: Boolean = true, click: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(enabled = enabled, onClick = click).heightIn(min = 54.dp)
        .padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, Modifier.weight(1f))
        if (value.isNotEmpty()) Text(value, style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (arrow) MomentumIcon(MomentumGlyph.Chevron, null, Modifier.size(15.dp), MaterialTheme.colorScheme.outline)
    }
}
