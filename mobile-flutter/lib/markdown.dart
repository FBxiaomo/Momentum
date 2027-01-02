import 'dart:collection';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'design.dart';

// 只做本机排版，不加载远程图片或执行回复里的链接。
typedef Part = ({String? language, String text});

List<Part> messageParts(String text) {
  if (!text.contains('```') && !text.contains('~~~')) {
    return [(language: null, text: text)];
  }
  final parts = <Part>[];
  final lines = <String>[];
  final fence = RegExp(r'^ {0,3}(`{3,}|~{3,})(.*)$');
  String? lang;
  var marker = '';
  void flush() {
    if (lines.isNotEmpty || lang != null) {
      final value = lines.join('\n');
      if (lang != null || value.trim().isNotEmpty) {
        parts.add((
          language: lang,
          text: lang == null ? value.trimRight() : value,
        ));
      }
    }
    lines.clear();
  }

  for (final line in text.split('\n')) {
    final match = fence.firstMatch(line);
    if (match != null && lang == null) {
      flush();
      marker = match[1]!;
      lang = match[2]!.trim().split(RegExp(r'\s+')).first;
    } else if (match != null &&
        match[1]!.startsWith(marker) &&
        match[2]!.trim().isEmpty) {
      flush();
      lang = null;
    } else if (lang != null || lines.isNotEmpty || line.isNotEmpty) {
      lines.add(line);
    }
  }
  flush();
  return parts;
}

class AnswerText extends StatefulWidget {
  final String text;
  const AnswerText(this.text, {super.key});
  @override
  State<AnswerText> createState() => _AnswerText();
}

typedef _ProseCacheKey = ({
  String text,
  Color primary,
  Color primaryContainer,
  Color onSurface,
  String? fontFamily,
});

class _AnswerText extends State<AnswerText> {
  late List<Part> parts = messageParts(widget.text);
  static final tokens = RegExp(
    r'^#{1,4} [^\n]+|^[-*] |\*\*[^*\n]{1,512}\*\*|`[^`\n]{1,256}`',
    multiLine: true,
  );
  // 轻量有界 LRU：缓存键包含文本与全部影响 Span 输出的样式属性，防止主题切换后串色。
  static const _maxCache = 200;
  static const _maxCachedTextLength = 16384;
  static final _proseCache = LinkedHashMap<_ProseCacheKey, TextSpan?>();

  static TextSpan? _cachedProseSpan(
    String text, {
    required Color primary,
    required Color primaryContainer,
    required Color onSurface,
    required String? fontFamily,
  }) {
    final key = (
      text: text,
      primary: primary,
      primaryContainer: primaryContainer,
      onSurface: onSurface,
      fontFamily: fontFamily,
    );
    if (_proseCache.containsKey(key)) {
      final hit = _proseCache.remove(key);
      _proseCache[key] = hit;
      return hit;
    }
    final parsed = _parseProse(text, primary, primaryContainer);
    if (text.length <= _maxCachedTextLength) {
      if (_proseCache.length >= _maxCache) {
        _proseCache.remove(_proseCache.keys.first);
      }
      _proseCache[key] = parsed;
    }
    return parsed;
  }

  static TextSpan? _parseProse(
    String text,
    Color primary,
    Color primaryContainer,
  ) {
    final iterator = tokens.allMatches(text).iterator;
    if (!iterator.moveNext()) return null;
    final spans = <TextSpan>[];
    var at = 0;
    do {
      final match = iterator.current;
      if (match.start > at) {
        spans.add(TextSpan(text: text.substring(at, match.start)));
      }
      final token = match[0]!;
      if (token.startsWith('#')) {
        spans.add(
          TextSpan(
            text: token.substring(token.indexOf(' ') + 1),
            style: TextStyle(
              fontSize: token.startsWith('###') ? 17 : 19,
              fontWeight: FontWeight.w700,
            ),
          ),
        );
      } else if (token.startsWith('**')) {
        spans.add(
          TextSpan(
            text: token.substring(2, token.length - 2),
            style: const TextStyle(fontWeight: FontWeight.w700),
          ),
        );
      } else if (token.startsWith('`')) {
        spans.add(
          TextSpan(
            text: token.substring(1, token.length - 1),
            style: TextStyle(
              fontFamily: 'monospace',
              fontSize: 14,
              backgroundColor: primaryContainer,
            ),
          ),
        );
      } else {
        spans.add(
          TextSpan(
            text: '•  ',
            style: TextStyle(color: primary),
          ),
        );
      }
      at = match.end;
    } while (iterator.moveNext());
    if (at < text.length) spans.add(TextSpan(text: text.substring(at)));
    return TextSpan(children: spans);
  }

  @override
  void didUpdateWidget(AnswerText old) {
    super.didUpdateWidget(old);
    if (widget.text != old.text) parts = messageParts(widget.text);
  }

  Widget prose(BuildContext ctx, String text) {
    final c = ctx.c;
    final style = TextStyle(fontSize: 16, height: 1.6, color: c.onSurface);
    final span = _cachedProseSpan(
      text,
      primary: c.primary,
      primaryContainer: c.primaryContainer,
      onSurface: c.onSurface,
      fontFamily: DefaultTextStyle.of(ctx).style.fontFamily,
    );
    if (span == null) return SelectableText(text, style: style);
    return SelectableText.rich(span, style: style);
  }

  Widget code(BuildContext ctx, Part part) {
    final c = ctx.c;
    final lang = part.language!;
    return card(
      c.surfaceContainerHighest,
      16,
      Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(left: 14, right: 5),
            child: Row(
              children: [
                Expanded(
                  child: label(
                    lang.isEmpty ? '代码' : lang,
                    size: 12,
                    color: c.onSurfaceVariant,
                    weight: 600,
                  ),
                ),
                TextButton(
                  onPressed: part.text.isEmpty
                      ? null
                      : () async {
                          final messenger = ScaffoldMessenger.maybeOf(ctx);
                          final ok = await Clipboard.setData(
                            ClipboardData(text: part.text),
                          ).then((_) => true, onError: (Object _) => false);
                          if (!ctx.mounted ||
                              messenger == null ||
                              !messenger.mounted)
                            return;
                          messenger
                            ..hideCurrentSnackBar()
                            ..showSnackBar(
                              SnackBar(
                                content: Text(ok ? '已复制代码' : '无法复制，请长按选择文本'),
                                duration: const Duration(seconds: 2),
                              ),
                            );
                        },
                  child: const Text('复制代码'),
                ),
              ],
            ),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.fromLTRB(14, 0, 14, 14),
            child: SelectableText(
              part.text,
              style: TextStyle(
                fontFamily: 'monospace',
                fontSize: 13,
                height: 1.55,
                color: c.onSurface,
              ),
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (parts.length == 1 && parts.single.language == null) {
      return prose(context, parts.single.text);
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (int i = 0; i < parts.length; ++i) ...[
          if (i != 0) const SizedBox(height: 12),
          if (parts[i].language == null)
            prose(context, parts[i].text)
          else
            code(context, parts[i]),
        ],
      ],
    );
  }
}
