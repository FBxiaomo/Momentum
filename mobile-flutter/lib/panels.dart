import 'package:material_ui/material_ui.dart';

import 'design.dart';

Widget line(
  BuildContext context,
  String icon,
  String title,
  VoidCallback? onTap, {
  String? subtitle,
  Widget? trailing,
  bool danger = false,
  Color? iconColor,
}) {
  final c = context.c;
  final row = ConstrainedBox(
    constraints: const BoxConstraints(minHeight: 58),
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
      child: Row(
        children: [
          Glyph(icon, 20, iconColor ?? (danger ? c.error : c.primary)),
          const SizedBox(width: 13),
          Expanded(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                label(
                  title,
                  size: 15,
                  weight: 550,
                  color: danger ? c.error : c.onSurface,
                  lines: 2,
                ),
                if (subtitle != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 3),
                    child: label(
                      subtitle,
                      size: 12,
                      color: c.onSurfaceVariant,
                      lines: 3,
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: 6),
          if (trailing != null)
            trailing
          else if (onTap != null)
            Glyph('next', 16, c.outline),
        ],
      ),
    ),
  );
  return onTap == null ? row : Tap(onTap, row);
}

Widget primary(
  BuildContext context,
  String text,
  VoidCallback? onTap, {
  String? icon,
}) => SizedBox(
  width: double.infinity,
  height: 52,
  child: FilledButton(
    onPressed: onTap,
    child: Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        if (icon != null) ...[
          Glyph(icon, 20, context.c.onPrimary),
          const SizedBox(width: 8),
        ],
        Flexible(child: label(text, size: 16, weight: 600)),
      ],
    ),
  ),
);

Widget section(BuildContext context, String title) => Padding(
  padding: const EdgeInsets.fromLTRB(4, 21, 4, 9),
  child: label(title, size: 13, color: context.c.onSurfaceVariant, weight: 550),
);

Future<bool> confirm(
  BuildContext context,
  String title,
  String message,
  String yes,
) async =>
    (await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: Text(message),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('取消'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(yes, style: TextStyle(color: ctx.c.error)),
          ),
        ],
      ),
    )) ??
    false;

Future<T?> panel<T>(BuildContext context, String title, WidgetBuilder child) {
  FocusManager.instance.primaryFocus?.unfocus();
  return showModalBottomSheet<T>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: context.c.surface,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      top: false,
      child: Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(ctx).bottom),
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(ctx).height * .82,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.only(left: 21, right: 8),
                child: Row(
                  children: [
                    Expanded(child: label(title, size: 19, weight: 650)),
                    action('close', '关闭', () => Navigator.pop(ctx), size: 19),
                  ],
                ),
              ),
              Flexible(child: child(ctx)),
              const SizedBox(height: 12),
            ],
          ),
        ),
      ),
    ),
  );
}

String readableTime(int stamp) {
  if (stamp <= 0) return '';
  final d = DateTime.fromMillisecondsSinceEpoch(stamp);
  final now = DateTime.now();
  final days = DateUtils.dateOnly(now).difference(DateUtils.dateOnly(d)).inDays;
  if (days == 0)
    return '${d.hour.toString().padLeft(2, "0")}:${d.minute.toString().padLeft(2, "0")}';
  if (days == 1) return '昨天';
  return '${d.month}月${d.day}日';
}

class StatusNote extends StatelessWidget {
  final String text;
  final bool danger;
  final VoidCallback? close;
  const StatusNote(this.text, {this.danger = false, this.close, super.key});
  @override
  Widget build(BuildContext context) {
    final c = context.c;
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 5, 14, 4),
      child: card(
        danger ? c.error.withValues(alpha: .08) : c.primaryContainer,
        16,
        Padding(
          padding: EdgeInsets.fromLTRB(
            14,
            close == null ? 10 : 1,
            close == null ? 14 : 0,
            close == null ? 10 : 1,
          ),
          child: Row(
            children: [
              Expanded(
                child: Semantics(
                  liveRegion: true,
                  child: label(
                    text,
                    size: 13,
                    color: danger ? c.error : c.onPrimaryContainer,
                    lines: 4,
                  ),
                ),
              ),
              if (close != null)
                action(
                  'close',
                  '关闭提示',
                  close!,
                  size: 15,
                  color: c.onSurfaceVariant,
                ),
            ],
          ),
        ),
      ),
    );
  }
}
