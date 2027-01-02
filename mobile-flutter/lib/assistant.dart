import 'package:material_ui/material_ui.dart';

import 'chat.dart' show Bubble;
import 'design.dart';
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
  @override
  void initState() {
    super.initState();
    reader.addListener(moved);
  }

  void moved() {
    opacity.value = (1 - reader.offset / 98).clamp(0.0, 1.0);
    if (reader.position.isScrollingNotifier.value &&
        reader.offset > 36 &&
        !reading)
      setState(() => reading = true);
  }

  @override
  void dispose() {
    reader.dispose();
    opacity.dispose();
    super.dispose();
  }

  void bottom() {
    if (reader.hasClients) reader.jumpTo(0);
    if (mounted) setState(() => reading = false);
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
                    padding: EdgeInsets.fromLTRB(18, compact ? 4 : 71, 18, 14),
                    itemCount: rows.length + (working ? 1 : 0),
                    itemBuilder: (ctx, i) {
                      if (working && i == 0)
                        return Padding(
                          padding: const EdgeInsets.only(top: 12),
                          child: label(
                            'Mlin 正在回复…',
                            size: 14,
                            color: c.onSurfaceVariant,
                          ),
                        );
                      final row = rows[rows.length - 1 - i + (working ? 1 : 0)];
                      return Bubble(
                        row.str('text'),
                        row.yes('user'),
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
                if (reading)
                  Positioned(
                    right: 16,
                    bottom: 8,
                    child: card(
                      c.surface,
                      24,
                      action('arrow', '回到底部', bottom, color: c.primary),
                      lift: 4,
                    ),
                  ),
              ],
            ),
          ),
          if (a.yes('uncertain'))
            TextButton(
              onPressed: () => p.call('mlinSync'),
              child: const Text('同步后核对回复'),
            ),
          Composer(p, bottom, mlin: true),
        ],
      ],
    );
  }
}
