package com.momentum.mobile

import androidx.compose.animation.core.*
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.PI
import kotlin.math.sin

@Composable
internal fun ChromeButton(description: String, action: () -> Unit, enabled: Boolean = true, content: @Composable () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Surface(onClick = action, enabled = enabled, modifier = Modifier.size(48.dp)
        .semantics { contentDescription = description }, shape = CircleShape,
        color = momentumFrostColor(), contentColor = colors.onSurface,
        border = BorderStroke(1.dp, colors.outlineVariant.copy(.38f)), shadowElevation = 3.dp) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { content() }
    }
}

/** 每个控件单独浮起。空隙透出下层消息，也允许竖向滚动。 */
@Composable
internal fun PageHeader(title: String, onHome: () -> Unit, onProjects: () -> Unit, pc: DesktopState?,
                        onPermission: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    var stopping by remember { mutableStateOf(false) }
    var more by remember { mutableStateOf(false) }
    var details by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    val status = when {
        pc == null -> null
        !pc.online -> if (pc.retrying) "正在重连" else "连接中断"
        pc.unavailable -> "不可用"
        pc.loadingConversation -> if (pc.lines.isEmpty()) null else "正在刷新"
        pc.question != null -> "待回答"
        pc.session?.running == true -> "执行中"
        else -> null
    }
    val busy = pc?.session?.running == true && pc.online && !pc.unavailable
    LaunchedEffect(busy) { if (!busy) stopping = false }
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        ChromeButton("浏览项目", onProjects) { MomentumIcon(MomentumGlyph.Back, null, Modifier.size(22.dp)) }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            Surface(onClick = { details = true }, shape = MomShape.floating, color = momentumFrostColor(),
                shadowElevation = 3.dp, border = BorderStroke(1.dp, colors.outlineVariant.copy(.38f))) {
                Column(Modifier.heightIn(min = 48.dp).padding(horizontal = 16.dp, vertical = 7.dp),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    Text(title, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, lineHeight = 20.sp,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (pc != null) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(pc.project?.name.orEmpty(), Modifier.weight(1f, fill = false), color = colors.onSurfaceVariant,
                                fontSize = 11.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (status != null) Text("· $status", color = if (busy) colors.primary else colors.onSurfaceVariant,
                                fontSize = 11.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
        if (busy) {
            ChromeButton("停止", { stopping = true }, enabled = !pc.busy) {
                Box(Modifier.size(16.dp).background(colors.error, RoundedCornerShape(4.dp)))
            }
        }
        Box {
            ChromeButton("更多", { more = true }) {
                Canvas(Modifier.size(22.dp)) {
                    repeat(3) { drawCircle(colors.onSurface, 1.8.dp.toPx(),
                        Offset(size.width * (.19f + it * .31f), size.height / 2f)) }
                }
            }
            DropdownMenu(expanded = more, onDismissRequest = { more = false },
                modifier = Modifier.widthIn(min = 190.dp), shape = MomShape.panel,
                containerColor = colors.surface, shadowElevation = 5.dp) {
                if (pc != null) {
                    DropdownMenuItem(text = { Text("新建会话") },
                        leadingIcon = { MomentumIcon(MomentumGlyph.Compose, null, Modifier.size(20.dp)) },
                        enabled = pc.canNavigate && !pc.session?.id.isNullOrBlank(), onClick = {
                            more = false
                            focus.clearFocus()
                            pc.project?.let { pc.openFromFolder(it, PcItem("", "新会话")) {} }
                        })
                    DropdownMenuItem(text = { Text("会话权限") }, leadingIcon = {
                        Icon(androidx.compose.ui.res.painterResource(R.drawable.ic_permission_standard), null, Modifier.size(20.dp))
                    }, enabled = pc.online && !pc.busy && !pc.unavailable, onClick = {
                        more = false
                        onPermission()
                    })
                }
                DropdownMenuItem(text = { Text("会话详情") },
                    leadingIcon = { MomentumIcon(MomentumGlyph.Activity, null, Modifier.size(20.dp)) },
                    onClick = { more = false; details = true })
                HorizontalDivider(Modifier.padding(horizontal = 14.dp), color = colors.outlineVariant.copy(.55f))
                DropdownMenuItem(text = { Text("回到首页") },
                    leadingIcon = { MomentumIcon(MomentumGlyph.Home, null, Modifier.size(20.dp)) },
                    onClick = { more = false; onHome() })
            }
        }
    }
    if (stopping && busy) AlertDialog(onDismissRequest = { stopping = false },
        title = { Text("停止这次任务？") }, text = { Text("电脑将中断当前回复并清空该会话的待发送队列。") },
        confirmButton = { TextButton(onClick = { stopping = false; pc.stopReply() }) { Text("停止任务", color = colors.error) } },
        dismissButton = { TextButton(onClick = { stopping = false }) { Text("继续运行") } })
    if (details) AlertDialog(onDismissRequest = { details = false }, shape = MomShape.panel,
        title = { Text("会话详情") }, text = {
            SelectionContainer {
                Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(title, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleMedium)
                    if (pc != null) {
                        Text(listOfNotNull(pc.project?.name, pc.name.takeIf { it.isNotBlank() }, status).joinToString(" · "))
                        Text(pc.modelCatalog.pairLabel(pc.options), color = colors.primary)
                        Text("会话权限 · " + pc.options.permission.label)
                    }
                }
            }
        }, confirmButton = { TextButton(onClick = { details = false }) { Text("关闭") } })
}

@Composable
internal fun ConversationLoader(modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val phase = rememberInfiniteTransition(label = "打开会话").animateFloat(0f, 1f,
        animationSpec = infiniteRepeatable(tween(1580, easing = LinearEasing)), label = "消息气泡浮动")
    val accent = scheme.primary
    val star = remember {
        Path().apply {
            moveTo(0f, -1f)
            cubicTo(.14f, -.32f, .32f, -.14f, 1f, 0f)
            cubicTo(.32f, .14f, .14f, .32f, 0f, 1f)
            cubicTo(-.14f, .32f, -.32f, .14f, -1f, 0f)
            cubicTo(-.32f, -.14f, -.14f, -.32f, 0f, -1f)
            close()
        }
    }
    val face = remember(scheme) {
        Brush.linearGradient(listOf(lerp(scheme.primary, Color.White, .18f), scheme.primary,
            lerp(scheme.primary, scheme.secondary, .27f)))
    }
    // 以可用画面中心为原点，说明文字独立放在下方，不把图标向上或向左挤。
    BoxWithConstraints(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val side = if (maxHeight < 180.dp) 54.dp else 86.dp
        Canvas(Modifier.size(side).semantics { contentDescription = "会话加载图标" }) {
            val t = phase.value
            val wave = sin(2.0 * PI * t).toFloat()
            val u = size.minDimension / 80f
            drawCircle(accent.copy(.075f), (35f + 2.5f * wave) * u)
            drawCircle(accent.copy(.065f), (28f - 1.2f * wave) * u)
            withTransform({ translate(0f, wave * 1.6f * u) }) {
                drawRoundRect(scheme.secondary.copy(.24f), Offset(24*u, 19*u), Size(39*u, 31*u), CornerRadius(12*u))
                drawRoundRect(face, Offset(17*u, 25*u), Size(43*u, 33*u), CornerRadius(12*u))
                drawRoundRect(face, Offset(21*u, 48*u), Size(11*u, 13*u), CornerRadius(4*u))
                repeat(3) { i ->
                    val lift = sessionDotLift((t + (2-i)*.115f) % 1f)
                    drawCircle(scheme.onPrimary.copy(.68f + .32f*lift), 2.4f*u,
                        Offset((29.5f + 9f*i)*u, (42f - 3.8f*lift)*u))
                }
            }
            val radius = (7.2f + wave * 1.15f) * u
            withTransform({
                translate(60f * u, (19.5f + 1.6f * wave) * u)
                scale(radius, radius, Offset.Zero)
            }) { drawPath(star, lerp(scheme.secondary, scheme.primary, .12f)) }
            val glint = (3.0f - .55f * wave) * u
            withTransform({
                translate(67f * u, (28.5f - wave) * u)
                scale(glint, glint, Offset.Zero)
            }) { drawPath(star, scheme.primary.copy(alpha = .7f)) }
        }
        if (maxHeight > 112.dp) Text("正在加载会话…", Modifier.offset(y = side/2 + 12.dp),
            textAlign = TextAlign.Center, color = scheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
    }
}
