import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'phone.dart';
import 'dock.dart';
import 'panels.dart';
import 'workspace.dart';
import 'design.dart';
import 'editor.dart';
import 'markdown.dart';

class Chat extends StatefulWidget {
  final Phone phone;
  final VoidCallback back;
  final ChooseProject projects;
  const Chat(this.phone, this.back, this.projects, {super.key});
  @override
  State<Chat> createState() => _Chat();
}

class _Chat extends State<Chat> {
  final reader = ScrollController();
  Phone get phone => widget.phone;
  List<Fields>? frozen;
  Fields? frozenLive;
  bool jumping = false;
  bool jumpVisible = false;
  bool get paused => frozen != null;
  bool get stale => phone.chat?.str('unavailable').isNotEmpty == true;
  @override
  void initState() {
    super.initState();
    reader.addListener(checkAnchor);
  }

  @override
  void dispose() {
    reader.dispose();
    super.dispose();
  }

  @override
  void didUpdateWidget(Chat old) {
    super.didUpdateWidget(old);
    if (stale || phone.chat == null) {
      frozen = null;
      frozenLive = null;
      jumpVisible = false;
    }
    if (paused) frozen = mergeReadingWindow(frozen!, phone.history);
  }

  void checkAnchor() {
    if (jumping || !reader.hasClients) return;
    final offset = reader.offset;
    final viewport = reader.position.viewportDimension;
    if (!paused) {
      if (reader.position.isScrollingNotifier.value && offset > 32) {
        setState(() {
          frozen = phone.history;
          frozenLive = phone.reply.value;
          jumpVisible = showJumpButton(
            visible: false,
            offset: offset,
            viewport: viewport,
          );
        });
      }
      return;
    }
    // 手动滑回底部附近时恢复跟随，不再停留在阅读态。
    if (offset <= followBottomDistance) {
      setState(() {
        frozen = null;
        frozenLive = null;
        jumpVisible = false;
      });
      return;
    }
    final next = showJumpButton(
      visible: jumpVisible,
      offset: offset,
      viewport: viewport,
    );
    if (next != jumpVisible) setState(() => jumpVisible = next);
  }

  Future<void> resume({bool force = false}) async {
    if (jumping || !reader.hasClients) return;
    jumping = true;
    if (force || context.reduced) {
      reader.jumpTo(0);
    } else {
      await reader.animateTo(
        0,
        duration: const Duration(milliseconds: 340),
        curve: Curves.easeOutCubic,
      );
    }
    if (!mounted) return;
    jumping = false;
    if (reader.hasClients && reader.offset > 32) return;
    setState(() {
      frozen = null;
      frozenLive = null;
      jumpVisible = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = phone.chat;
    if (s == null) return const SizedBox.shrink();
    final c = context.c;
    final question = s.obj('question');
    final m = MediaQuery.of(context);
    final compact =
        m.size.height - m.viewInsets.bottom - m.padding.vertical < 365;
    // 悬浮输入区（默认 68）+ 悬浮 Dock 让出的底部空间。
    final floatingBottom = 68.0 + dockClearance(context);
    final owner = phone.owner;
    return Column(
      children: [
        if (!compact)
          Header(
            s.str('name'),
            'back',
            widget.back,
            'more',
            () => openStats(context, phone),
            sub: s.str('projectName') + (s.yes('running') ? ' · 执行中' : ''),
            onTitle: () => widget.projects(),
          ),
        if (!phone.connected && !compact) Offline(phone),
        if (s.yes('loading')) const LinearProgressIndicator(minHeight: 2),
        if (s.yes('unconfirmed') && !compact)
          line(
            context,
            'refresh',
            '发送未确认，请先核对会话记录',
            null,
            trailing: TextButton(
              onPressed: () => phone.session('acknowledge'),
              child: const Text('已核对'),
            ),
          ),
        Expanded(
          child: Stack(
            fit: StackFit.expand,
            children: [
              if (stale)
                Center(
                  child: Padding(
                    padding: const EdgeInsets.all(20),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        label(
                          s.str('unavailable'),
                          color: c.onSurfaceVariant,
                          lines: 4,
                          align: TextAlign.center,
                        ),
                        TextButton(
                          onPressed: () => phone.session('sessionRetry'),
                          child: const Text('重试'),
                        ),
                      ],
                    ),
                  ),
                )
              else
                Builder(
                  builder: (ctx) {
                    final history = frozen ?? phone.history;
                    final older =
                        s.yes('more') || s.str('pageError').isNotEmpty;
                    bool hasTailFor(Fields live) {
                      final tail = live.str('text');
                      final activity = live.obj('activity');
                      final writing =
                          (paused ? tail.isNotEmpty : s.yes('running')) ||
                          activity.isNotEmpty;
                      final showReply =
                          tail.isNotEmpty &&
                          (history.isEmpty ||
                              history.last.str('text') != tail ||
                              history.last.yes('user'));
                      return showReply || writing;
                    }

                    Widget buildLiveTail(Fields live) {
                      final tail = live.str('text');
                      final activity = live.obj('activity');
                      final writing =
                          (paused ? tail.isNotEmpty : s.yes('running')) ||
                          activity.isNotEmpty;
                      final showReply =
                          tail.isNotEmpty &&
                          (history.isEmpty ||
                              history.last.str('text') != tail ||
                              history.last.yes('user'));
                      if (!showReply && !writing) return const SizedBox.shrink();
                      return Column(
                        key: const ValueKey('live'),
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          if (showReply) Bubble(tail, false),
                          if (activity.isNotEmpty)
                            Steps(activity)
                          else if (!showReply)
                            Padding(
                              padding: const EdgeInsets.only(top: 15),
                              child: label(
                                phone.connected ? '正在等待电脑回复…' : '正在恢复连接…',
                                size: 14,
                                color: c.onSurfaceVariant,
                              ),
                            ),
                        ],
                      );
                    }

                    return Stack(
                      fit: StackFit.expand,
                      children: [
                        if (history.isEmpty && !s.yes('loading') && !paused)
                          IgnorePointer(
                            child: ValueListenableBuilder<Fields>(
                              valueListenable: phone.reply,
                              builder: (ctx, latest, _) {
                                if (hasTailFor(latest)) {
                                  return const SizedBox.shrink();
                                }
                                return Center(
                                  child: Column(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Glyph('chat', 42, c.primary),
                                      const SizedBox(height: 14),
                                      label('开始这段会话', size: 19, weight: 650),
                                      const SizedBox(height: 6),
                                      label(
                                        '消息将交给电脑端 Momentum 处理',
                                        color: c.onSurfaceVariant,
                                        size: 13,
                                      ),
                                    ],
                                  ),
                                );
                              },
                            ),
                          ),
                        Align(
                          alignment: Alignment.topCenter,
                          child: ListView.builder(
                            shrinkWrap: history.length <= 8,
                            controller: reader,
                            reverse: true,
                            padding: EdgeInsets.fromLTRB(
                              18,
                              4,
                              18,
                              12 + floatingBottom,
                            ),
                            // 固定保留 index == 0 作为实时槽位，避免流式气泡显隐时历史项索引偏移或整表重建。
                            itemCount: history.length + 1 + (older ? 1 : 0),
                            itemBuilder: (ctx, index) {
                              if (index == 0) {
                                if (paused) {
                                  return buildLiveTail(frozenLive ?? const {});
                                }
                                return ValueListenableBuilder<Fields>(
                                  valueListenable: phone.reply,
                                  builder: (ctx, latest, _) =>
                                      buildLiveTail(latest),
                                );
                              }
                              final n = history.length - index;
                              if (n < 0) {
                                return TextButton(
                                  onPressed: s.yes('earlier')
                                      ? null
                                      : () => phone.session('older'),
                                  child: Text(
                                    s.yes('earlier')
                                        ? '正在载入…'
                                        : s.str('pageError').isEmpty
                                        ? '加载更早的消息'
                                        : '重试加载历史',
                                  ),
                                );
                              }
                              final item = history[n],
                                  files = item.rows('files'),
                                  progress = item.obj('execution');
                              final names =
                                  (item['attachments'] as List<Object?>?)
                                      ?.whereType<String>()
                                      .toList() ??
                                  const <String>[];
                              return Column(
                                key: ValueKey('history/${item.str("id")}/$n'),
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  if (item.str('text').isNotEmpty)
                                    Bubble(item.str('text'), item.yes('user')),
                                  for (final f in files)
                                    line(ctx, 'doc', f.str('name'), () async {
                                      if (!await confirm(
                                        ctx,
                                        '保存文件？',
                                        '将「${f.str("name")}」保存到手机下载目录。',
                                        '保存',
                                      ))
                                        return;
                                      if (!mounted || owner != phone.owner)
                                        return;
                                      final result = await phone.session(
                                        'saveFile',
                                        {'file': f.str('id')},
                                      );
                                      if (result is String)
                                        phone.warn('已保存 $result');
                                    }, trailing: Glyph('arrow', 17, c.primary)),
                                  for (final name in names.where(
                                    (v) =>
                                        !files.any((f) => f.str('name') == v),
                                  ))
                                    line(ctx, 'doc', name, null),
                                  if (progress.isNotEmpty) Steps(progress),
                                ],
                              );
                            },
                          ),
                        ),
                        if (paused && jumpVisible)
                          Positioned(
                            bottom: 11 + floatingBottom,
                            right: 1,
                            child: Tap(
                              resume,
                              Frost(
                                24,
                                blur: 16,
                                SizedBox(
                                  height: 48,
                                  child: Padding(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 14,
                                    ),
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Glyph('arrow', 16, c.primary),
                                        const SizedBox(width: 5),
                                        ValueListenableBuilder<Fields>(
                                          valueListenable: phone.reply,
                                          builder: (ctx, latest, _) => label(
                                            frozenLive != latest ||
                                                    !identical(
                                                      phone.history,
                                                      frozen,
                                                    )
                                                ? '新回复 · 回到底部'
                                                : '回到底部',
                                            size: 12,
                                            color: c.primary,
                                            weight: 600,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                      ],
                    );
                  },
                ),
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (s.str('notice').isNotEmpty && !compact)
                      StatusNote(
                        s.str('notice'),
                        danger: s.yes('noticeError'),
                        close: () => phone.call('dismissNotice'),
                      ),
                    if (question.isNotEmpty && phone.connected && !stale)
                      QuestionBox(
                        phone,
                        question,
                        key: ValueKey(question.str('request')),
                      )
                    else
                      Composer(phone, () => resume(force: true)),
                    SizedBox(height: dockClearance(context)),
                  ],
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

// 与电脑端回底气泡一致：离开底部超过半屏才显示，回到 80px 内收起，中间区间保持原状态。
const double jumpHideDistance = 80;
const double followBottomDistance = 24;

bool showJumpButton({
  required bool visible,
  required double offset,
  required double viewport,
}) {
  if (!(viewport > 0)) return false;
  if (offset > viewport / 2) return true;
  if (offset <= jumpHideDistance) return false;
  return visible;
}

// 新一页只应加在已冻结历史的前面，最新回复等用户回到底部时再替换。
List<Fields> mergeReadingWindow(List<Fields> frozen, List<Fields> incoming) {
  if (frozen.isEmpty || incoming.isEmpty || identical(frozen, incoming))
    return frozen;
  final first = frozen.first.str('id');
  if (first.isEmpty) return frozen;
  final i = incoming.indexWhere((row) => row.str('id') == first);
  return i > 0 ? [...incoming.take(i), ...frozen] : frozen;
}

class Bubble extends StatelessWidget {
  final String text;
  final bool mine;
  final bool replyBubble;
  const Bubble(this.text, this.mine, {this.replyBubble = false, super.key});
  @override
  Widget build(BuildContext context) {
    final c = context.c;
    return Padding(
      padding: const EdgeInsets.only(top: 15),
      child: Align(
        alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
        child: mine
            ? ConstrainedBox(
                constraints: BoxConstraints(
                  maxWidth: MediaQuery.sizeOf(context).width * .80,
                ),
                child: card(
                  c.primaryContainer,
                  21,
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 15,
                      vertical: 10,
                    ),
                    child: SelectableText(
                      text,
                      style: TextStyle(
                        fontSize: 15,
                        height: 1.53,
                        color: c.onPrimaryContainer,
                      ),
                    ),
                  ),
                ),
              )
            : replyBubble
            ? ConstrainedBox(
                constraints: BoxConstraints(
                  maxWidth: MediaQuery.sizeOf(context).width * .86,
                ),
                child: Frost(
                  21,
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 15,
                      vertical: 10,
                    ),
                    child: AnswerText(text),
                  ),
                ),
              )
            : AnswerText(text),
      ),
    );
  }
}

class Steps extends StatefulWidget {
  final Fields data;
  const Steps(this.data, {super.key});
  @override
  State<Steps> createState() => _Steps();
}

class _Steps extends State<Steps> {
  bool expanded = false;
  @override
  Widget build(BuildContext context) {
    final r = widget.data, c = context.c;
    final items = r.rows('steps'), active = r.yes('active');
    final failures = r.numOf('failures');
    final speed = context.reduced
        ? Duration.zero
        : const Duration(milliseconds: 240);
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: card(
        c.surface,
        18,
        Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Tap(
              () => setState(() => expanded = !expanded),
              SizedBox(
                height: 48,
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  child: Row(
                    children: [
                      Glyph(
                        active
                            ? 'wave'
                            : failures > 0
                            ? 'activity'
                            : 'check',
                        17,
                        active ? c.primary : c.onSurfaceVariant,
                      ),
                      const SizedBox(width: 9),
                      Expanded(
                        child: label(
                          r.str('current').isEmpty
                              ? r.str('phase')
                              : r.str('current'),
                          size: 13,
                          color: active ? c.primary : c.onSurfaceVariant,
                          weight: 600,
                        ),
                      ),
                      label(
                        '${r.numOf("count")} 步',
                        size: 12,
                        color: c.onSurfaceVariant,
                      ),
                      if (failures > 0)
                        label(' · $failures 步失败', size: 12, color: c.error),
                      const SizedBox(width: 8),
                      AnimatedRotation(
                        turns: expanded ? -.25 : .25,
                        duration: speed,
                        child: Glyph('next', 15, c.outline),
                      ),
                    ],
                  ),
                ),
              ),
              label: expanded ? '收起执行记录' : '展开执行记录',
            ),
            AnimatedSize(
              duration: speed,
              curve: Curves.easeOutCubic,
              alignment: Alignment.topCenter,
              child: !expanded
                  ? const SizedBox(width: double.infinity)
                  : Padding(
                      padding: const EdgeInsets.fromLTRB(15, 0, 15, 12),
                      child: Column(
                        children: [
                          Divider(
                            height: 4,
                            thickness: 1,
                            color: c.outlineVariant,
                          ),
                          if (r.numOf('count') > items.length)
                            label(
                              '显示最近 ${items.length} 步',
                              size: 12,
                              color: c.onSurfaceVariant,
                            ),
                          for (final step in items)
                            SizedBox(
                              height: 28,
                              child: Row(
                                children: [
                                  Container(
                                    width: 5,
                                    height: 5,
                                    decoration: BoxDecoration(
                                      shape: BoxShape.circle,
                                      color: step.yes('failed')
                                          ? c.error
                                          : c.outline,
                                    ),
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: label(step.str('kind'), size: 13),
                                  ),
                                  if (step['ms'] != null)
                                    label(
                                      step.numOf('ms') < 1000
                                          ? '${step.numOf("ms")} ms  '
                                          : '${(step.numOf("ms") / 1000).toStringAsFixed(1)} 秒  ',
                                      size: 12,
                                      color: c.onSurfaceVariant,
                                    ),
                                  label(
                                    step.str('result'),
                                    size: 12,
                                    color: step.yes('failed')
                                        ? c.error
                                        : c.onSurfaceVariant,
                                  ),
                                ],
                              ),
                            ),
                        ],
                      ),
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

class QuestionBox extends StatefulWidget {
  final Phone phone;
  final Fields request;
  const QuestionBox(this.phone, this.request, {super.key});
  @override
  State<QuestionBox> createState() => _QuestionBox();
}

class _QuestionBox extends State<QuestionBox> {
  final answers = <String, List<String>>{};
  List<Fields> visible() {
    final accepted = <String, List<String>>{};
    return widget.request.rows('questions').where((q) {
      final included = q
          .obj('depends')
          .entries
          .every((e) => accepted[e.key]?.contains(e.value) == true);
      if (included) accepted[q.str('id')] = answers[q.str('id')] ?? const [];
      return included;
    }).toList();
  }

  void change(Fields q, List<String> next) {
    setState(() {
      answers[q.str('id')] = next;
      final shown = visible().map((item) => item.str('id')).toSet();
      answers.removeWhere((k, _) => !shown.contains(k));
    });
  }

  void answer(bool skip) {
    unawaited(
      widget.phone.session('answer', {
        'request': widget.request.str('request'),
        if (!skip) 'answers': answers,
      }),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.c, items = visible();
    final busy = widget.phone.chat?.yes('busy') ?? true;
    final ready =
        items.isNotEmpty &&
        items.every((q) => answers[q.str('id')]?.isNotEmpty == true);
    return Padding(
      padding: const EdgeInsets.all(12),
      child: card(
        c.surface,
        23,
        ConstrainedBox(
          constraints: BoxConstraints(maxHeight: questionHeight(context)),
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.all(14),
            children: [
              label('等待你的回答', size: 13, color: c.primary, weight: 600),
              for (final q in items) ...[
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 9),
                  child: Text(
                    q.str('title'),
                    style: const TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                Wrap(
                  spacing: 7,
                  runSpacing: 6,
                  children: [
                    for (final v in q.rows('choices'))
                      FilterChip(
                        label: Text(v.str('label')),
                        selected:
                            answers[q.str('id')]?.contains(v.str('value')) ==
                            true,
                        onSelected: busy
                            ? null
                            : (on) {
                                final value = v.str('value');
                                final current = List<String>.of(
                                  answers[q.str('id')] ?? [],
                                );
                                if (on) {
                                  if (!q.yes('multiple')) current.clear();
                                  current.add(value);
                                } else {
                                  current.remove(value);
                                }
                                change(q, current);
                              },
                      ),
                  ],
                ),
                if (widget.request.yes('custom'))
                  TextFormField(
                    key: ValueKey(
                      [
                        q.str('id'),
                        q.yes('multiple')
                            ? ''
                            : answers[q.str('id')]
                                  ?.where(
                                    (a) => q
                                        .rows('choices')
                                        .any((v) => v.str('value') == a),
                                  )
                                  .firstOrNull,
                      ].join('/'),
                    ),
                    maxLength: 5000,
                    enabled: !busy,
                    decoration: const InputDecoration(hintText: '其他回答'),
                    onChanged: (value) {
                      final fixed = q
                          .rows('choices')
                          .map((r) => r.str('value'))
                          .where(
                            (s) => answers[q.str('id')]?.contains(s) == true,
                          );
                      change(q, [
                        if (q.yes('multiple')) ...fixed,
                        if (value.trim().isNotEmpty) value.trim(),
                      ]);
                    },
                  ),
              ],
              Row(
                children: [
                  TextButton(
                    onPressed: busy ? null : () => answer(true),
                    child: const Text('跳过本次'),
                  ),
                  const Spacer(),
                  FilledButton(
                    onPressed: busy || !ready ? null : () => answer(false),
                    child: const Text('提交回答'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  double questionHeight(BuildContext context) =>
      (MediaQuery.sizeOf(context).height -
              MediaQuery.viewInsetsOf(context).bottom -
              142)
          .clamp(110.0, 365.0);
}

String amount(Object? v) {
  if (v is! num || !v.isFinite || v < 0) return '—';
  return v.round().toString().replaceAllMapped(
    RegExp(r'(\d)(?=(\d{3})+$)'),
    (m) => '${m[1]},',
  );
}

Future<void> openStats(BuildContext context, Phone p) async {
  final owner = p.owner;
  await panel<void>(context, '会话统计', (ctx) => Stats(p, owner));
}

class Stats extends StatefulWidget {
  final Phone phone;
  final String owner;
  const Stats(this.phone, this.owner, {super.key});
  @override
  State<Stats> createState() => _Stats();
}

class _Stats extends State<Stats> {
  Fields data = const {};
  bool busy = false, failed = false;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    final phone = widget.phone;
    if (busy ||
        phone.owner != widget.owner ||
        phone.chat?.yes('canReadStats') != true)
      return;
    setState(() {
      busy = true;
      failed = false;
    });
    final model = phone.chat?.str('model');
    final reply = await phone.session('stats');
    if (!mounted || phone.owner != widget.owner) return;
    setState(() {
      busy = false;
      failed = reply == false;
      data = phone.chat?.str('model') == model ? fields(reply) : const {};
    });
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.phone,
    builder: (ctx, _) {
      final phone = widget.phone, c = ctx.c, s = phone.chat;
      if (s == null || phone.owner != widget.owner || !phone.connected)
        return const StatusNote('会话已切换或连接已中断');
      final usage = s.obj('usage');
      final remote = data.obj('usage');
      final used = remote['tokens'] ?? usage['tokens'],
          cap = remote['contextWindow'] ?? usage['contextWindow'];
      final percent =
          remote['percent'] ??
          (used is num && cap is num && cap > 0
              ? used / cap * 100
              : usage['percent']);
      final pct = percent is num ? percent.toDouble().clamp(0.0, 100.0) : null;
      final tokens = data.obj('tokens'),
          parts = data.obj('parts'),
          latency = data.obj('last');
      Widget stat(String text, String value) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 5),
        child: Row(
          children: [
            Expanded(child: label(text, size: 14, color: c.onSurfaceVariant)),
            Flexible(child: label(value, size: 14, weight: 550)),
          ],
        ),
      );
      return ListView(
        shrinkWrap: true,
        padding: const EdgeInsets.symmetric(horizontal: 20),
        children: [
          Row(
            children: [
              Expanded(child: label('上下文占用', size: 15, weight: 600)),
              label(
                pct == null ? '暂未上报' : '${pct.toStringAsFixed(1)}%',
                color: pct == null
                    ? c.onSurfaceVariant
                    : pct >= 88
                    ? c.error
                    : c.primary,
                weight: 650,
              ),
              if (s.yes('canReadStats'))
                action('refresh', '刷新统计', load, size: 17),
            ],
          ),
          if (busy || pct != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 10),
              child: LinearProgressIndicator(
                minHeight: 7,
                value: busy ? null : (pct ?? 0) / 100,
                borderRadius: BorderRadius.circular(9),
                backgroundColor: c.surfaceContainerHighest,
                color: pct != null && pct >= 88 ? c.error : c.primary,
              ),
            )
          else
            Divider(height: 21, color: c.outlineVariant),
          stat('当前用量', amount(used)),
          stat('窗口容量', amount(cap)),
          stat(
            '剩余空间',
            amount(
              used is num && cap is num && cap > 0
                  ? (cap - used).clamp(0, cap)
                  : null,
            ),
          ),
          if (failed) line(context, 'refresh', '读取失败，点此重试', load),
          if (!s.yes('canReadStats'))
            label(
              '当前电脑端只提供实时上报的用量。未上报的项目保留为空。',
              lines: 3,
              size: 13,
              color: c.onSurfaceVariant,
            ),
          section(ctx, '当前会话'),
          stat('模型', s.str('modelName')),
          stat('权限', s.str('permissionName')),
          if (data.isEmpty)
            stat('手机已载入的消息', amount(phone.history.length))
          else ...[
            stat('用户消息', amount(data['userMessages'])),
            stat('助手回复', amount(data['assistantMessages'])),
            stat('工具调用', amount(data['toolCalls'])),
            stat('消息总数', amount(data['totalMessages'])),
            section(ctx, '累计 Token 消耗'),
            for (final e in const {
              'input': '输入',
              'output': '输出',
              'cacheRead': '缓存读取',
              'cacheWrite': '缓存写入',
              'total': '合计',
            }.entries)
              stat(e.value, amount(tokens[e.key])),
            if (data['cacheHitRate'] is num)
              stat(
                '主会话缓存命中率',
                '${(data["cacheHitRate"] as num).toStringAsFixed(1)}%',
              ),
            if (parts.isNotEmpty) ...[
              section(ctx, '上下文组成 · 电脑本地估算'),
              for (final e in const {
                'rules': '规则',
                'conversation': '对话',
                'toolResults': '工具结果',
                'memory': '记忆',
                'summary': '摘要',
                'images': '图片数',
              }.entries)
                if (parts.containsKey(e.key))
                  stat(e.value, amount(parts[e.key])),
            ],
            if (latency['firstOutputMs'] != null)
              stat('最近一次首个输出', '${amount(latency["firstOutputMs"])} ms'),
          ],
          const SizedBox(height: 15),
        ],
      );
    },
  );
}
