import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'design.dart';
import 'dock.dart';
import 'panels.dart';
import 'phone.dart';

typedef ChooseProject = Future<void> Function({bool create});
typedef Target = ({String project, String id});

class Home extends StatelessWidget {
  final Phone phone;
  final ChooseProject projects;
  final VoidCallback device;
  const Home(this.phone, this.projects, this.device, {super.key});
  @override
  Widget build(BuildContext context) {
    final h = phone.home, c = context.c;
    if (!h.yes('ready'))
      return const Center(child: CircularProgressIndicator());
    if (!phone.paired || h.yes('pairing')) return Pairing(phone);
    final recent = h.rows('recent'),
        drafts = h.rows('drafts'),
        all = h.rows('projects');
    final names = {for (final p in all) p.str('id'): p.str('name')};
    final selected = recent
        .where((x) => x.yes('waiting') || x.yes('running'))
        .toList();
    final rest = recent
        .where((x) => !x.yes('waiting') && !x.yes('running'))
        .toList();
    Widget rows(List<Fields> list) => card(
      c.surface,
      22,
      Column(
        children: [
          for (int i = 0; i < list.length; i++) ...[
            if (i != 0)
              Divider(
                indent: 64,
                endIndent: 14,
                height: .5,
                thickness: .5,
                color: c.outlineVariant,
              ),
            SessionRow(
              list[i],
              names[list[i].str('project')] ?? '',
              phone.canOpen
                  ? () => phone.open(list[i].str('project'), list[i].str('id'))
                  : null,
            ),
          ],
        ],
      ),
    );
    return Column(
      children: [
        Header(
          'Momentum',
          'menu',
          projects,
          'pen',
          () => projects(create: true),
        ),
        if (!phone.connected) Offline(phone),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () async {
              await phone.call('refresh');
            },
            child: ListView(
              padding: EdgeInsets.fromLTRB(
                18,
                4,
                18,
                24 + dockClearance(context),
              ),
              physics: const AlwaysScrollableScrollPhysics(),
              children: [
                Tap(
                  device,
                  Padding(
                    padding: const EdgeInsets.fromLTRB(5, 10, 5, 11),
                    child: Row(
                      children: [
                        Glyph('desktop', 16, c.onSurfaceVariant),
                        const SizedBox(width: 7),
                        Flexible(
                          child: label(
                            h.str('name'),
                            size: 13,
                            color: c.onSurfaceVariant,
                          ),
                        ),
                        const SizedBox(width: 7),
                        Container(
                          width: 7,
                          height: 7,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: phone.connected
                                ? const Color(0xff279971)
                                : c.outline,
                          ),
                        ),
                        const Spacer(),
                        if (h.yes('syncing'))
                          const SizedBox.square(
                            dimension: 15,
                            child: CircularProgressIndicator(strokeWidth: 1.6),
                          ),
                        if (!h.yes('syncing'))
                          label(
                            '${all.length} 个项目',
                            size: 12,
                            color: c.onSurfaceVariant,
                          ),
                        Glyph('next', 14, c.outline),
                      ],
                    ),
                  ),
                ),
                card(
                  c.surface,
                  21,
                  line(
                    context,
                    'folder',
                    '浏览项目',
                    projects,
                    subtitle: '查看项目中的会话和归档',
                  ),
                ),
                if (selected.isNotEmpty) ...[
                  section(context, '进行中与待确认'),
                  rows(selected),
                ],
                if (drafts.isNotEmpty) ...[
                  section(context, '本机草稿'),
                  rows(drafts),
                ],
                if (rest.isNotEmpty) ...[section(context, '最近会话'), rows(rest)],
                if (h.yes('partial'))
                  line(
                    context,
                    'refresh',
                    '部分项目暂未同步，点此重试',
                    () => phone.call('refresh'),
                  ),
                if (recent.isEmpty && drafts.isEmpty && !h.yes('syncing'))
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 16,
                      vertical: 42,
                    ),
                    child: Column(
                      children: [
                        Glyph('chat', 40, c.primary),
                        const SizedBox(height: 15),
                        label(
                          all.isEmpty ? '还没有可用项目' : '开始一段新会话',
                          size: 18,
                          weight: 650,
                        ),
                        const SizedBox(height: 8),
                        label(
                          all.isEmpty
                              ? '请在电脑上添加项目，然后下拉刷新。'
                              : '选择项目，第一条消息会创建会话。',
                          color: c.onSurfaceVariant,
                          size: 14,
                          lines: 3,
                          align: TextAlign.center,
                        ),
                        const SizedBox(height: 20),
                        if (all.isNotEmpty)
                          primary(
                            context,
                            '选择项目',
                            () => projects(create: true),
                            icon: 'plus',
                          ),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class Offline extends StatelessWidget {
  final Phone phone;
  const Offline(this.phone, {super.key});
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(13, 3, 13, 5),
    child: card(
      context.c.primaryContainer,
      17,
      Row(
        children: [
          const SizedBox(width: 13),
          Expanded(
            child: label(
              phone.home.str('status'),
              size: 13,
              lines: 2,
              color: context.c.onPrimaryContainer,
            ),
          ),
          TextButton(
            onPressed: () => phone.call('connect'),
            child: const Text('重新连接'),
          ),
        ],
      ),
    ),
  );
}

class SessionRow extends StatelessWidget {
  final Fields item;
  final String subtitle;
  final VoidCallback? open, actions;
  const SessionRow(
    this.item,
    this.subtitle,
    this.open, {
    this.actions,
    super.key,
  });
  @override
  Widget build(BuildContext context) {
    final c = context.c,
        running = item.yes('running'),
        waiting = item.yes('waiting');
    final tile = Padding(
      padding: const EdgeInsets.fromLTRB(13, 11, 8, 11),
      child: Row(
        children: [
          card(
            running || waiting ? c.primaryContainer : c.surfaceContainerHighest,
            13,
            SizedBox.square(
              dimension: 36,
              child: Center(
                child: Glyph(
                  waiting
                      ? 'activity'
                      : running
                      ? 'wave'
                      : 'chat',
                  18,
                  waiting
                      ? c.secondary
                      : running
                      ? c.primary
                      : c.onSurfaceVariant,
                ),
              ),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                label(item.str('name'), size: 15, weight: 600),
                if (subtitle.isNotEmpty || running || waiting)
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: label(
                      [
                        if (waiting) '待确认' else if (running) '执行中',
                        if (subtitle.isNotEmpty) subtitle,
                      ].join(' · '),
                      size: 12,
                      color: running || waiting
                          ? c.primary
                          : c.onSurfaceVariant,
                    ),
                  ),
              ],
            ),
          ),
          if (actions == null)
            Padding(
              padding: const EdgeInsets.only(left: 5, right: 6),
              child: label(
                readableTime(item.numOf('time')),
                size: 11,
                color: c.outline,
              ),
            ),
        ],
      ),
    );
    return Row(
      children: [
        Expanded(
          child: open == null
              ? Opacity(opacity: .6, child: tile)
              : Tap(open!, tile),
        ),
        if (actions != null)
          action('more', '会话操作', actions!, size: 19, color: c.onSurfaceVariant),
      ],
    );
  }
}

class Pairing extends StatelessWidget {
  final Phone phone;
  const Pairing(this.phone, {super.key});
  @override
  Widget build(BuildContext context) {
    final h = phone.home, c = context.c;
    final waiting = h.yes('pairing');
    final code = h.str('code');
    return Column(
      children: [
        SizedBox(
          height: 62,
          child: Center(child: label('Momentum', size: 19, weight: 700)),
        ),
        Expanded(
          child: LayoutBuilder(
            builder: (ctx, b) {
              return SingleChildScrollView(
                padding: EdgeInsets.fromLTRB(
                  26,
                  0,
                  26,
                  dockClearance(context),
                ),
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: b.maxHeight),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      SizedBox(
                        width: 212,
                        height: 150,
                        child: Stack(
                          alignment: Alignment.center,
                          children: [
                            DecoratedBox(
                              decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                gradient: RadialGradient(
                                  colors: [
                                    c.primary.withValues(alpha: .17),
                                    c.primary.withValues(alpha: 0),
                                  ],
                                ),
                              ),
                              child: const SizedBox.square(dimension: 150),
                            ),
                            Positioned(
                              top: 27,
                              child: Transform.rotate(
                                angle: -.08,
                                child: card(
                                  c.surface,
                                  23,
                                  SizedBox(
                                    width: 137,
                                    height: 93,
                                    child: Center(
                                      child: Glyph('desktop', 58, c.primary),
                                    ),
                                  ),
                                  lift: 6,
                                ),
                              ),
                            ),
                            Positioned(
                              right: 7,
                              bottom: 1,
                              child: Transform.rotate(
                                angle: .12,
                                child: const Glyph('mascot', 79),
                              ),
                            ),
                            Positioned(
                              left: 10,
                              top: 45,
                              child: Glyph('spark', 24, c.secondary),
                            ),
                            Positioned(
                              right: 20,
                              top: 15,
                              child: Glyph('spark', 16, c.primary),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 20),
                      label(
                        waiting ? '在电脑上确认' : '连接你的电脑',
                        size: 26,
                        weight: 700,
                      ),
                      const SizedBox(height: 12),
                      if (waiting) ...[
                        if (code.isEmpty)
                          const Padding(
                            padding: EdgeInsets.all(16),
                            child: CircularProgressIndicator(),
                          )
                        else
                          Padding(
                            padding: const EdgeInsets.only(top: 8, bottom: 12),
                            child: Semantics(
                              label: '核对码 $code',
                              excludeSemantics: true,
                              child: Text(
                                code,
                                style: TextStyle(
                                  fontSize: 34,
                                  letterSpacing: 6,
                                  fontWeight: FontWeight.w700,
                                  color: c.primary,
                                ),
                              ),
                            ),
                          ),
                        label(
                          '只有两端显示的 6 位数字完全一致时，才在电脑上允许连接。',
                          size: 15,
                          color: c.onSurfaceVariant,
                          lines: 4,
                          align: TextAlign.center,
                          height: 24,
                        ),
                        const SizedBox(height: 20),
                        TextButton(
                          onPressed: () => phone.call('cancelPair'),
                          child: const Text('取消配对'),
                        ),
                      ] else ...[
                        label(
                          '在电脑端 Momentum 打开「连接手机」，选择 App 配对并扫描二维码。',
                          size: 15,
                          color: c.onSurfaceVariant,
                          lines: 4,
                          align: TextAlign.center,
                          height: 25,
                        ),
                        const SizedBox(height: 34),
                        primary(
                          context,
                          '扫描二维码',
                          () => phone.call('scan'),
                          icon: 'scan',
                        ),
                        const SizedBox(height: 12),
                        SizedBox(
                          height: 50,
                          width: double.infinity,
                          child: OutlinedButton.icon(
                            onPressed: () => phone.call('pickQr'),
                            icon: Glyph('photo', 19, c.primary),
                            label: const Text('从图片识别'),
                          ),
                        ),
                        const SizedBox(height: 8),
                        TextButton(
                          onPressed: () => panel<void>(
                            context,
                            '局域网手动配对',
                            (_) => ManualPair(phone),
                          ),
                          child: const Text('手动配对'),
                        ),
                      ],
                      const SizedBox(height: 20),
                    ],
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

class ManualPair extends StatefulWidget {
  final Phone phone;
  const ManualPair(this.phone, {super.key});
  @override
  State<ManualPair> createState() => _ManualPair();
}

class _ManualPair extends State<ManualPair> {
  final host = TextEditingController(),
      port = TextEditingController(),
      code = TextEditingController();
  String? problem;
  @override
  void dispose() {
    host.dispose();
    port.dispose();
    code.dispose();
    super.dispose();
  }

  void submit() {
    final ip = host.text.trim(),
        number = int.tryParse(port.text.trim()),
        key = code.text.trim().toUpperCase();
    if (!RegExp(r'^(?:\d{1,3}\.){3}\d{1,3}$').hasMatch(ip) ||
        ip.split('.').any((n) => int.parse(n) > 255) ||
        number == null ||
        number < 1 ||
        number > 65535 ||
        !RegExp(r'^[A-Z2-9]{6}$').hasMatch(key)) {
      setState(() => problem = '请检查电脑局域网地址、端口和 6 位配对码');
      return;
    }
    Navigator.pop(context);
    unawaited(
      widget.phone.call('pair', {'host': ip, 'port': number, 'code': key}),
    );
  }

  @override
  Widget build(BuildContext context) => ListView(
    shrinkWrap: true,
    padding: const EdgeInsets.fromLTRB(19, 5, 19, 18),
    children: [
      label(
        '仅适用于局域网直连。通过中继连接请扫描 App 二维码。',
        size: 13,
        color: context.c.onSurfaceVariant,
        lines: 3,
      ),
      const SizedBox(height: 14),
      TextField(
        controller: host,
        keyboardType: TextInputType.numberWithOptions(decimal: true),
        decoration: const InputDecoration(
          labelText: '电脑 IPv4 地址',
          hintText: '192.168.1.10',
        ),
      ),
      const SizedBox(height: 12),
      TextField(
        controller: port,
        keyboardType: TextInputType.number,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
        decoration: const InputDecoration(labelText: '端口'),
      ),
      const SizedBox(height: 12),
      TextField(
        controller: code,
        maxLength: 6,
        textCapitalization: TextCapitalization.characters,
        autocorrect: false,
        decoration: const InputDecoration(labelText: '配对码'),
        onSubmitted: (_) => submit(),
      ),
      if (problem != null) StatusNote(problem!, danger: true),
      primary(context, '请求配对', submit),
    ],
  );
}

Future<Target?> projectSheet(
  BuildContext context,
  Phone phone,
  bool create,
) => panel<Target>(
  context,
  create ? '选择项目' : '项目与会话',
  (ctx) => ListenableBuilder(
    listenable: phone,
    builder: (context, _) {
      final h = phone.home, c = context.c;
      final projects = h.rows('projects');
      if (projects.isEmpty)
        return Padding(
          padding: const EdgeInsets.all(24),
          child: label('电脑上尚无可用项目', color: c.onSurfaceVariant),
        );
      return ListView.builder(
        shrinkWrap: create,
        padding: const EdgeInsets.symmetric(horizontal: 10),
        itemCount: projects.length,
        itemBuilder: (ctx, i) {
          final p = projects[i],
              pid = p.str('id'),
              expanded = p.yes('expanded');
          final children = p.rows('rows');
          void go(String id) {
            if (phone.canOpen) Navigator.pop(ctx, (project: pid, id: id));
          }

          return Column(
            key: ValueKey(pid),
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Expanded(
                    child: line(
                      ctx,
                      'folder',
                      p.str('name'),
                      create
                          ? () => go('')
                          : () => phone.call('toggle', {'project': pid}),
                      trailing: AnimatedRotation(
                        turns: expanded && !create ? .25 : 0,
                        duration: ctx.reduced ? Duration.zero : motionTime,
                        child: Glyph('next', 16, c.onSurfaceVariant),
                      ),
                    ),
                  ),
                  if (!create)
                    action('plus', '新建会话', () => go(''), color: c.primary),
                ],
              ),
              _ProjectRows(
                child: !expanded || create
                    ? null
                    : Padding(
                        padding: const EdgeInsets.only(left: 12),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (p.yes('failed'))
                              line(
                                ctx,
                                'refresh',
                                '重新加载会话',
                                () =>
                                    phone.call('retryFolder', {'project': pid}),
                              ),
                            if (!p.yes('failed') && p['rows'] == null)
                              const LinearProgressIndicator(minHeight: 2),
                            if (p['rows'] != null && children.isEmpty)
                              line(ctx, 'pen', '开始第一段会话', () => go('')),
                            for (final s in children)
                              SessionRow(
                                s,
                                readableTime(s.numOf('time')),
                                phone.canOpen ? () => go(s.str('id')) : null,
                                key: ValueKey(s.str('id')),
                                actions: () => sessionMenu(ctx, phone, pid, s),
                              ),
                            line(
                              ctx,
                              'archive',
                              '已归档',
                              () => archives(ctx, phone, pid),
                            ),
                          ],
                        ),
                      ),
              ),
              Divider(
                color: c.outlineVariant,
                thickness: .5,
                height: 1,
                indent: 14,
                endIndent: 14,
              ),
            ],
          );
        },
      );
    },
  ),
);

class _ProjectRows extends StatefulWidget {
  final Widget? child;
  const _ProjectRows({required this.child});
  @override
  State<_ProjectRows> createState() => _ProjectRowsState();
}

class _ProjectRowsState extends State<_ProjectRows>
    with SingleTickerProviderStateMixin {
  late Widget? retained = widget.child;
  late final AnimationController reveal;

  @override
  void initState() {
    super.initState();
    reveal =
        AnimationController(
          vsync: this,
          duration: const Duration(milliseconds: 230),
          reverseDuration: const Duration(milliseconds: 185),
          value: widget.child == null ? 0 : 1,
        )..addStatusListener((status) {
          if (status == AnimationStatus.dismissed &&
              mounted &&
              widget.child == null &&
              retained != null) {
            setState(() => retained = null);
          }
        });
  }

  @override
  void didUpdateWidget(_ProjectRows old) {
    super.didUpdateWidget(old);
    retained = widget.child ?? retained;
    if ((old.child == null) == (widget.child == null)) return;
    if (context.reduced) {
      retained = widget.child;
      reveal.value = widget.child == null ? 0 : 1;
    } else if (widget.child == null) {
      reveal.reverse();
    } else {
      reveal.forward();
    }
  }

  @override
  void dispose() {
    reveal.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (retained == null) return const SizedBox(width: double.infinity);
    return AnimatedBuilder(
      animation: reveal,
      child: IgnorePointer(
        ignoring: widget.child == null,
        child: ExcludeSemantics(
          excluding: widget.child == null,
          child: AnimatedSize(
            alignment: Alignment.topCenter,
            duration: context.reduced
                ? Duration.zero
                : const Duration(milliseconds: 175),
            curve: Curves.easeOutCubic,
            child: retained,
          ),
        ),
      ),
      builder: (ctx, child) => ClipRect(
        child: Align(
          alignment: Alignment.topCenter,
          heightFactor: Curves.easeInOutCubic.transform(reveal.value),
          child: child,
        ),
      ),
    );
  }
}

Future<void> archives(BuildContext context, Phone phone, String project) async {
  final access = phone.access;
  await phone.call('archived', {'project': project});
  if (!context.mounted || phone.access != access) return;
  await panel<void>(
    context,
    '已归档',
    (ctx) => ListenableBuilder(
      listenable: phone,
      builder: (ctx, _) {
        final a = phone.home.obj('archives');
        final items = a.rows('items');
        return ListView(
          shrinkWrap: true,
          children: [
            if (a.yes('loading')) const LinearProgressIndicator(),
            if (a.str('error').isNotEmpty)
              line(
                ctx,
                'refresh',
                a.str('error'),
                () => phone.call('archived', {'project': project}),
              ),
            if (!a.yes('loading') && items.isEmpty && a.str('error').isEmpty)
              line(ctx, 'archive', '没有已归档会话', null),
            for (final x in items)
              line(
                ctx,
                'chat',
                x.str('name'),
                null,
                trailing: TextButton(
                  onPressed: a['restoring'] != null
                      ? null
                      : () async {
                          if (await confirm(
                                ctx,
                                '恢复会话？',
                                x.str('name'),
                                '恢复',
                              ) &&
                              access == phone.access) {
                            await phone.call('restore', {
                              'project': project,
                              'id': x.str('id'),
                            });
                          }
                        },
                  child: const Text('恢复'),
                ),
              ),
          ],
        );
      },
    ),
  );
  if (access == phone.access) unawaited(phone.call('dismissArchived'));
}

Future<void> sessionMenu(
  BuildContext ctx,
  Phone phone,
  String project,
  Fields row,
) async {
  final access = phone.access;
  final choice = await panel<String>(
    ctx,
    '会话操作',
    (context) => Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        line(context, 'pen', '重命名', () => Navigator.pop(context, 'rename')),
        line(
          context,
          'archive',
          '归档会话',
          () => Navigator.pop(context, 'archive'),
          danger: true,
        ),
      ],
    ),
  );
  if (choice == null || !ctx.mounted || access != phone.access) return;
  var title = row.str('name');
  final archive = choice == 'archive';
  var pending = false;
  String? error;
  await showDialog<void>(
    context: ctx,
    barrierDismissible: false,
    builder: (dialog) => StatefulBuilder(
      builder: (context, change) {
        return PopScope<Object?>(
          canPop: !pending,
          child: AlertDialog(
            title: Text(archive ? '归档会话？' : '重命名'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (archive)
                  Text('归档「$title」后，可以从项目的已归档列表中恢复。')
                else
                  TextFormField(
                    initialValue: title,
                    autofocus: true,
                    maxLength: 200,
                    enabled: !pending,
                    onChanged: (s) => title = s,
                  ),
                if (pending) const LinearProgressIndicator(),
                if (error != null)
                  Text(error!, style: TextStyle(color: context.c.error)),
              ],
            ),
            actions: [
              TextButton(
                onPressed: pending ? null : () => Navigator.pop(dialog),
                child: const Text('取消'),
              ),
              TextButton(
                onPressed: pending
                    ? null
                    : () async {
                        if (title.trim().isEmpty) {
                          change(() => error = '请输入会话名称');
                          return;
                        }
                        change(() {
                          pending = true;
                          error = null;
                        });
                        final reply = await phone.call(choice, {
                          'access': access,
                          'project': project,
                          'id': row.str('id'),
                          'previous': row.str('name'),
                          if (!archive) 'title': title.trim(),
                        });
                        if (!dialog.mounted) return;
                        if (reply == null) {
                          Navigator.pop(dialog);
                          return;
                        }
                        change(() {
                          pending = false;
                          error = reply is String ? reply : '操作未确认，请重试';
                        });
                      },
                child: Text(archive ? '归档' : '保存'),
              ),
            ],
          ),
        );
      },
    ),
  );
}

class More extends StatelessWidget {
  final Phone phone;
  final ThemeMode mode;
  final bool reduce;
  final ValueChanged<ThemeMode> setMode;
  final ValueChanged<bool> setReduce;
  final VoidCallback home;
  final ChooseProject projects;
  const More(
    this.phone,
    this.mode,
    this.reduce,
    this.setMode,
    this.setReduce,
    this.home,
    this.projects, {
    super.key,
  });
  @override
  Widget build(BuildContext context) {
    final h = phone.home, c = context.c;
    final enabled = h.yes('notifications');
    Future<void> toggleNotifications(bool value) async {
      final access = phone.access;
      final result = await phone.call('notifications', {'enable': value});
      if (!context.mounted || !value || access != phone.access || !phone.paired || result != false) return;
      final open = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('允许任务通知'),
          content: const Text('请在系统设置中允许通知，并开启「任务动态」类别。返回后再打开此开关。通知仅显示状态、步骤类别和数量。'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('暂不开启')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('打开设置')),
          ],
        ),
      );
      if (open == true && context.mounted && access == phone.access) {
        await phone.call('notificationSettings');
      }
    }
    Future<void> forget() async {
      final access = phone.access;
      if (await confirm(
            context,
            '移除这台电脑？',
            '将删除开发版本机保存的授权和草稿。如需再次连接，请重新扫码。',
            '移除配对',
          ) &&
          access == phone.access) {
        await phone.call('forget', {'access': access});
        home();
      }
    }

    return Column(
      children: [
        Header(
          '更多',
          'back',
          home,
          phone.paired ? 'menu' : 'scan',
          phone.paired ? projects : home,
        ),
        Expanded(
          child: ListView(
            padding: EdgeInsets.fromLTRB(
              18,
              0,
              18,
              16 + dockClearance(context),
            ),
            children: [
              section(context, '电脑连接'),
              card(
                c.surface,
                22,
                Column(
                  children: [
                    line(
                      context,
                      'desktop',
                      phone.paired ? h.str('name') : '连接电脑',
                      phone.paired ? null : home,
                      subtitle: h.str('status'),
                      trailing: phone.paired
                          ? Glyph(
                              phone.connected ? 'check' : 'refresh',
                              18,
                              c.primary,
                            )
                          : null,
                    ),
                    if (phone.paired) ...[
                      line(context, 'folder', '项目与会话', projects),
                      line(
                        context,
                        'refresh',
                        phone.connected ? '断开连接' : '重新连接',
                        () => phone.call(
                          phone.connected ? 'disconnect' : 'connect',
                        ),
                      ),
                      line(context, 'close', '移除配对', forget, danger: true),
                    ],
                  ],
                ),
              ),
              if (phone.paired) ...[
                section(context, '任务'),
                card(
                  c.surface,
                  22,
                  line(
                    context,
                    'activity',
                    '任务动态',
                    null,
                    subtitle: h.str('notificationState'),
                    trailing: Semantics(
                      container: true,
                      label: '任务动态开关',
                      child: Switch(
                        value: enabled,
                          onChanged: toggleNotifications,
                      ),
                    ),
                  ),
                ),
              ],
              section(context, '外观'),
              card(
                c.surface,
                22,
                Column(
                  children: [
                    Padding(
                      padding: const EdgeInsets.all(12),
                      child: SegmentedButton<ThemeMode>(
                        showSelectedIcon: false,
                        segments: const [
                          ButtonSegment(
                            value: ThemeMode.system,
                            label: Text('系统'),
                          ),
                          ButtonSegment(
                            value: ThemeMode.light,
                            label: Text('浅色'),
                          ),
                          ButtonSegment(
                            value: ThemeMode.dark,
                            label: Text('深色'),
                          ),
                        ],
                        selected: {mode},
                        onSelectionChanged: (s) => setMode(s.first),
                      ),
                    ),
                    line(
                      context,
                      'wave',
                      '减少动效',
                      null,
                      trailing: Semantics(
                        container: true,
                        label: '减少动效开关',
                        child: Switch(value: reduce, onChanged: setReduce),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 25),
              Center(
                child: label(
                  'Momentum · Flutter 开发版',
                  size: 13,
                  color: c.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 4),
              Center(child: label('1.10.0-rc.3', size: 12, color: c.outline)),
            ],
          ),
        ),
      ],
    );
  }
}
