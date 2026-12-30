package com.momentum.mobile

import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.*
import androidx.compose.ui.unit.*
import top.yukonga.miuix.kmp.theme.MiuixTheme
import top.yukonga.miuix.kmp.theme.darkColorScheme as miuixDark
import top.yukonga.miuix.kmp.theme.lightColorScheme as miuixLight

// One continuously-curved corner per quadrant. The cubic starts and ends at zero curvature
// where it meets the straight edge. No path measurement, bitmap blur, or frame allocations
// during an ordinary press: Compose caches outlines by shape and size.
private data class SoftCorner(val radius: Dp) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val w = size.width; val h = size.height
        val r = with(density) { radius.toPx() }.coerceIn(0f, minOf(w, h) / 2f)
        // Both controls land on the corner: curvature is zero at both joins.
        return Outline.Generic(Path().apply {
            moveTo(r, 0f); lineTo(w-r, 0f)
            cubicTo(w, 0f, w, 0f, w, r); lineTo(w, h-r)
            cubicTo(w, h, w, h, w-r, h); lineTo(r, h)
            cubicTo(0f, h, 0f, h, 0f, h-r); lineTo(0f, r)
            cubicTo(0f, 0f, 0f, 0f, r, 0f); close()
        })
    }
}

internal object MomShape {
    val panel: Shape = SoftCorner(28.dp)
    val item: Shape = SoftCorner(15.dp)
    val capsule: Shape = CircleShape
}

internal object MomMotion {
    const val fadeMillis = MomMotionTokens.fadeMillis
    fun <T> spatial(): SpringSpec<T> = spring(MomMotionTokens.spatialDamping, MomMotionTokens.spatialStiffness)
    fun <T> press(): SpringSpec<T> = spring(MomMotionTokens.pressDamping, MomMotionTokens.pressStiffness)
    fun <T> effects(quick: Boolean = false): SpringSpec<T> = spring(MomMotionTokens.effectsDamping,
        if (quick) MomMotionTokens.quickEffectsStiffness else MomMotionTokens.effectsStiffness)
    fun <T> track(): SpringSpec<T> = spring(MomMotionTokens.trackDamping, MomMotionTokens.trackStiffness)
}

// Reuse the same source as the actual Material touch target. Never add a second gesture
// detector, reduce the hit region, or start feedback on a disabled item.
internal fun Modifier.momPress(interactionSource: MutableInteractionSource): Modifier = composed {
    val pressed by interactionSource.collectIsPressedAsState()
    val scale = animateFloatAsState(if (pressed) MomMotionTokens.pressScale else 1f, MomMotion.press(), label = "momentum-press")
    graphicsLayer { scaleX = scale.value; scaleY = scale.value }
}

private val day = lightColorScheme(
    primary = Color(0xFF7652DE), onPrimary = Color.White,
    secondary = Color(0xFFAB355C), onSecondary = Color.White,
    primaryContainer = Color(0xFFEBE4FF), onPrimaryContainer = Color(0xFF382064),
    secondaryContainer = Color(0xFFFCE1E8), onSecondaryContainer = Color(0xFF62263A),
    background = Color(0xFFF7F6FA), onBackground = Color(0xFF201F25),
    surface = Color(0xFFFFFBFF), onSurface = Color(0xFF201F25),
    surfaceVariant = Color(0xFFECE9F0), onSurfaceVariant = Color(0xFF5E5A66),
    outline = Color(0xFF797480), outlineVariant = Color(0xFFD8D3DF)
)
private val night = darkColorScheme(
    primary = Color(0xFFBBA7FF), onPrimary = Color(0xFF301865),
    secondary = Color(0xFFF292B5), onSecondary = Color(0xFF50152E),
    primaryContainer = Color(0xFF382C52), onPrimaryContainer = Color(0xFFE7DBFF),
    secondaryContainer = Color(0xFF492735), onSecondaryContainer = Color(0xFFFFD9E7),
    background = Color(0xFF17161B), onBackground = Color(0xFFEEEAF2),
    surface = Color(0xFF232227), onSurface = Color(0xFFEEEAF2),
    surfaceVariant = Color(0xFF333039), onSurfaceVariant = Color(0xFFC6C0CD),
    outline = Color(0xFF9891A1), outlineVariant = Color(0xFF49444F)
)

@Composable internal fun MomentumTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val colors = if (dark) night else day
    val native = remember(dark) {
        (if (dark) miuixDark() else miuixLight()).copy(
            primary = colors.primary, onPrimary = colors.onPrimary,
            primaryContainer = colors.primaryContainer, onPrimaryContainer = colors.onPrimaryContainer,
            secondary = colors.outlineVariant, onSecondary = Color.White,
            surface = colors.background, onSurface = colors.onSurface,
            surfaceContainer = colors.surface, onSurfaceContainer = colors.onSurface,
            onSurfaceSecondary = colors.onSurfaceVariant)
    }
    // Miuix 提供列表边缘的弹性滚动，Material 组件沿用 Momentum 主题。
    MiuixTheme(colors = native) {
        MaterialTheme(colorScheme = colors, content = content)
    }
}

// Deliberately translucent tone and edge light rather than pretending blur() can sample
// arbitrary apps or older Android windows. Text/icon colors remain fully opaque.
@Composable internal fun momentumFrostColor(): Color = MaterialTheme.colorScheme.surface.copy(alpha = .96f)
