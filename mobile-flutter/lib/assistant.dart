import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import 'chat.dart' show Bubble, followBottomDistance, showJumpButton;
import 'design.dart';
import 'dock.dart';
import 'editor.dart';
import 'panels.dart';
import 'phone.dart';

class Assistant extends StatefulWidget {
  final Phone phone;
  final VoidCallback connect;
  const Assistant(this.phone, this.connect, {super.key});
  @override
  State<Assistant> createState() => _Assistant();
}

class _Assistant extends State<Assistant> {
  final reader = ScrollController();
  final opacity = ValueNotifier<double>(1);
  bool reading = false;
  bool jumpVisible = false;
  @override
  void initState() {
    super.initState();
    reader.addListener(moved);
  }

  void moved() {
    if (!reader.hasClients) return;
    final offset = reader.offset;
    opacity.value = (1 - offset / 98).clamp(0.0, 1.0);
    final nextReading =
        reading && offset > followBottomDistance ||
        !reading &&
            reader.position.isScrollingNotifier.value &&
            offset > 36;
    final nextJump = nextReading
        ? showJumpButton(
            visible: jumpVisible,
            offset: offset,
            viewport: reader.position.viewportDimension,
          )
        : false;
    if (nextReading != reading || nextJump != jumpVisible)
      setState(() {
        reading = nextReading;
        jumpVisible = nextJump;
      });
  }

  @override
  void dispose() {
    reader.dispose();
    opacity.dispose();
    super.dispose();
  }

  void bottom() {
    if (reader.hasClients) reader.jumpTo(0);
    if (mounted)
      setState(() {
        reading = false;
        jumpVisible = false;
      });
  }

  Future<void> options() async {
    final p = widget.phone;
    final access = p.access;
    final action = await panel<String>(
      context,
      'Mlin 对话',
      (ctx) => Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          line(ctx, 'refresh', '同步对话', () => Navigator.pop(ctx, 'sync')),
          if (p.assistant.yes('granted'))
            line(
              ctx,
              'close',
              '撤销本机授权',
              () => Navigator.pop(ctx, 'revoke'),
              danger: true,
            ),
        ],
      ),
    );
    if (!mounted) return;
    if (p.access != access) return;
    if (action == 'sync') {
      await p.call('mlinSync');
      return;
    }
    if (action == 'revoke' &&
        await confirm(
          context,
          '撤销 Mlin 授权？',
          '本机的 Mlin 消息会清空，项目配对不受影响。',
          '撤销',
        ) &&
        p.access == access) {
      await p.call('mlinRevoke', {'access': access});
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.phone;
    final a = p.assistant;
    final c = context.c;
    final allowed = p.connected && a.yes('granted');
    final rows = a.rows('messages');
    final working = a.yes('working'), code = a.str('code');
    final compact =
        MediaQuery.sizeOf(context).height -
            MediaQuery.viewInsetsOf(context).bottom <
        330;
    final floatingBottom = 68.0 + dockClearance(context);
    return Column(
      children: [
        if (!compact)
          Header(
            'Mlin',
            'desktop',
            widget.connect,
            'more',
            p.connected ? options : widget.connect,
          ),
        if (a.str('notice').isNotEmpty) StatusNote(a.str('notice')),
        if (!allowed)
          Expanded(
            child: LayoutBuilder(
              builder: (ctx, size) => SingleChildScrollView(
                padding: const EdgeInsets.symmetric(horizontal: 26),
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: size.maxHeight),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      const Glyph('mascot', 89),
                      const SizedBox(height: 15),
                      label(
                        !p.connected
                            ? '先连接你的电脑'
                            : code.isNotEmpty
                            ? '在电脑上确认'
                            : '和 Mlin 聊聊',
                        size: 23,
                        weight: 650,
                      ),
                      const SizedBox(height: 12),
                      if (code.isNotEmpty)
                        Semantics(
                          label: 'Mlin 核对码 $code',
                          excludeSemantics: true,
                          child: Text(
                            code,
                            style: TextStyle(
                              color: c.primary,
                              fontSize: 27,
                              fontWeight: FontWeight.w700,
                              letterSpacing: 5,
                            ),
                          ),
                        ),
                      label(
                        !p.connected
                            ? '连接电脑后，再单独开启 Mlin 对话。'
                            : code.isNotEmpty
                            ? '核对两端显示的代码。一致后在电脑上允许这台手机访问。'
                            : '授权后，你可以在这里向 Mlin 提问。项目会话和 Mlin 对话分别管理。',
                        size: 15,
                        color: c.onSurfaceVariant,
                        lines: 5,
                        align: TextAlign.center,
                        height: 24,
                      ),
                      const SizedBox(height: 25),
                      if (!p.connected)
                        primary(ctx, '设备管理', widget.connect, icon: 'desktop')
                      else if (working)
                        const CircularProgressIndicator()
                      else
                        primary(
                          ctx,
                          a['consent'] == null ? '刷新授权状态' : '请求电脑授权',
                          () => p.call('mlinAllow'),
                          icon: 'cat',
                        ),
                      const SizedBox(height: 22),
                    ],
                  ),
                ),
              ),
            ),
          )
        else ...[
          Expanded(
            child: Stack(
              fit: StackFit.expand,
              children: [
                if (rows.isEmpty && !working)
                  Center(child: label('今天想聊点什么？', size: 21, weight: 600)),
                Align(
                  alignment: Alignment.topCenter,
                  child: ListView.builder(
                    shrinkWrap: rows.length <= 8,
                    reverse: true,
                    controller: reader,
                    padding: EdgeInsets.fromLTRB(
                      18,
                      compact ? 4 : 71,
                      18,
                      14 + floatingBottom,
                    ),
                    itemCount: rows.length + (working ? 1 : 0),
                    itemBuilder: (ctx, i) {
                      if (working && i == 0)
                        return const Padding(
                          padding: EdgeInsets.only(top: 12),
                          child: TypingBubble(),
                        );
                      final row = rows[rows.length - 1 - i + (working ? 1 : 0)];
                      return Bubble(
                        row.str('text'),
                        row.yes('user'),
                        replyBubble: true,
                        key: ValueKey('${row.str("turn")}/${row.yes("user")}'),
                      );
                    },
                  ),
                ),
                if (!compact)
                  Positioned(
                    left: 0,
                    right: 0,
                    top: 0,
                    child: IgnorePointer(
                      child: ValueListenableBuilder<double>(
                        valueListenable: opacity,
                        builder: (ctx, v, child) =>
                            Opacity(opacity: v, child: child),
                        child: Container(
                          height: 79,
                          alignment: Alignment.topCenter,
                          decoration: BoxDecoration(
                            gradient: LinearGradient(
                              begin: Alignment.topCenter,
                              end: Alignment.bottomCenter,
                              colors: [
                                Theme.of(context).scaffoldBackgroundColor,
                                Theme.of(context).scaffoldBackgroundColor
                                    .withValues(alpha: 0),
                              ],
                            ),
                          ),
                          child: const Glyph('mascot', 67),
                        ),
                      ),
                    ),
                  ),
                if (reading && jumpVisible)
                  Positioned(
                    right: 16,
                    bottom: 8 + floatingBottom,
                    child: Frost(
                      24,
                      blur: 16,
                      action('arrow', '回到底部', bottom, color: c.primary),
                    ),
                  ),
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 0,
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (a.yes('uncertain'))
                        TextButton(
                          onPressed: () => p.call('mlinSync'),
                          child: const Text('同步后核对回复'),
                        ),
                      Composer(p, bottom, mlin: true),
                      SizedBox(height: dockClearance(context)),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
      ],
    );
  }
}

/// Mlin 待回复气泡：三点依次起伏，表示正在回复。
class TypingBubble extends StatefulWidget {
  const TypingBubble({super.key});
  @override
  State<TypingBubble> createState() => _TypingBubbleState();
}

class _TypingBubbleState extends State<TypingBubble>
    with SingleTickerProviderStateMixin {
  late final controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1150),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (context.reduced) {
      controller.stop();
    } else if (!controller.isAnimating) {
      controller.repeat();
    }
  }

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.c;
    final reduce = context.reduced;
    return Semantics(
      liveRegion: true,
      label: 'Mlin 正在回复',
      child: Align(
        alignment: Alignment.centerLeft,
        child: ExcludeSemantics(
          child: Frost(
            21,
            SizedBox(
              height: 42,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: AnimatedBuilder(
                  animation: controller,
                  builder: (ctx, _) => Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      for (int i = 0; i < 3; i++)
                        Padding(
                          padding: EdgeInsets.only(left: i == 0 ? 0 : 6),
                          child: Transform.translate(
                            offset: Offset(
                              0,
                              -4 * _bounce(controller.value, i, reduce),
                            ),
                            child: Opacity(
                              opacity: 0.4 + 0.6 * _bounce(controller.value, i, reduce),
                              child: DecoratedBox(
                                decoration: BoxDecoration(
                                  color: c.primary,
                                  shape: BoxShape.circle,
                                ),
                                child: const SizedBox.square(dimension: 7),
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  double _bounce(double t, int index, bool reduce) {
    if (reduce) return 0.5;
    final phase = (t - index * 0.16) % 1.0;
    return math.sin(phase * math.pi).clamp(0.0, 1.0).toDouble();
  }
}
