package com.momentum.mobile

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.unit.Dp

internal enum class WorkKind { Approval, Running, Recent, Create, Computer, Update, Assistant }

// 原生矢量插画。画布使用 64 × 64 设计坐标，深浅色各自保留亮边和底部投影。
@Composable
internal fun WorkArtwork(kind: WorkKind, size: Dp, modifier: Modifier = Modifier) {
    val night = isSystemInDarkTheme()
    Canvas(modifier.size(size)) {
        val unit = this.size.minDimension / 64f
        val purple = Color(0xFF7652E7)
        val lilac = Color(0xFFB69CFF)
        val rose = Color(0xFFFF80A4)
        val gold = Color(0xFFFFB05D)
        val ink = if (night) Color(0xFFDCD0FF) else Color(0xFF5439B4)
        val paper = Color(0xFFFAF8FF)
        val deep = Color(0xFF453098)
        val a = if (kind == WorkKind.Approval) rose else purple
        val b = if (kind == WorkKind.Approval) gold else lilac
        fun pane(x: Float, y: Float, w: Float, h: Float, r: Float, top: Color, base: Color = top) {
            drawRoundRect(Brush.linearGradient(listOf(top, base), Offset(x, y), Offset(x+w*.55f,y+h)),
                Offset(x,y), Size(w,h), CornerRadius(r,r))
        }
        fun line(color: Color, x: Float, y: Float, xx: Float, yy: Float, weight: Float = 3f) =
            drawLine(color, Offset(x,y), Offset(xx,yy), weight, StrokeCap.Round)
        fun sparkle(x: Float, y: Float, r: Float, color: Color) {
            drawPath(Path().apply {
                moveTo(x, y-r); quadraticTo(x+r*.1f,y-r*.1f,x+r,y)
                quadraticTo(x+r*.1f,y+r*.1f,x,y+r); quadraticTo(x-r*.1f,y+r*.1f,x-r,y)
                quadraticTo(x-r*.1f,y-r*.1f,x,y-r); close()
            },color)
        }
        scale(unit, unit, Offset.Zero) {
            drawCircle(Brush.radialGradient(listOf(a.copy(.23f), a.copy(0f)), Offset(32f,34f), 32f),
                radius = 32f, center = Offset(32f,34f))
            drawOval(deep.copy(if (night) .3f else .10f), Offset(12f,49f), Size(41f,7f))
            when (kind) {
                WorkKind.Computer -> {
                    rotate(-5f, Offset(32f,32f)) {
                        pane(8f,12f,48f,36f,6f, lilac, deep)
                        pane(11f,15f,42f,29f,4f, Color(0xFF352464), purple)
                        pane(4f,45f,56f,6f,3f, paper, lilac)
                        pane(27f,45f,10f,2f,1f,purple)
                        line(paper,20f,25f,25f,30f)
                        line(paper,25f,30f,20f,35f)
                        line(lilac,31f,35f,40f,35f)
                    }
                    sparkle(50f,13f,10f,rose)
                    sparkle(58f,22f,4f,if (night) paper else purple)
                }
                WorkKind.Approval, WorkKind.Create -> {
                    rotate(-13f, Offset(30f,30f)) {
                        pane(11f,10f,36f,43f,7f,b,a)
                        pane(15f,13f,29f,19f,3f,paper)
                    }
                    rotate(7f, Offset(32f,32f)) {
                        pane(18f,12f,34f,42f,7f,paper,if (kind==WorkKind.Create) Color(0xFFE1D7FF) else Color(0xFFFFE9D4))
                        line(a,25f,23f,43f,23f); line(a.copy(.7f),25f,30f,39f,30f)
                        line(a.copy(.45f),25f,37f,33f,37f)
                    }
                    drawCircle(Brush.linearGradient(listOf(b,a),Offset(39f,34f),Offset(55f,55f)),12f,Offset(46f,45f))
                    if (kind==WorkKind.Approval) {
                        line(paper,41f,45f,45f,49f); line(paper,45f,49f,52f,41f)
                    } else {
                        line(paper,40f,45f,52f,45f); line(paper,46f,39f,46f,51f)
                    }
                }
                WorkKind.Running, WorkKind.Recent, WorkKind.Update -> {
                    val c = Offset(31f,33f)
                    drawCircle(Brush.linearGradient(listOf(lilac,purple),Offset(13f,9f),Offset(43f,57f)),22f,c)
                    drawCircle(paper.copy(.22f),18f,c,style=Stroke(1.5f))
                    when (kind) {
                        WorkKind.Recent -> {
                            line(paper,31f,21f,31f,33f,3.5f); line(paper,31f,33f,39f,38f,3.5f)
                        }
                        WorkKind.Update -> {
                            line(paper,31f,44f,31f,23f,4f)
                            line(paper,31f,23f,23f,31f,4f); line(paper,31f,23f,39f,31f,4f)
                        }
                        else -> {
                            line(paper,23f,29f,23f,37f,4f); line(paper,31f,22f,31f,44f,4f)
                            line(paper,39f,26f,39f,40f,4f)
                        }
                    }
                    sparkle(49f,14f,10f,rose)
                    sparkle(56f,25f,4f,ink)
                }
                WorkKind.Assistant -> {
                    rotate(-9f,Offset(32f,32f)) {
                        pane(7f,13f,49f,40f,16f,lilac,purple)
                        pane(13f,19f,37f,26f,12f,deep)
                        line(paper,25f,29f,25f,35f,4f); line(paper,38f,29f,38f,35f,4f)
                    }
                    sparkle(50f,11f,10f,rose)
                }
            }
        }
    }
}
