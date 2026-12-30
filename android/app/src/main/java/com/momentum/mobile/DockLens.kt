package com.momentum.mobile

import android.animation.ValueAnimator
import android.app.Activity
import android.app.ActivityManager
import android.content.ContextWrapper
import android.os.Handler
import android.os.Looper
import android.view.FrameMetrics
import android.view.Window
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import kotlin.math.*

internal fun dockPosition(x: Float, width: Float, edge: Float): Float =
    ((x - edge) * 3f / (width - 2f * edge).coerceAtLeast(1f) - .5f).coerceIn(0f, 2f)

// 使用相同时间内跨过的页签数。高采样率与合并触摸事件下，同速滑动的形变量一致。
internal fun dockStretch(delta: Float, elapsedMs: Long): Float =
    if (elapsedMs > 0) (delta * 100f / elapsedMs).coerceIn(-1f, 1f) else 0f

internal fun dockDestination(position: Float, velocityInTabs: Float): Int =
    (position + (velocityInTabs * .055f).coerceIn(-.32f, .32f)).roundToInt().coerceIn(0, 2)

// 只读取窗口已经完成的帧。帧回调之间的时间可能很短，此时渲染队列仍有积压。
internal class DockFrameHistory {
    private val durations = LongArray(6)
    private var count = 0
    private var index = 0
    private var total = 0L
    private var missed = 0
    val ready get() = count == durations.size && missed <= 1 && total <= durations.size * 28_000_000L

    fun record(nanos: Long) {
        if (nanos <= 0) return
        val previous = durations[index]
        val sample = nanos.coerceAtMost(200_000_000L)
        if (previous > 34_000_000L) missed--
        if (sample > 34_000_000L) missed++
        total += sample - previous
        durations[index] = sample
        index = (index + 1) % durations.size
        if (count < durations.size) count++
    }

    fun diagnostic() = "samples=$count late=$missed elapsedUs=${total / 1000} ready=$ready"
}

@Composable
internal fun rememberDockFrameHistory(): DockFrameHistory {
    val view = LocalView.current
    val history = remember(view) { DockFrameHistory() }
    DisposableEffect(view) {
        // 在主线程只更新六个数的滚动窗口，不请求绘制，不写 Compose 状态。
        val window = if (Build.VERSION.SDK_INT >= 33 && view.isHardwareAccelerated &&
            view.context.getSystemService(ActivityManager::class.java)?.isLowRamDevice != true)
            generateSequence(view.context) { (it as? ContextWrapper)?.baseContext }
                .filterIsInstance<Activity>().firstOrNull()?.window else null
        if (window == null) return@DisposableEffect onDispose { }
        val listener = Window.OnFrameMetricsAvailableListener { _, frame, _ ->
            if (frame.getMetric(FrameMetrics.FIRST_DRAW_FRAME) == 0L)
                history.record(frame.getMetric(FrameMetrics.TOTAL_DURATION))
        }
        try {
            window.addOnFrameMetricsAvailableListener(listener, Handler(Looper.getMainLooper()))
        } catch (_: IllegalStateException) {
            // 窗口销毁或硬件渲染器暂不可用时保留轻量绘制。
            return@DisposableEffect onDispose { }
        }
        onDispose { window.removeOnFrameMetricsAvailableListener(listener) }
    }
    return history
}

// 一次轻微的冷启动延迟不影响后续手势。极慢帧或连续三次低于约 30 fps 才回退。
internal class DockFrameBudget {
    private var late = 0
    fun exceeded(deltaNanos: Long): Boolean {
        late = if (deltaNanos > 34_000_000L) late + 1 else 0
        return deltaNanos >= 100_000_000L || late >= 3
    }
}

private fun interface Refraction {
    fun effect(center: Offset, radius: Float, halfWidth: Float, strength: Float): RenderEffect
}

// 只采样底栏自身的图标和材质，不截屏、不扫描底下的会话或整页模糊。
@RequiresApi(33)
private fun refraction(): Refraction {
    val shader = android.graphics.RuntimeShader("""
        uniform shader bar;
        uniform float2 center;
        uniform float radius;
        uniform float halfWidth;
        uniform float strength;
        half4 main(float2 point) {
            float2 v = point - center;
            float axis = max(halfWidth - radius, 0.0);
            float2 n = v - float2(clamp(v.x, -axis, axis), 0.0);
            float t = length(n) / radius;
            if (t >= 1.0) return bar.eval(point);
            float rim = smoothstep(0.53, 0.98, t);
            float2 uv = point - (v * 0.115 + n * (rim * rim) * 0.185) * strength;
            half4 refracted = bar.eval(uv);
            half4 original = bar.eval(point);
            half edge = half(smoothstep(0.972, 1.0, t));
            return mix(refracted, original, edge);
        }
    """.trimIndent())
    return Refraction { center, radius, halfWidth, strength ->
        shader.setFloatUniform("center", center.x, center.y)
        shader.setFloatUniform("halfWidth", halfWidth)
        shader.setFloatUniform("radius", radius)
        shader.setFloatUniform("strength", strength)
        android.graphics.RenderEffect.createRuntimeShaderEffect(shader, "bar").asComposeRenderEffect()
    }
}

@Composable
internal fun Modifier.dockLens(
    dark: Boolean, surface: Color, selected: Color, edge: Color, accent: Color,
    holding: Boolean, ready: Boolean, position: () -> Float, lift: () -> Float, stretch: () -> Float,
): Modifier {
    val view = LocalView.current
    val shader = remember(view) {
        if (Build.VERSION.SDK_INT >= 33 && view.isHardwareAccelerated &&
            view.context.getSystemService(ActivityManager::class.java)?.isLowRamDevice != true)
            runCatching { refraction() }.getOrNull()
        else null
    }
    var fallback by remember(view) { mutableStateOf(false) }
    val glass = if (!ready || fallback) null else shader
    LaunchedEffect(holding, glass) {
        if (BuildConfig.DEBUG && holding) android.util.Log.i("MomentumDock", when {
            shader == null -> "canvas only"
            fallback -> "canvas after slow frames"
            glass == null -> "canvas before drag"
            else -> "native AGSL"
        })
    }
    // 仅在手指按住时监测，松手即停止请求帧。回退保留选中区域、放大和边缘高光。
    LaunchedEffect(holding, glass) {
        if (holding && glass != null) {
            val budget = DockFrameBudget()
            var last = withFrameNanos { it }
            repeat(12) {
                val current = withFrameNanos { it }
                if (budget.exceeded(current - last)) {
                    fallback = true
                    return@LaunchedEffect
                }
                last = current
            }
        }
    }
    val frameLight = remember(dark, edge) {
        Brush.linearGradient(listOf(Color.White.copy(if (dark) .25f else .92f), edge.copy(.22f),
            edge.copy(.36f), Color.White.copy(if (dark) .15f else .8f)))
    }
    val plate = remember(surface, selected, dark) {
        Brush.linearGradient(listOf(lerp(surface, Color.White, if (dark) .045f else .38f),
            surface, lerp(surface, selected, .12f)))
    }
    // 高光相对于透镜局部位置绘制。移动同尺寸透镜时复用画刷与裁剪路径。
    val highlight = remember(accent) {
        Brush.linearGradient(listOf(Color.White.copy(.98f), Color.White.copy(.15f),
            accent.copy(.34f), Color.White.copy(.14f), Color.White.copy(.94f)))
    }
    val sheen = remember(dark, accent) {
        Brush.verticalGradient(listOf(Color.White.copy(if (dark) .19f else .35f),
            Color.Transparent, Color.Transparent, accent.copy(.1f)))
    }
    val clip = remember { Path() }
    val lensLayer = if (glass == null) Modifier else Modifier.graphicsLayer {
        val power = if (Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled()) 0f else lift().coerceIn(0f, 1f)
        if (power <= .001f || size.width <= 20.dp.toPx() || size.height <= 24.dp.toPx()) {
            renderEffect = null
        } else {
            val x = position().coerceIn(0f, 2f)
            val cell = (size.width - 20.dp.toPx()) / 3f
            val center = Offset(10.dp.toPx() + cell * (x + .5f), size.height / 2f)
            val drift = abs(stretch()).coerceIn(0f, 1f)
            val half = cell / 2f + (5.dp.toPx() + drift * 5.dp.toPx()) * power
            val radius = size.height / 2f - 12.dp.toPx() + (7f - drift * 2f).dp.toPx() * power
            renderEffect = glass.effect(center, radius, half, power)
        }
    }
    return then(lensLayer).drawWithContent {
        if (size.width <= 20.dp.toPx() || size.height <= 24.dp.toPx()) {
            drawContent()
            return@drawWithContent
        }
        val power = if (Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled()) 0f
            else lift().coerceIn(0f, 1f)
        val x = position().coerceIn(0f, 2f)
        val cell = (size.width - 20.dp.toPx()) / 3f
        val center = Offset(10.dp.toPx() + cell * (x + .5f), size.height / 2f)
        val drift = abs(stretch()).coerceIn(0f, 1f)
        val half = cell / 2f + (5.dp.toPx() + drift * 5.dp.toPx()) * power
        val radius = size.height / 2f - 12.dp.toPx() + (7f - drift * 2f).dp.toPx() * power
        val lens = center - Offset(half, radius)
        val bounds = Size(half * 2f, radius * 2f)
        val rounding = CornerRadius(radius, radius)
        val bar = Offset(6.dp.toPx(), 8.dp.toPx())
        val barSize = Size(size.width - bar.x * 2, size.height - bar.y * 2)
        val pill = CornerRadius(barSize.height / 2)
        drawRoundRect(Color.Black.copy(if (dark) .22f else .055f), bar + Offset(0f, 2.dp.toPx()), barSize, pill)
        drawRoundRect(plate, bar, barSize, pill)
        drawRoundRect(frameLight, bar, barSize, pill, style = Stroke(1.dp.toPx()))
        drawRoundRect(selected.copy(alpha = 1f - .65f * power), lens, bounds, rounding)
        if (power > .001f) {
            drawRoundRect(accent.copy(alpha = power * if (dark) .14f else .075f), lens, bounds, rounding)
        }
        drawContent()
        if (power > .001f && glass == null) {
            clip.reset()
            clip.addRoundRect(RoundRect(Rect(lens, bounds), rounding))
            clipPath(clip) {
                drawRoundRect(lerp(selected, surface, .35f * power), lens, bounds, rounding)
                scale(1f + .12f * power, 1f + .1f * power, center) { this@drawWithContent.drawContent() }
            }
        }
        if (power > .001f) {
            inset(lens.x, lens.y, size.width - lens.x - bounds.width, size.height - lens.y - bounds.height) {
                drawRoundRect(highlight, cornerRadius = rounding, alpha = power, style = Stroke(1.55.dp.toPx()))
                drawRoundRect(sheen, cornerRadius = rounding, alpha = power)
                drawRoundRect(edge.copy(.23f * power), cornerRadius = rounding, style = Stroke(.55.dp.toPx()))
            }
        }
    }
}
