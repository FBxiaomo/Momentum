package com.momentum.mobile

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ExecutionProgress(summary: ExecutionSummary, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    if (summary.count == 0) {
        val failed = summary.phase == ExecutionPhase.Failed
        if (failed || summary.phase == ExecutionPhase.Stopped) {
            val tone = if (failed) colors.error else colors.onSurfaceVariant
            Row(modifier.fillMaxWidth().background(tone.copy(.065f), MomShape.item).padding(13.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                MomentumIcon(if (failed) MomentumGlyph.Activity else MomentumGlyph.Close, null, Modifier.size(18.dp), tone)
                Text(if (failed) "回复未完成，请检查电脑端的模型和网络后重试。" else "这次回复已停止。",
                    style = MaterialTheme.typography.bodySmall, color = tone)
            }
        }
        return
    }
    val accent by animateColorAsState(when (summary.phase) {
        ExecutionPhase.Running -> colors.primary
        ExecutionPhase.Waiting -> colors.secondary
        ExecutionPhase.Failed -> colors.error
        ExecutionPhase.Done, ExecutionPhase.Stopped -> colors.onSurfaceVariant
    }, MomMotion.effects(quick = true), label = "执行状态")
    var expanded by remember(summary.steps.firstOrNull()?.id) { mutableStateOf(false) }
    val arrow = animateFloatAsState(if (expanded) 270f else 90f, MomMotion.track(), label = "执行记录展开")
    val interaction = remember { MutableInteractionSource() }
    Surface(onClick = { expanded = !expanded }, interactionSource = interaction,
        color = lerp(colors.surface, accent, if (summary.phase.active) .065f else .035f),
        shape = MomShape.item,
        modifier = modifier.fillMaxWidth().momPress(interaction).semantics {
            stateDescription = if (expanded) "已展开" else "已收起"
        }) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ExecutionMark(summary, accent)
                Text(summary.phase.label, fontSize = 14.sp, lineHeight = 20.sp,
                    fontWeight = FontWeight.SemiBold, color = accent)
                Text(summary.current?.detail.orEmpty(), Modifier.weight(1f), maxLines = 1,
                    overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant)
                Text("${summary.count} 步", style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
                MomentumIcon(MomentumGlyph.Chevron, if (expanded) "收起执行记录" else "展开执行记录",
                    Modifier.size(14.dp).graphicsLayer { rotationZ = arrow.value }, colors.onSurfaceVariant)
            }
            Spacer(Modifier.height(6.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                summary.counts.forEach { (kind, n) ->
                    Text(kind.countText(n), fontSize = 13.sp, lineHeight = 18.sp, color = colors.onSurfaceVariant)
                }
                if (summary.failures > 0) Text("${summary.failures} 步失败", fontSize = 13.sp, lineHeight = 18.sp, color = colors.error)
                if (summary.unconfirmed > 0 && !summary.phase.active) Text("${summary.unconfirmed} 步未确认",
                    fontSize = 13.sp, lineHeight = 18.sp, color = colors.onSurfaceVariant)
            }
            AnimatedVisibility(visible = expanded, enter = expandVertically(MomMotion.track()) + fadeIn(MomMotion.effects()),
                exit = shrinkVertically(MomMotion.track()) + fadeOut(MomMotion.effects())) {
                Column {
                    HorizontalDivider(Modifier.padding(vertical = 10.dp), color = colors.outlineVariant.copy(alpha = .65f))
                    val shown = summary.steps.takeLast(24)
                    val offset = summary.count - shown.size
                    if (offset > 0) Text("显示最近 ${shown.size} 步，统计包含前面的 $offset 步",
                        style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
                        modifier = Modifier.padding(bottom = 6.dp))
                    shown.forEachIndexed { index, step ->
                        key(step.id) { ExecutionRow(step, index + offset + 1, summary.phase) }
                    }
                }
            }
        }
    }
}

@Composable
private fun ExecutionMark(summary: ExecutionSummary, color: Color) {
    if (summary.phase != ExecutionPhase.Running) {
        val icon = when {
            summary.phase == ExecutionPhase.Stopped -> MomentumGlyph.Close
            summary.phase == ExecutionPhase.Done && summary.failures == 0 && summary.unconfirmed == 0 -> MomentumGlyph.Check
            else -> MomentumGlyph.Activity
        }
        MomentumIcon(icon, null, Modifier.size(18.dp), color)
        return
    }
    // 只有这块 18dp 画布在工作时刷新，静态历史条目不启动循环动画。
    val phase = rememberInfiniteTransition(label = "工作节奏").animateFloat(0f, 1f,
        infiniteRepeatable(tween(1320, easing = LinearEasing)), label = "执行脉冲")
    Canvas(Modifier.size(18.dp)) {
        repeat(3) { i ->
            val lift = sessionDotLift((phase.value + (2 - i) * 140f / 1320f) % 1f)
            val x = (4 + i * 5).dp.toPx()
            val half = (2f + lift * 4f + if (i == 1) 1f else 0f).dp.toPx()
            drawLine(color, Offset(x, center.y - half), Offset(x, center.y + half), 2.5.dp.toPx(), StrokeCap.Round)
        }
    }
}

@Composable
private fun ExecutionRow(step: ExecutionStep, number: Int, phase: ExecutionPhase) {
    val colors = MaterialTheme.colorScheme
    val color = when (step.state) {
        ExecutionState.Failed -> colors.error
        ExecutionState.Running -> colors.primary
        else -> colors.onSurfaceVariant
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 34.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(6.dp).background(color.copy(alpha = .72f), MomShape.capsule))
        Text("$number", style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
        Text(step.kind.detail, Modifier.weight(1f), fontSize = 13.sp, lineHeight = 18.sp)
        step.durationMs?.let { ms ->
            Text(executionDuration(ms), style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
        }
        val status = when {
            phase == ExecutionPhase.Stopped && step.state == ExecutionState.Unconfirmed -> "已停止"
            phase == ExecutionPhase.Waiting && step.state == ExecutionState.Running && step.kind == ExecutionKind.Ask -> "待确认"
            else -> step.state.label
        }
        Text(status, style = MaterialTheme.typography.labelMedium, color = color)
    }
}

internal fun executionDuration(ms: Long): String = when {
    ms < 1000 -> "$ms ms"
    ms < 60_000 -> "${ms / 1000}.${ms / 100 % 10} 秒"
    else -> "${ms / 60_000} 分 ${ms / 1000 % 60} 秒"
}
