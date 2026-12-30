package com.momentum.mobile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.em
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.collect
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

internal data class ReplyPart(val content: String, val language: String? = null, val heading: Boolean = false,
                              val indent: Float = 0f, val quote: Boolean = false)
private val headingMarker = Regex("""^#{1,6}\s+(.+)$""")
private val listMarker = Regex("""^(\s*)([-+*]|\d{1,6}[.)])\s+(.+)$""")
private val reference = Regex("""^\s{0,3}\[([^\]\n]{1,160})]:\s*(.+)$""")

internal fun replyParts(markdown: String, refs: MutableMap<String, String> = mutableMapOf()): List<ReplyPart> {
    if (markdown.length > 140_000) return listOf(ReplyPart(markdown))
    val parts = mutableListOf<ReplyPart>()
    var language: String? = null
    var fence: String? = null
    val block = StringBuilder()
    fun flush() {
        if (block.isEmpty()) return
        val body = block.toString().removeSuffix("\n")
        if (body.isNotBlank() || language != null) parts.add(ReplyPart(body, language))
        block.clear()
    }
    for (line in markdown.lineSequence()) {
        if (parts.size >= 160) return listOf(ReplyPart(markdown))
        val clean = line.trimStart()
        if (fence != null) {
            if (clean.startsWith(fence) && clean.trimEnd().all { it == fence.first() }) {
                flush()
                language = null
                fence = null
            } else block.appendLine(line)
            continue
        }
        val entry = listMarker.matchEntire(line)
        val ref = if (clean.startsWith("[")) reference.matchEntire(line) else null
        when {
            clean.startsWith("```") || clean.startsWith("~~~") -> {
                flush()
                val marker = clean.takeWhile { it == clean.first() }
                fence = marker
                language = clean.drop(marker.length).trim().take(45)
            }
            line.isBlank() -> flush()
            ref != null -> {
                flush()
                refs.putIfAbsent(ref.groupValues[1].trim().lowercase(), linkDestination(ref.groupValues[2]))
            }
            headingMarker.matches(clean) -> {
                flush()
                parts.add(ReplyPart(clean.trimStart('#').trim(), heading = true))
            }
            entry != null -> {
                flush()
                val token = entry.groupValues[2]
                val prefix = if (token.first().isDigit()) "$token  " else "•  "
                val depth = entry.groupValues[1].length.coerceAtMost(6)
                parts.add(ReplyPart(" ".repeat(depth) + prefix + entry.groupValues[3],
                    indent = depth * .28f + if (token.first().isDigit()) token.length * .55f + .55f else 1f))
            }
            clean.startsWith("> ") -> {
                flush()
                parts.add(ReplyPart(clean.drop(2), quote = true))
            }
            else -> block.appendLine(line)
        }
    }
    flush()
    return parts.ifEmpty { listOf(ReplyPart(markdown)) }
}

private data class ReplyParagraph(val part: ReplyPart, val inline: AnnotatedString?)
private data class FormattedReply(val source: String, val rows: List<ReplyParagraph>)

private fun formatReply(text: String, accent: Color, code: Color, listener: LinkInteractionListener,
                        files: List<SessionFileRef>): FormattedReply {
    val fileTargets = files.mapNotNullTo(mutableSetOf()) { it.target }
    val refs = mutableMapOf<String, String>()
    val parts = replyParts(text, refs)
    return FormattedReply(text, parts.map { part ->
        ReplyParagraph(part, if (part.language == null) inlineText(part.content, accent, code, refs, listener, fileTargets) else null)
    })
}

@Composable
internal fun rememberReplyListener(files: List<SessionFileRef> = emptyList(), viewer: SessionFileViewer? = null): LinkInteractionListener {
    val context = LocalContext.current
    val handler = androidx.compose.ui.platform.LocalUriHandler.current
    return remember(handler, context, files, viewer) { LinkInteractionListener { link ->
        when (link) {
            is LinkAnnotation.Url -> runCatching { handler.openUri(link.url) }.onFailure {
                android.widget.Toast.makeText(context, "无法打开链接，请检查浏览器", android.widget.Toast.LENGTH_SHORT).show()
            }
            is LinkAnnotation.Clickable -> {
                val file = files.firstOrNull { it.target == link.tag }
                if (viewer != null && file != null) viewer.open(file)
                else copySessionPath(context, link.tag)
            }
        }
    } }
}

@Composable
internal fun AssistantReply(text: String, streaming: Boolean = false,
                            files: List<SessionFileRef> = emptyList(), viewer: SessionFileViewer? = null) {
    val colors = MaterialTheme.colorScheme
    val listener = rememberReplyListener(files, viewer)
    val accent = colors.primary
    val code = androidx.compose.ui.graphics.lerp(colors.primary, colors.onPrimaryContainer, .42f)
    // 短回复同步排版，长文和流式追加在后台合并处理。首次显示不会先闪出一屏 Markdown 源码。
    val formatted = if (!streaming && text.length <= 4096) {
        remember(text, accent, code, listener, files) { formatReply(text, accent, code, listener, files) }
    } else {
        val latest by rememberUpdatedState(text)
        val result by produceState<FormattedReply?>(null, accent, code, listener, files) {
            snapshotFlow { latest }.conflate().collect { valueToRender ->
                value = withContext(Dispatchers.Default) { formatReply(valueToRender, accent, code, listener, files) }
            }
        }
        result?.takeIf { it.source == text || streaming && text.startsWith(it.source) }
    }
    if (formatted == null) {
        RunningDots("正在排版回复")
        return
    }
    SelectionContainer {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            formatted.rows.forEach { row ->
                val part = row.part
                if (row.inline == null) CodePanel(part)
                else if (row.inline.isNotEmpty()) ReplyParagraphText(part, row.inline)
            }
            if (viewer != null) files.filter { it.inline }.forEach { file ->
                key(file.id) { SessionFileItem(file, viewer) }
            }
        }
    }
}

@Composable
private fun ReplyParagraphText(part: ReplyPart, value: AnnotatedString) {
    val colors = MaterialTheme.colorScheme
    val spans = remember(value) { value.spanStyles.filter { it.item.fontFamily == FontFamily.Monospace } }
    var layout by remember(value) { mutableStateOf<TextLayoutResult?>(null) }
    val modifier = if (part.quote) Modifier.fillMaxWidth().background(colors.surfaceVariant.copy(.55f), MomShape.item)
        .padding(12.dp) else Modifier
    val highlight = colors.primaryContainer.copy(alpha = .58f)
    Text(value, modifier = if (spans.isEmpty()) modifier else modifier.drawWithCache {
        // 按实际断行分别画圆角底色，避免长路径在两行之间多画整块背景。
        val result = layout ?: return@drawWithCache onDrawWithContent { drawContent() }
        val rects = mutableListOf<androidx.compose.ui.geometry.Rect>()
        val pad = 1.5.dp.toPx()
        val radius = CornerRadius(4.dp.toPx())
        for (span in spans) {
            for (line in result.getLineForOffset(span.start)..result.getLineForOffset(span.end - 1)) {
                val start = maxOf(span.start, result.getLineStart(line))
                val end = minOf(span.end, result.getLineEnd(line, visibleEnd = true))
                if (end <= start) continue
                // 软换行位置的选区路径会延伸到整行边缘，只取这行首尾字形的边界。
                val first = result.getBoundingBox(start)
                val last = result.getBoundingBox(end - 1)
                rects.add(androidx.compose.ui.geometry.Rect(minOf(first.left, last.left), result.getLineTop(line),
                    maxOf(first.right, last.right), result.getLineBottom(line)))
            }
        }
        onDrawBehind {
            for (rect in rects) {
                drawRoundRect(highlight, Offset(rect.left - pad, rect.top + pad),
                    Size(rect.width + 2 * pad, (rect.height - 2 * pad).coerceAtLeast(0f)), radius)
            }
        }
    }, onTextLayout = { if (spans.isNotEmpty()) layout = it },
        color = if (part.quote) colors.onSurfaceVariant else colors.onSurface,
        fontSize = if (part.heading) 18.sp else 16.sp, lineHeight = if (part.heading) 27.sp else 25.sp,
        style = LocalTextStyle.current.copy(textIndent = if (part.indent == 0f) null
            else androidx.compose.ui.text.style.TextIndent(restLine = part.indent.em)),
        fontWeight = if (part.heading) FontWeight.SemiBold else FontWeight.Normal)
}

@Composable
private fun CodePanel(part: ReplyPart) {
    val colors = MaterialTheme.colorScheme
    val context = LocalContext.current
    var copied by remember(part) { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1600); copied = false } }
    Surface(Modifier.fillMaxWidth(), shape = MomShape.item, color = colors.surfaceVariant.copy(.68f)) {
        Column {
            Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(part.language.orEmpty().ifBlank { "代码" }, Modifier.weight(1f), maxLines = 1,
                    color = colors.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
                TextButton(onClick = {
                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    clipboard.setPrimaryClip(ClipData.newPlainText("Momentum",part.content))
                    copied = true
                }) { Text(if (copied) "已复制" else "复制代码") }
            }
            Text(part.content, Modifier.horizontalScroll(rememberScrollState()).padding(start = 14.dp, end = 14.dp, bottom = 14.dp),
                fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 21.sp)
        }
    }
}
