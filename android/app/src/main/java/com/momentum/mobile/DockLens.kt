package com.momentum.mobile

import android.animation.ValueAnimator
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

internal fun dockDestination(position: Float, velocityInTabs: Float): Int =
    (position + (velocityInTabs * .055f).coerceIn(-.32f, .32f)).roundToInt().coerceIn(0, 2)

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
    position: () -> Float, lift: () -> Float, stretch: () -> Float,
): Modifier {
    val view = LocalView.current
    val glass = remember(view) {
        if (Build.VERSION.SDK_INT >= 33 && view.isHardwareAccelerated)
            runCatching { refraction() }.getOrNull()
        else null
    }
    LaunchedEffect(glass) {
        if (BuildConfig.DEBUG) android.util.Log.i("MomentumDock", if (glass == null) "canvas" else "native AGSL")
    }
    val frameLight = remember(dark, edge) {
        Brush.linearGradient(listOf(Color.White.copy(if (dark) .25f else .92f), edge.copy(.22f),
            edge.copy(.36f), Color.White.copy(if (dark) .15f else .8f)))
    }
    val plate = remember(surface, dark) {
        Brush.linearGradient(listOf(lerp(surface, Color.White, if (dark) .045f else .38f),
            surface, lerp(surface, selected, .12f)))
    }
    val lensLayer = if (glass == null) Modifier else Modifier.graphicsLayer {
        val power = if (Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled()) 0f else lift().coerceIn(0f, 1f)
        if (power <= .001f || size.width <= 0f) {
            renderEffect = null
        } else {
            val x = position().coerceIn(0f, 2f)
            val cell = (size.width - 20.dp.toPx()) / 3f
            val center = Offset(10.dp.toPx() + cell * (x + .5f), size.height / 2f)
            val drift = abs(stretch()).coerceIn(0f, 1f)
            val half = cell / 2f + (5.dp.toPx() + drift * 5.dp.toPx()) * power
            val radius = 24.dp.toPx() + (7f - drift * 2f).dp.toPx() * power
            renderEffect = glass.effect(center, radius, half, power)
        }
    }
    return then(lensLayer).drawWithContent {
        val power = if (Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled()) 0f
            else lift().coerceIn(0f, 1f)
        val x = position().coerceIn(0f, 2f)
        val cell = (size.width - 20.dp.toPx()) / 3f
        val center = Offset(10.dp.toPx() + cell * (x + .5f), size.height / 2f)
        val drift = abs(stretch()).coerceIn(0f, 1f)
        val half = cell / 2f + (5.dp.toPx() + drift * 5.dp.toPx()) * power
        val radius = 24.dp.toPx() + (7f - drift * 2f).dp.toPx() * power
        val lens = center - Offset(half, radius)
        val bounds = Size(half * 2f, radius * 2f)
        val rounding = CornerRadius(radius, radius)
        val bar = Offset(6.dp.toPx(), (size.height - 56.dp.toPx()) / 2f)
        val barSize = Size(size.width - bar.x * 2, 56.dp.toPx())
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
            val clip = Path().apply { addRoundRect(RoundRect(Rect(lens, bounds), rounding)) }
            clipPath(clip) {
                drawRoundRect(lerp(surface, selected, .65f), lens, bounds, rounding)
                scale(1f + .12f * power, 1f + .1f * power, center) { this@drawWithContent.drawContent() }
            }
        }
        if (power > .001f) {
            val highlight = Brush.linearGradient(listOf(
                Color.White.copy(.98f), Color.White.copy(.15f), accent.copy(.34f),
                Color.White.copy(.14f), Color.White.copy(.94f)), lens, lens + Offset(bounds.width,bounds.height))
            drawRoundRect(highlight, lens, bounds, rounding, alpha = power, style = Stroke(1.55.dp.toPx()))
            val sheen = Brush.verticalGradient(listOf(Color.White.copy(if (dark) .19f else .35f),
                Color.Transparent, Color.Transparent, accent.copy(.1f)), startY = lens.y, endY = lens.y + bounds.height)
            drawRoundRect(sheen, lens, bounds, rounding, alpha = power)
            drawRoundRect(edge.copy(.23f), lens, bounds, rounding, alpha = power, style = Stroke(.55.dp.toPx()))
        }
    }
}
