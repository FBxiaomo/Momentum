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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

internal data class ReplyPart(val content: String, val language: String? = null, val heading: Boolean = false)
private val headingMarker = Regex("^#{1,6}\\s+(.+)$")
private val inlineMarker = Regex("\\*\\*([^*\\n]+)\\*\\*|`([^`\\n]+)`")

// 仅在结束后排版。保留未知标记和原始网址，不装载网页资源。
internal fun replyParts(markdown: String): List<ReplyPart> {
    if (markdown.length > 140_000) return listOf(ReplyPart(markdown))
    val parts = mutableListOf<ReplyPart>()
    var language: String? = null
    val block = StringBuilder()
    fun flush() {
        if (block.isNotEmpty()) {
            val body = block.toString().removeSuffix("\n")
            if (body.isNotBlank() || language != null) parts.add(ReplyPart(body, language))
            block.clear()
        }
    }
    for (line in markdown.lineSequence()) {
        if (parts.size >= 120) return listOf(ReplyPart(markdown))
        when {
            line.trimStart().startsWith("```") -> {
                flush()
                language = if (language == null) line.trimStart().drop(3).trim().take(45) else null
            }
            language != null -> block.appendLine(line)
            line.isBlank() -> flush()
            headingMarker.matches(line) -> {
                flush()
                parts.add(ReplyPart(line.substringAfter(' ').trim(), heading = true))
            }
            line.startsWith("- ") || line.startsWith("* ") -> block.appendLine("•  " + line.drop(2))
            else -> block.appendLine(line)
        }
    }
    flush()
    return parts.ifEmpty { listOf(ReplyPart(markdown)) }
}

private fun inlineText(text: String, accent: Color, code: Color): AnnotatedString {
    if (text.length > 48_000 || ('*' !in text && '`' !in text)) return AnnotatedString(text)
    return buildAnnotatedString {
        var offset = 0
        for (match in inlineMarker.findAll(text)) {
            append(text.substring(offset, match.range.first))
            val strong = match.groups[1]?.value
            if (strong != null) withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(strong) }
            else withStyle(SpanStyle(color = accent, background = code, fontFamily = FontFamily.Monospace, fontSize = 14.sp)) {
                append(match.groupValues[2])
            }
            offset = match.range.last + 1
        }
        append(text.substring(offset))
    }
}

@Composable
internal fun AssistantReply(text: String) {
    val colors = MaterialTheme.colorScheme
    val short = text.length < 4096
    val immediate = remember(text) { if (short) replyParts(text) else listOf(ReplyPart(text)) }
    val parts by key(text) {
        produceState(immediate, text) {
            if (!short && text.length <= 140_000) value = withContext(Dispatchers.Default) { replyParts(text) }
        }
    }
    SelectionContainer {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(11.dp)) {
            parts.forEach { part ->
                if (part.language != null) CodePanel(part)
                else {
                    val value = remember(part, colors) { inlineText(part.content, colors.primary, colors.primaryContainer.copy(.52f)) }
                    Text(value, fontSize = if (part.heading) 18.sp else 16.sp,
                        lineHeight = if (part.heading) 27.sp else 25.sp,
                        fontWeight = if (part.heading) FontWeight.SemiBold else FontWeight.Normal)
                }
            }
        }
    }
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
