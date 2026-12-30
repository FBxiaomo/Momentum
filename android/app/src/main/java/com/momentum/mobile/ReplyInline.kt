package com.momentum.mobile

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.em
import java.net.URI

// 圆括号可以嵌套，链接标题可以带空格。非网页目标不交给系统处理。
private val linkTitle = Regex("""\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\))\s*$""")
private val escapedPunctuation = Regex("""\\([\\()\[\]<>])""")
private val markdownEscapes = "\\`*{}[]()#+-.!_>~|<"
private val localFile = Regex("""^(?:[A-Za-z]:[/\\]|/(?!/)|\.{1,2}/)""")

private val relativeFile = Regex("""^[^:/\\#?<>|\r\n]+(?:[/\\][^:/\\#?<>|\r\n]+)*\.[a-zA-Z0-9]{1,12}(?::\d+(?::\d+)?)?(?:#[^\s]*)?$""")

internal fun webAddress(target: String): Boolean {
    if (!target.startsWith("https://", true) && !target.startsWith("http://", true)) return false
    return runCatching {
        val uri = URI(target)
        !uri.host.isNullOrBlank() && uri.rawUserInfo == null
    }.getOrDefault(false)
}

internal fun linkDestination(raw: String) = raw.trim().replace(linkTitle, "").removeSurrounding("<", ">")
    .replace(escapedPunctuation) { it.groupValues[1] }

// 裸网址也能在中文句子中点开，括号和句末标点不属于链接时留在正文中。
private val bareHttp = Regex("""https?://[^\s<>`"“”‘’「」『』【】、，。！？；：（）]{1,4096}""", RegexOption.IGNORE_CASE)

private fun plainUrlAt(text: String, offset: Int, end: Int): String? {
    if (offset > 0 && text[offset-1] in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_/@") return null
    if (offset > 1 && text[offset-2] == ']' && text[offset-1] == '(') return null
    val match = bareHttp.matchAt(text, offset) ?: return null
    var right = minOf(end, match.range.last + 1)
    if (right == offset + 4096 && right < end && !text[right].isWhitespace()) return null
    var balance = 0
    for (i in offset until right) {
        if (text[i] == '(') balance++
        if (text[i] == ')' && --balance < 0) { right = i; break }
    }
    val target = text.substring(offset, right).trimEnd('.', ',', '?', '!', ';', ':', '\'', ']', '}', '*', '~')
    return target.takeIf(::webAddress)
}

/** 保持用户自己发送的文字不变，只为网址添加点击能力。 */
internal fun sentText(text: String, accent: Color, listener: LinkInteractionListener): AnnotatedString {
    if (!text.contains("http", ignoreCase = true)) return AnnotatedString(text)
    return buildAnnotatedString {
        append(text)
        var code = false
        var i = 0
        var links = 0
        while (i < text.length && links < 256) {
            val ch = text[i]
            if (ch == '`') code = !code
            if (!code && (ch == 'h' || ch == 'H')) {
                val target = plainUrlAt(text, i, text.length)
                if (target != null) {
                    val end = i + target.length
                    addStyle(SpanStyle(color = accent, textDecoration = TextDecoration.Underline), i, end)
                    addLink(LinkAnnotation.Url(target, linkInteractionListener = listener), i, end)
                    i = end
                    links++
                    continue
                }
            }
            i++
        }
    }
}

private data class InlineLink(val labelStart: Int, val labelEnd: Int, val target: String, val next: Int)

private class InlineReader(
    private val source: String, private val accent: Color, code: Color,
    private val refs: Map<String, String>, private val listener: LinkInteractionListener?,
    private val fileTargets: Set<String>
) {
    private val out = AnnotatedString.Builder()
    private val codeStyle = SpanStyle(color = code,
        fontFamily = FontFamily.Monospace, fontSize = .91.em)
    private val urlStyle = SpanStyle(color = accent, textDecoration = TextDecoration.Underline)
    // 限制畸形嵌套的向前扫描量；预算用尽只保留剩余正文，不丢字。
    private var budget = source.length * 10 + 1024
    private var spans = 0

    private fun closing(open: Int, end: Int, left: Char, right: Char): Int {
        var depth = 1
        var p = open + 1
        while (p < end && budget-- > 0) {
            when (source[p]) {
                '\n', '\r' -> return -1
                '\\' -> p++
                left -> depth++
                right -> if (--depth == 0) return p
            }
            p++
        }
        return -1
    }

    private fun link(open: Int, end: Int): InlineLink? {
        val close = closing(open, end, '[', ']')
        if (close < 0) return null
        val after = close + 1
        if (after < end && source[after] == '(') {
            val finish = closing(after, end, '(', ')')
            if (finish < 0) return null
            val target = linkDestination(source.substring(after + 1, finish))
            return InlineLink(open + 1, close, target, finish + 1)
        }
        if (refs.isEmpty()) return null
        val finish = if (after < end && source[after] == '[') closing(after, end, '[', ']') else close
        if (finish < 0) return null
        val name = if (finish > after + 1) source.substring(after + 1, finish) else source.substring(open + 1, close)
        val target = refs[name.trim().lowercase()] ?: return null
        return InlineLink(open + 1, close, target, finish + 1)
    }

    private fun addTarget(target: String, start: Int) {
        if (start == out.length || target.isBlank()) return
        if (webAddress(target)) {
            out.addStyle(urlStyle, start, out.length)
            out.addLink(LinkAnnotation.Url(target, linkInteractionListener = listener), start, out.length)
        } else if (listener != null && (target in fileTargets || localFile.containsMatchIn(target) || relativeFile.matches(target))) {
            // 打开电脑明确列出的本会话文件。没有对应标识时只能复制路径。
            out.addStyle(SpanStyle(color = accent, fontWeight = FontWeight.Medium), start, out.length)
            out.addLink(LinkAnnotation.Clickable(target, linkInteractionListener = listener), start, out.length)
        }
    }

    private fun markerEnd(start: Int, end: Int, marker: String): Int {
        var p = start
        while (p + marker.length <= end && budget-- > 0) {
            if (marker[0] != '`') {
                if (source[p] == '\n') return -1
                if (source[p] == '\\') { p += 2; continue }
                if (source[p] == '`') {
                    val finish = markerEnd(p + 1, end, "`")
                    if (finish > p) { p = finish + 1; continue }
                }
            }
            if (source.startsWith(marker, p) && p > start &&
                (marker[0] == '`' || !source[p-1].isWhitespace())) return p
            p++
        }
        return -1
    }

    private fun parse(start: Int, end: Int, depth: Int, allowLink: Boolean) {
        if (depth > 6) { out.append(source, start, end); return }
        var pos = start
        var plain = pos
        fun flush() { if (pos > plain) out.append(source, plain, pos) }
        while (pos < end && budget > 0 && spans < 2048) {
            val c = source[pos]
            val next = if (pos + 1 < end) source[pos + 1] else '\u0000'
            if (c == '\\' && next in markdownEscapes) {
                flush()
                out.append(next)
                pos += 2
                plain = pos
                continue
            }
            if (allowLink && (c == '[' || c == '!' && next == '[')) {
                val link = link(if (c == '[') pos else pos + 1, end)
                if (link != null) {
                    flush()
                    spans++
                    val mark = out.length
                    if (link.labelEnd == link.labelStart) out.append(if (c == '!') "图片" else link.target)
                    else parse(link.labelStart, link.labelEnd, depth + 1, false)
                    addTarget(link.target, mark)
                    pos = link.next
                    plain = pos
                    continue
                }
            }
            if (allowLink && (c == 'h' || c == 'H')) {
                val target = plainUrlAt(source, pos, end)
                if (target != null) {
                    flush()
                    spans++
                    val mark = out.length
                    out.append(target)
                    addTarget(target, mark)
                    pos += target.length
                    plain = pos
                    continue
                }
            }
            if (allowLink && c == '<' && source.startsWith("http", pos + 1, ignoreCase = true)) {
                val finish = closing(pos, end, '<', '>')
                if (finish > pos) {
                    val target = source.substring(pos + 1, finish)
                    if (webAddress(target)) {
                        flush()
                        spans++
                        val mark = out.length
                        out.append(target)
                        addTarget(target, mark)
                        pos = finish + 1
                        plain = pos
                        continue
                    }
                }
            }
            if (c != '`' && c != '*' && c != '_' && c != '~') { pos++; continue }
            if (c == '_' && pos > start && source[pos - 1].isLetterOrDigit()) { pos++; continue }
            var len = if (next == c) 2 else 1
            if (c == '`') while (pos + len < end && source[pos + len] == c) len++
            val from = pos + len
            if (from >= end || c != '`' && (source[from].isWhitespace() || c == '~' && len != 2)) {
                pos = from
                continue
            }
            val finish = markerEnd(from, end, source.substring(pos, from))
            if (finish < 0) { pos = from; continue }
            flush()
            spans++
            val mark = out.length
            if (c == '`') out.append(source, from, finish)
            else parse(from, finish, depth + 1, allowLink)
            val style = when {
                c == '`' -> codeStyle
                c == '~' -> SpanStyle(textDecoration = TextDecoration.LineThrough)
                len == 2 -> SpanStyle(fontWeight = FontWeight.SemiBold)
                else -> SpanStyle(fontStyle = FontStyle.Italic)
            }
            if (mark < out.length) out.addStyle(style, mark, out.length)
            pos = finish + len
            plain = pos
        }
        if (plain < end) out.append(source, plain, end)
    }

    fun render(): AnnotatedString {
        parse(0, source.length, 0, true)
        return out.toAnnotatedString()
    }
}

internal fun inlineText(text: String, accent: Color, code: Color, refs: Map<String, String> = emptyMap(),
                        listener: LinkInteractionListener? = null, fileTargets: Set<String> = emptySet()): AnnotatedString {
    if (text.length > 140_000 || text.none { it in "hH[*`_\\<~" }) return AnnotatedString(text)
    return InlineReader(text, accent, code, refs, listener, fileTargets).render()
}
