import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'design.dart';
import 'panels.dart';
import 'phone.dart';

class Composer extends StatefulWidget {
  final Phone phone;
  final bool mlin;
  final VoidCallback submitted;
  const Composer(this.phone, this.submitted, {this.mlin = false, super.key});
  @override
  State<Composer> createState() => _Composer();
}

class _Composer extends State<Composer> with WidgetsBindingObserver {
  final focus = FocusNode();
  final scroll = ScrollController();
  Phone get phone => widget.phone;
  DraftPort get port => widget.mlin ? phone.mlinDraft : phone.draft;
  late final editor = TextEditingController.fromValue(
    TextEditingValue(
      text: port.value,
      selection: TextSelection.collapsed(offset: port.value.length),
    ),
  );
  bool ime = false, requested = false;
  int menu = 0;
  String? browsing;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    focus.addListener(changeFocus);
    port.addListener(syncDraft);
  }

  void syncDraft() {
    if (editor.text == port.value) return;
    final old = editor.value;
    final removed = old.text.length - port.value.length;
    final keep = removed > 0 && old.text.endsWith(port.value);
    final at = keep
        ? (old.selection.extentOffset - removed).clamp(0, port.value.length)
        : port.value.length;
    editor.value = TextEditingValue(
      text: port.value,
      selection: TextSelection.collapsed(offset: at),
    );
  }

  @override
  void didChangeMetrics() {
    if (!mounted) return;
    final next = View.of(context).viewInsets.bottom > 0;
    if (ime && !next) focus.unfocus();
    ime = next;
  }

  void changeFocus() {
    if (mounted)
      setState(() {
        if (!focus.hasFocus) {
          menu = 0;
          browsing = null;
        }
      });
  }

  @override
  void dispose() {
    port.removeListener(syncDraft);
    WidgetsBinding.instance.removeObserver(this);
    focus.dispose();
    editor.dispose();
    scroll.dispose();
    super.dispose();
  }

  void show(int page) {
    if (!mounted) return;
    setState(() {
      menu = page;
      if (page != 2) browsing = null;
    });
  }

  Future<void> submit() async {
    if (requested || !phone.connected) return;
    final m = widget.mlin;
    final state = m ? phone.assistant : phone.chat;
    if (state == null || state.yes('busy') || state.yes('working')) return;
    final stopping = !m && state.yes('running');
    if (!stopping && editor.text.trim().isEmpty && state.rows('files').isEmpty)
      return;
    setState(() => requested = true);
    final original = phone.owner;
    try {
      if (stopping) {
        if (!await confirm(
          context,
          '停止这次任务？',
          '电脑将中断当前回复并清空该会话的待发送队列。草稿会保留。',
          '停止任务',
        ))
          return;
        if (!mounted ||
            phone.owner != original ||
            phone.chat?.yes('running') != true)
          return;
        await phone.session('stop');
      } else {
        final text = editor.text;
        focus.unfocus();
        widget.submitted();
        if (m) {
          await phone.call('mlinSend', {'text': text});
        } else {
          await phone.session('send', {'text': text});
        }
      }
    } finally {
      if (mounted) setState(() => requested = false);
    }
  }

  Future<void> attach() async {
    final owner = phone.owner;
    final kind = await panel<String>(
      context,
      '添加附件',
      (ctx) => Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          line(ctx, 'photo', '图片', () => Navigator.pop(ctx, 'image')),
          line(
            ctx,
            'doc',
            '文档',
            () => Navigator.pop(ctx, 'doc'),
            subtitle: '最多 10 件，合计不超过 15 MB',
          ),
        ],
      ),
    );
    if (kind != null && mounted && phone.owner == owner)
      await phone.session('pick', {'kind': kind});
  }

  Future<void> permission() async {
    final owner = phone.owner;
    final chat = phone.chat!;
    final modes = [
      ('standard', '标准', '允许编辑项目和运行命令，工作区外的写入受限。'),
      if (chat.yes('allowAuto')) ('auto-review', '自动', '不启用沙盒，敏感操作由电脑端 AI 审查。'),
      ('full', '完全', '不启用沙盒，可读写工作区外的文件。'),
    ];
    final value = await panel<String>(
      context,
      '会话权限',
      (ctx) => ListView(
        shrinkWrap: true,
        children: [
          if (chat.str('permission') == 'readonly')
            const StatusNote('此会话使用旧版只读权限。切换后无法从此处切回。'),
          for (final m in modes)
            line(
              ctx,
              'shield',
              m.$2,
              () => Navigator.pop(ctx, m.$1),
              subtitle: m.$3,
              danger: m.$1 == 'full',
              trailing: chat.str('permission') == m.$1
                  ? Glyph('check', 18, ctx.c.primary)
                  : null,
            ),
        ],
      ),
    );
    if (value == null ||
        !mounted ||
        value == chat.str('permission') ||
        phone.owner != owner)
      return;
    if (value == 'full' &&
        !await confirm(
          context,
          '启用完全访问？',
          '此会话可在电脑上直接执行命令、修改或删除文件。请确认项目与任务可信。',
          '启用完全访问',
        ))
      return;
    if (mounted && phone.owner == owner) {
      await phone.session('permission', {
        'mode': value,
        'confirmed': value == 'full',
      });
    }
  }

  Widget models(Fields s, double h) {
    final all = phone.models, c = context.c;
    final group = browsing ?? s.str('provider');
    final active =
        all.where((e) => e.str('id') == group).firstOrNull ?? all.firstOrNull;
    final items = active?.rows('models') ?? const <Fields>[];
    final canTune = s.rows('levels').length > 1;
    return SizedBox(
      height: h,
      child: Column(
        children: [
          Row(
            children: [
              action(
                'back',
                canTune ? '返回强度' : '关闭模型列表',
                () => show(canTune ? 1 : 0),
                size: 19,
              ),
              Expanded(child: label('选择模型', size: 15, weight: 600)),
              action(
                'refresh',
                '刷新模型',
                () => phone.session('catalog'),
                size: 17,
                color: c.onSurfaceVariant,
              ),
            ],
          ),
          if (s.yes('catalogBusy')) const LinearProgressIndicator(minHeight: 2),
          Expanded(
            child: ListView(
              padding: EdgeInsets.zero,
              controller: scroll,
              children: [
                if (all.length > 1)
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    child: Row(
                      children: [
                        for (final p in all)
                          Padding(
                            padding: const EdgeInsets.only(right: 5),
                            child: ChoiceChip(
                              selectedColor: c.primaryContainer,
                              backgroundColor: c.surfaceContainerHighest,
                              side: BorderSide.none,
                              label: label(p.str('name'), size: 12),
                              selected: p.str('id') == active?.str('id'),
                              showCheckmark: false,
                              onSelected: (_) =>
                                  setState(() => browsing = p.str('id')),
                            ),
                          ),
                      ],
                    ),
                  ),
                if (s.yes('catalogFailed') || items.isEmpty)
                  line(
                    context,
                    'refresh',
                    '还没有取到可用模型',
                    () => phone.session('catalog'),
                    subtitle: '点此重试，也可以检查电脑端供应商设置。',
                  ),
                for (final x in items)
                  Builder(
                    builder: (ctx) {
                      final checked =
                          s.str('model') == x.str('id') &&
                          active?.str('id') == s.str('provider');
                      return card(
                        checked ? c.primaryContainer : Colors.transparent,
                        18,
                        Tap(
                          () {
                            if (!checked && active != null) {
                              unawaited(
                                phone.session('model', {
                                  'provider': active.str('id'),
                                  'model': x.str('id'),
                                }),
                              );
                            }
                            show(checked && canTune ? 1 : 0);
                          },
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 16),
                            child: ConstrainedBox(
                              constraints: const BoxConstraints(minHeight: 48),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: label(
                                      x.str('name'),
                                      size: 14,
                                      weight: 600,
                                      color: checked ? c.primary : c.onSurface,
                                      lines: 2,
                                    ),
                                  ),
                                  if (checked) Glyph('check', 18, c.primary),
                                ],
                              ),
                            ),
                          ),
                        ),
                      );
                    },
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final mlin = widget.mlin;
    final s = mlin ? phone.assistant : phone.chat ?? const <String, Object?>{};
    final c = context.c, focused = focus.hasFocus;
    final busy =
        s.yes('busy') ||
        phone.home.yes('picking') ||
        requested ||
        s.yes('loading') ||
        s.yes('working');
    final running = !mlin && s.yes('running');
    final usable =
        phone.connected &&
        !busy &&
        s.str('unavailable').isEmpty &&
        !s.yes('unconfirmed') &&
        !s.yes('uncertain');
    final canEdit = usable && !running;
    final tune = s.rows('levels').length > 1;
    final current =
        focused &&
            !mlin &&
            !running &&
            phone.connected &&
            (!busy || s.yes('saving'))
        ? (menu == 1 && !tune ? 2 : menu)
        : 0;
    final media = MediaQuery.of(context);
    final space =
        media.size.height - media.viewInsets.bottom - media.padding.top;
    final cramped = space < 238;
    final expanded = focused && !mlin && !cramped;
    final page = expanded ? current : 0;
    final modelHeight = (space - 155).clamp(120.0, 242.0);
    final bottom = !expanded
        ? 0.0
        : (page == 1
              ? 96.0
              : page == 2
              ? modelHeight
              : 48.0);
    final side = expanded ? 12.0 : 48.0;
    final files = s.rows('files');
    final fullName = s.str('modelName').isEmpty ? '默认模型' : s.str('modelName');
    final level = s.str('levelName');
    return TextFieldTapRegion(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (!cramped && files.isNotEmpty)
              SizedBox(
                height: 50,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  itemCount: files.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 6),
                  itemBuilder: (ctx, i) {
                    final f = files[i];
                    return card(
                      c.surface,
                      17,
                      Row(
                        children: [
                          const SizedBox(width: 12),
                          Glyph('doc', 16, c.primary),
                          const SizedBox(width: 6),
                          ConstrainedBox(
                            constraints: const BoxConstraints(maxWidth: 128),
                            child: label(f.str('name'), size: 13),
                          ),
                          action('close', '移除附件', () {
                            if (!busy)
                              phone.session('removeFile', {
                                'file': f.str('id'),
                              });
                          }, size: 15),
                        ],
                      ),
                    );
                  },
                ),
              ),
            if (!cramped &&
                (phone.home.yes('picking') || s['progress'] != null))
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: LinearProgressIndicator(
                  value: s['progress'] == null
                      ? null
                      : s.numOf('progress') / 100,
                ),
              ),
            Container(
              padding: const EdgeInsets.all(4),
              decoration: BoxDecoration(
                color: c.surface,
                borderRadius: BorderRadius.circular(27),
                border: Border.all(
                  color: focused
                      ? c.primary.withValues(alpha: .34)
                      : c.outlineVariant,
                ),
                boxShadow: const [
                  BoxShadow(
                    color: Color(0x14292255),
                    blurRadius: 14,
                    offset: Offset(0, 4),
                  ),
                ],
              ),
              child: AnimatedSize(
                duration: context.reduced
                    ? Duration.zero
                    : const Duration(milliseconds: 230),
                curve: Curves.easeOutCubic,
                alignment: Alignment.bottomCenter,
                child: Stack(
                  alignment: Alignment.bottomCenter,
                  children: [
                    Padding(
                      padding: EdgeInsets.only(
                        left: mlin ? 13 : side,
                        right: side,
                        bottom: bottom,
                      ),
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(minHeight: 48),
                        child: Center(
                          heightFactor: 1,
                          child: TextField(
                            controller: editor,
                            focusNode: focus,
                            keyboardType: TextInputType.multiline,
                            textInputAction: TextInputAction.newline,
                            minLines: 1,
                            maxLines: !focused || cramped
                                ? 1
                                : space < 365 || page == 2
                                ? 2
                                : 4,
                            onChanged: (value) => phone.edit(value, mlin: mlin),
                            readOnly:
                                s.yes('loading') ||
                                s.str('unavailable').isNotEmpty,
                            inputFormatters: [
                              LengthLimitingTextInputFormatter(
                                mlin ? 12000 : 100000,
                              ),
                            ],
                            style: TextStyle(
                              color: c.onSurface,
                              fontSize: 16,
                              height: 23 / 16,
                            ),
                            cursorColor: c.primary,
                            decoration: InputDecoration(
                              filled: false,
                              border: InputBorder.none,
                              enabledBorder: InputBorder.none,
                              focusedBorder: InputBorder.none,
                              isDense: true,
                              isCollapsed: true,
                              contentPadding: const EdgeInsets.symmetric(
                                horizontal: 4,
                                vertical: 8,
                              ),
                              hintText: mlin
                                  ? '给 Mlin 发送消息'
                                  : running
                                  ? '可先写下下一条消息'
                                  : '输入消息',
                              hintStyle: TextStyle(
                                color: c.outline,
                                fontWeight: FontWeight.normal,
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                    if (page == 0)
                      Row(
                        children: [
                          if (!mlin)
                            action('plus', '添加附件', () {
                              if (!busy) attach();
                            }, color: busy ? c.outline : c.onSurface),
                          Expanded(
                            child: expanded
                                ? Row(
                                    children: [
                                      Expanded(
                                        child: Semantics(
                                          label: '模型与思考强度',
                                          child: Tap(
                                            () {
                                              if (canEdit) {
                                                show(tune ? 1 : 2);
                                              } else if (running) {
                                                phone.warn('回复结束后可调整模型');
                                              }
                                            },
                                            SizedBox(
                                              height: 48,
                                              child: Row(
                                                children: [
                                                  Flexible(
                                                    child: label(
                                                      fullName,
                                                      size: 14,
                                                      weight: 600,
                                                    ),
                                                  ),
                                                  if (level.isNotEmpty)
                                                    label(
                                                      ' · $level',
                                                      size: 13,
                                                      color: c.onSurfaceVariant,
                                                      weight: 500,
                                                    ),
                                                  const SizedBox(width: 4),
                                                  if (s.yes('saving'))
                                                    const SizedBox.square(
                                                      dimension: 12,
                                                      child:
                                                          CircularProgressIndicator(
                                                            strokeWidth: 2,
                                                          ),
                                                    )
                                                  else
                                                    Glyph(
                                                      'down',
                                                      15,
                                                      c.onSurfaceVariant,
                                                    ),
                                                ],
                                              ),
                                            ),
                                          ),
                                        ),
                                      ),
                                      action(
                                        'shield',
                                        '会话权限，${s.str("permissionName")}',
                                        () {
                                          if (canEdit) permission();
                                        },
                                        color: s.str('permission') == 'full'
                                            ? c.error
                                            : c.onSurfaceVariant,
                                        size: 19,
                                      ),
                                    ],
                                  )
                                : const SizedBox.shrink(),
                          ),
                          ValueListenableBuilder<TextEditingValue>(
                            valueListenable: editor,
                            builder: (ctx, v, _) => Send(
                              running,
                              usable &&
                                  (running ||
                                      v.text.trim().isNotEmpty ||
                                      files.isNotEmpty),
                              submit,
                            ),
                          ),
                        ],
                      )
                    else if (page == 2)
                      models(s, modelHeight)
                    else
                      Effort(
                        s,
                        show,
                        canEdit,
                        (level) => phone.session('effort', {
                          'level': level,
                          'model': s.str('model'),
                        }),
                        key: ValueKey(
                          [
                            s.str('provider'),
                            s.str('model'),
                            s.rows('levels').map((e) => e.str('id')).join(','),
                          ].join('/'),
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

class Effort extends StatefulWidget {
  final Fields state;
  final ValueChanged<int> show;
  final bool enabled;
  final ValueChanged<String> commit;
  const Effort(this.state, this.show, this.enabled, this.commit, {super.key});
  @override
  State<Effort> createState() => _Effort();
}

class _Effort extends State<Effort> with TickerProviderStateMixin {
  List<Fields> get levels => widget.state.rows('levels');
  int get max => levels.length - 1;
  int get selected => levels
      .indexWhere((v) => v.str('id') == widget.state.str('level'))
      .clamp(0, max);
  late final pos = AnimationController.unbounded(
    vsync: this,
    value: selected.toDouble(),
  );
  late final hold = AnimationController.unbounded(vsync: this);
  late final levelIndex = ValueNotifier<int>(selected);
  late final Listenable railRepaint = Listenable.merge([pos, hold]);
  int? pointer;

  void syncLevelIndex() {
    final next = pos.value.round().clamp(0, max);
    if (levelIndex.value != next) levelIndex.value = next;
  }

  @override
  void initState() {
    super.initState();
    pos.addListener(syncLevelIndex);
  }

  @override
  void didUpdateWidget(Effort old) {
    super.didUpdateWidget(old);
    if (!widget.enabled && pointer != null) {
      pointer = null;
      hold.value = 0;
    }
    if (pointer == null &&
        widget.enabled &&
        (!old.enabled ||
            old.state['level'] != widget.state['level'] ||
            widget.state.yes('noticeError')))
      springTo(pos, selected.toDouble(), context.reduced);
    syncLevelIndex();
  }

  @override
  void dispose() {
    pos.removeListener(syncLevelIndex);
    levelIndex.dispose();
    pos.dispose();
    hold.dispose();
    super.dispose();
  }

  void choose(int index) {
    if (!widget.enabled) return;
    final n = index.clamp(0, max);
    springTo(pos, n.toDouble(), context.reduced);
    springTo(hold, 0, context.reduced, spec: press);
    if (levels[n].str('id') != widget.state.str('level'))
      widget.commit(levels[n].str('id'));
  }

  void move(PointerEvent event, double width) {
    if (!widget.enabled || width <= 48) return;
    if (event is PointerDownEvent && pointer == null) {
      pointer = event.pointer;
      springTo(hold, 1, context.reduced, spec: press);
    }
    if (event.pointer != pointer) return;
    pos.value =
        ((event.localPosition.dx - 24) / (width - 48)).clamp(0.0, 1.0) * max;
    if (event is PointerCancelEvent || event is PointerUpEvent) {
      pointer = null;
      if (event is PointerUpEvent &&
          event.localPosition.dy >= -48 &&
          event.localPosition.dy <= 96)
        choose(pos.value.round());
      else {
        springTo(pos, selected.toDouble(), context.reduced);
        springTo(hold, 0, context.reduced, spec: press);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.c;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        SizedBox(
          height: 48,
          child: Stack(
            alignment: Alignment.center,
            children: [
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 56),
                child: Tap(
                  () {
                    if (widget.enabled) widget.show(2);
                  },
                  SizedBox(
                    height: 48,
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Flexible(
                          child: label(
                            widget.state.str('modelName'),
                            size: 14,
                            weight: 600,
                          ),
                        ),
                        ValueListenableBuilder<int>(
                          valueListenable: levelIndex,
                          builder: (ctx, index, _) => label(
                            ' · ${levels[index.clamp(0, max)].str("name")}',
                            size: 14,
                            weight: 600,
                            color: c.primary,
                          ),
                        ),
                        const SizedBox(width: 3),
                        Glyph('next', 15, c.onSurfaceVariant),
                      ],
                    ),
                  ),
                  label: '切换模型',
                ),
              ),
              Align(
                alignment: Alignment.centerRight,
                child: Tap(
                  () => widget.show(0),
                  SizedBox(
                    width: 58,
                    height: 48,
                    child: Center(
                      child: label(
                        '完成',
                        size: 14,
                        color: c.primary,
                        weight: 600,
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
        SizedBox(
          height: 48,
          width: double.infinity,
          child: LayoutBuilder(
            builder: (ctx, b) {
              void handle(PointerEvent e) => move(e, b.maxWidth);
              return Semantics(
                label: '思考强度',
                slider: true,
                value: levels[selected].str('name'),
                enabled: widget.enabled,
                increasedValue: widget.enabled && selected < max
                    ? levels[selected + 1].str('name')
                    : null,
                decreasedValue: widget.enabled && selected > 0
                    ? levels[selected - 1].str('name')
                    : null,
                onIncrease: widget.enabled && selected < max
                    ? () => choose(selected + 1)
                    : null,
                onDecrease: widget.enabled && selected > 0
                    ? () => choose(selected - 1)
                    : null,
                child: Listener(
                  behavior: HitTestBehavior.opaque,
                  onPointerDown: handle,
                  onPointerMove: handle,
                  onPointerUp: handle,
                  onPointerCancel: handle,
                  child: RepaintBoundary(
                    child: CustomPaint(
                      painter: Rail(pos, hold, max, c, repaint: railRepaint),
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ],
    );
  }
}

class Rail extends CustomPainter {
  final Animation<double> pos, hold;
  final int max;
  final ColorScheme c;
  final Paint _trackPaint;
  final Paint _fillPaint;
  final Paint _maxFillPaint = Paint();
  final Paint _activeDotPaint;
  final Paint _idleDotPaint;
  final Paint _thumbFillPaint;
  final Paint _thumbStrokePaint;
  Shader? _maxShader;
  Size? _shaderSize;

  Rail(this.pos, this.hold, this.max, this.c, {Listenable? repaint})
    : _trackPaint = Paint()..color = c.primaryContainer,
      _fillPaint = Paint()..color = c.primary,
      _activeDotPaint = Paint()..color = c.onPrimary.withValues(alpha: .68),
      _idleDotPaint = Paint()..color = c.primary.withValues(alpha: .55),
      _thumbFillPaint = Paint()..color = c.surface,
      _thumbStrokePaint = Paint()
        ..color = c.primary
        ..strokeWidth = 2.3
        ..style = PaintingStyle.stroke,
      super(repaint: repaint ?? Listenable.merge([pos, hold]));

  Shader _shaderFor(Size s) {
    if (_maxShader == null || _shaderSize != s) {
      _shaderSize = s;
      _maxShader = LinearGradient(
        colors: [c.primary, c.secondary, c.primary],
      ).createShader(Offset.zero & s);
    }
    return _maxShader!;
  }

  @override
  void paint(Canvas canvas, Size s) {
    final step = (s.width - 48) / max, y = s.height / 2;
    final v = pos.value.clamp(0.0, max.toDouble()), x = 24 + step * v;
    final current = v.round();
    RRect rail(double right) => RRect.fromRectAndRadius(
      Rect.fromLTRB(16, y - 8, right, y + 8),
      const Radius.circular(8),
    );
    canvas.drawRRect(rail(s.width - 16), _trackPaint);
    if (current == max) {
      _maxFillPaint.shader = _shaderFor(s);
      canvas.drawRRect(rail(x + 8), _maxFillPaint);
    } else {
      canvas.drawRRect(rail(x + 8), _fillPaint);
    }
    for (int i = 0; i <= max; i++) {
      canvas.drawCircle(
        Offset(24 + i * step, y),
        1.8,
        i <= current ? _activeDotPaint : _idleDotPaint,
      );
    }
    final w = 13 + 6 * hold.value, h = 13 - hold.value;
    final thumb = RRect.fromRectAndRadius(
      Rect.fromLTRB(x - w, y - h, x + w, y + h),
      Radius.circular(h),
    );
    canvas.drawRRect(thumb, _thumbFillPaint);
    canvas.drawRRect(thumb, _thumbStrokePaint);
  }

  @override
  bool shouldRepaint(Rail old) =>
      old.pos != pos || old.hold != hold || old.c != c || old.max != max;
}
