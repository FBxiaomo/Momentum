package com.momentum.mobile

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Calendar

// 文案只依赖本地日历和当前连接的摘要。每小时稳定，不随重组、滑页和轮询随机改变。
private fun festivalGreeting(month: Int, day: Int, lunarMonth: Int, lunarDay: Int,
                             leapMonth: Boolean, lunarEve: Boolean): Pair<String, String>? = when {
    !leapMonth && lunarMonth == 12 && lunarEve -> "除夕快乐" to "旧岁收个尾，团圆正当时。"
    !leapMonth && lunarMonth == 1 && lunarDay in 1..7 -> "春节快乐！" to "愿新的计划都有好开头。"
    !leapMonth && lunarMonth == 1 && lunarDay == 15 -> "元宵节快乐" to "花灯亮了，愿你的心愿也亮起来。"
    !leapMonth && lunarMonth == 2 && lunarDay == 2 -> "二月二，龙抬头" to "从一个小小的好兆头开始吧。"
    !leapMonth && lunarMonth == 5 && lunarDay == 5 -> "端午安康" to "今天吃甜粽，还是咸粽？"
    !leapMonth && lunarMonth == 7 && lunarDay == 7 -> "七夕快乐" to "给喜欢的人和事留一点时间。"
    !leapMonth && lunarMonth == 8 && lunarDay == 15 -> "中秋快乐" to "今晚记得留一眼给月亮。"
    !leapMonth && lunarMonth == 9 && lunarDay == 9 -> "重阳安康" to "秋色正好，适合出去走走。"
    !leapMonth && lunarMonth == 12 && lunarDay == 8 -> "腊八快乐" to "来碗热粥，暖暖再出发。"
    month == 1 && day == 1 -> "新年快乐！" to "新的一年，想先做成哪件事？"
    month == 2 && day == 14 -> "情人节快乐" to "别忘了也好好爱自己。"
    month == 3 && day == 8 -> "妇女节快乐" to "愿每一份热爱都能自在生长。"
    month == 3 && day == 12 -> "植树节快乐" to "今天种下的想法，会长成什么呢？"
    month == 4 && day == 23 -> "读书日快乐" to "有哪本书，想再多读一页？"
    month == 5 && day == 1 -> "劳动节快乐" to "认真工作，也记得好好休息。"
    month == 5 && day == 4 -> "青年节快乐" to "愿你一直对新事物好奇。"
    month == 6 && day == 1 -> "儿童节快乐" to "大朋友，今天也可以玩一会儿。"
    month == 9 && day == 10 -> "教师节快乐" to "想起哪位带你入门的老师了吗？"
    month == 10 && day == 1 -> "国庆快乐" to "把今天的一点时间留给风景。"
    month == 10 && day == 24 -> "程序员节快乐" to "祝今天的测试一次全绿。"
    month == 12 && day == 24 -> "平安夜快乐" to "愿每一份努力都有温暖的回响。"
    month == 12 && day == 25 -> "Merry Christmas!" to "今天也给灵感留一份礼物。"
    month == 12 && day == 31 -> "今年辛苦啦" to "今年最想记住的是哪一刻？"
    else -> null
}

internal fun homeGreeting(month: Int, day: Int, hour: Int, lunarMonth: Int = 0, lunarDay: Int = 0,
                          leapMonth: Boolean = false, variation: Int = 0, weekday: Int = 0,
                          lunarEve: Boolean = false): Pair<String, String> {
    festivalGreeting(month, day, lunarMonth, lunarDay, leapMonth, lunarEve)?.let { return it }
    fun pick(vararg options: Pair<String, String>) = options[Math.floorMod(variation, options.size)]
    if (variation % 3 == 1) when {
        weekday == Calendar.MONDAY && hour in 6..10 -> return "周一早上好" to "新的一周，先挑一件小事吧。"
        weekday == Calendar.FRIDAY && hour in 16..21 -> return "周五好" to "周末快到了，今天想怎样收尾？"
        weekday in listOf(Calendar.SATURDAY, Calendar.SUNDAY) && hour in 8..19 ->
            return "周末好" to "有空的话，也可以做点好玩的。"
    }
    return when (hour) {
        in 0..4 -> pick("嘿，夜行的灵感家" to "有了新想法？先记下来吧。", "这么晚还醒着呀" to "灵感先存好，明天接着聊。", "夜深了" to "再忙也别忘了休息。")
        in 5..7 -> pick("早上好" to "清晨的第一件事，想做什么？", "早上好，起得真早" to "喝口水，慢慢开启今天。", "早上好" to "新的一天，给好奇心留点位置。")
        in 8..10 -> pick("上午好" to "今天最想完成哪件事？", "早上好" to "从一个小目标开始吧。", "上午好，准备好啦" to "有想试试的新点子吗？")
        in 11..12 -> pick("中午好" to "忙了一上午，记得留时间吃饭。", "午安" to "休息一会儿，思路也会清楚些。", "午间好" to "今天的午餐选好了吗？")
        in 13..14 -> pick("午后好" to "给大脑一点热身的时间。", "下午好" to "想从上午停下的地方继续吗？", "午安" to "把下午留给最想做的那件事。")
        in 15..16 -> pick("下午好" to "正好是起身活动一下的时候。", "下午好" to "茶还是咖啡？换换思路也好。", "下午好，辛苦啦" to "先做一件能轻松完成的小事吧。")
        in 17..18 -> pick("傍晚好" to "今天有哪个小进展值得记下来？", "傍晚好，辛苦啦" to "今天的工作，准备怎样收尾？", "傍晚好" to "把没做完的想法留个记号吧。")
        in 19..21 -> pick("晚上好" to "今晚想聊点什么？", "晚上好，又见面了" to "今天有什么新想法？", "晚上好，辛苦啦" to "慢慢来，今晚按自己的节奏走。")
        else -> pick("夜深啦" to "不赶时间，慢慢来。", "晚安之前" to "还有什么值得记下来的事？", "夜深了，辛苦啦" to "收好今天的进展，明天再继续。")
    }
}

// 不显示不完整的任务总数，也不把空闲会话说成已完成。
internal fun greetingDetail(greeting: String, projects: Int?, overview: HomeOverview?, variation: Int): String {
    if (projects == null || overview == null) return greeting
    val waiting = overview.waiting.size
    val running = overview.running.size
    return when {
        waiting > 0 && running > 0 -> "${waiting} 项等你确认，${running} 项正在进行。"
        waiting > 0 -> if (variation % 2 == 0) "有 ${waiting} 项任务等你确认。" else "${waiting} 件事，等你来拿主意。"
        running > 0 -> if (variation % 2 == 0) "电脑上有 ${running} 项任务在进行。" else "${running} 项任务正在跑，来看看进度？"
        projects == 0 -> "先在电脑上打开一个项目吧。"
        overview.recent.isNotEmpty() && variation % 3 == 2 -> "上次的思路，想接着聊聊吗？"
        else -> greeting
    }
}

private data class DayGreeting(val date: String, val title: String, val detail: String, val hour: Int, val variation: Int)

private fun localGreeting(time: Long): DayGreeting {
    val now = Calendar.getInstance().apply { timeInMillis = time }
    val lunar = android.icu.util.ChineseCalendar(android.icu.util.TimeZone.getTimeZone(now.timeZone.id))
    lunar.timeInMillis = time
    val month = now.get(Calendar.MONTH) + 1
    val day = now.get(Calendar.DAY_OF_MONTH)
    val hour = now.get(Calendar.HOUR_OF_DAY)
    val weekday = now.get(Calendar.DAY_OF_WEEK)
    val variation = now.get(Calendar.DAY_OF_YEAR) * 7 + hour
    val lunarMonth = lunar.get(android.icu.util.Calendar.MONTH) + 1
    val lunarDay = lunar.get(android.icu.util.Calendar.DAY_OF_MONTH)
    val eve = lunarMonth == 12 && lunarDay >= 29 && lunarDay == lunar.getActualMaximum(android.icu.util.Calendar.DAY_OF_MONTH)
    val (title, detail) = homeGreeting(month, day, hour, lunarMonth, lunarDay,
        lunar.get(android.icu.util.Calendar.IS_LEAP_MONTH) != 0, variation, weekday, eve)
    return DayGreeting("${month}月${day}日  周" + "日一二三四五六"[weekday - 1], title, detail, hour, variation)
}

@Composable
internal fun HomeGreeting(clock: Long, projects: Int?, work: HomeOverview?) {
    val greeting = remember(clock / 900_000) { localGreeting(clock) }
    val density = LocalDensity.current
    val compactHeight = with(density) { 26.sp.toDp() + 12.dp }
    val fullHeight = with(density) { maxOf(18.dp, 18.sp.toDp()) + 34.sp.toDp() + 44.sp.toDp() + 49.dp }
    BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        if (maxHeight < compactHeight) return@BoxWithConstraints
        if (maxHeight < fullHeight) {
            Text(greeting.title, Modifier.padding(bottom = 12.dp), fontSize = 20.sp, lineHeight = 26.sp,
                maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold)
        } else {
            FullGreeting(greeting, projects, work)
        }
    }
}

@Composable
private fun FullGreeting(greeting: DayGreeting, projects: Int?, work: HomeOverview?) {
    val colors = MaterialTheme.colorScheme
    val detail = greetingDetail(greeting.detail, projects, work, greeting.variation)
    val large = LocalDensity.current.fontScale >= 1.25f
    Column(Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 22.dp),
        horizontalAlignment = Alignment.CenterHorizontally) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            TimeMark(greeting.hour)
            Text(greeting.date, fontSize = 13.sp, lineHeight = 18.sp, color = colors.onSurfaceVariant)
            if (projects != null) {
                Text("·", fontSize = 13.sp, lineHeight = 18.sp, color = colors.outline)
                Text("$projects 个项目", fontSize = 13.sp, lineHeight = 18.sp,
                    color = colors.primary, fontWeight = FontWeight.Medium)
            }
        }
        Spacer(Modifier.height(10.dp))
        Text(greeting.title, fontSize = 26.sp, lineHeight = 34.sp, fontWeight = FontWeight.SemiBold,
            letterSpacing = (-.45f).sp, textAlign = TextAlign.Center)
        Spacer(Modifier.height(7.dp))
        Text(detail, color = colors.onSurfaceVariant, fontSize = 15.sp, lineHeight = 22.sp,
            textAlign = TextAlign.Center, minLines = if (large) 2 else 1)
    }
}

@Composable
private fun TimeMark(hour: Int) {
    val night = hour < 5 || hour >= 19
    val sunset = hour in 17..18
    val moon = remember { Path().apply {
        moveTo(10.1f, 1.2f)
        cubicTo(2.7f, 1f, -1.2f, 9.4f, 4.1f, 15.5f)
        cubicTo(8.9f, 21f, 17.6f, 17.7f, 18.8f, 10.2f)
        cubicTo(11f, 13.5f, 6.5f, 6.8f, 10.1f, 1.2f)
        close()
    } }
    val brush = remember(night, sunset) {
        Brush.linearGradient(
            if (night) listOf(Color(0xFFBBA7FF), Color(0xFF7652DE))
            else listOf(Color(0xFFFFBF4F), Color(if (sunset) 0xFFE85370 else 0xFFF98935)),
            Offset(4f, 1f), Offset(14f, 18f))
    }
    Canvas(Modifier.size(18.dp)) {
        scale(size.minDimension / 20f, pivot = Offset.Zero) {
            if (night) {
                drawPath(moon, brush)
                val star = Color(0xFFAA8BF3)
                drawLine(star, Offset(14.9f, 1.7f), Offset(14.9f, 6.3f), 1.5f, StrokeCap.Round)
                drawLine(star, Offset(12.7f, 4f), Offset(17.1f, 4f), 1.5f, StrokeCap.Round)
            } else {
                drawCircle(brush, 5f, Offset(10f, 10f))
                repeat(8) {
                    val angle = it * Math.PI / 4
                    val direction = Offset(kotlin.math.cos(angle).toFloat(), kotlin.math.sin(angle).toFloat())
                    drawLine(brush, Offset(10f, 10f) + direction * 7.5f,
                        Offset(10f, 10f) + direction * 9f, 1.65f, StrokeCap.Round)
                }
            }
        }
    }
}
