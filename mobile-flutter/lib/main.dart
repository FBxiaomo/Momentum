import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'phone.dart';
import 'design.dart';
import 'dock.dart';
import 'workspace.dart';
import 'chat.dart';
import 'assistant.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  final phone = Phone();
  final saved = fields(await phone.call('appearance'));
  runApp(MomentumPhone(phone, saved));
}

class MomentumPhone extends StatefulWidget {
  final Phone phone;
  final Fields saved;
  const MomentumPhone(this.phone, this.saved, {super.key});
  @override
  State<MomentumPhone> createState() => _MomentumPhone();
}

class _MomentumPhone extends State<MomentumPhone> {
  Phone get phone => widget.phone;
  final messenger = GlobalKey<ScaffoldMessengerState>();
  late ThemeMode mode = ThemeMode.values.firstWhere(
    (option) => option.name == widget.saved.str('mode'),
    orElse: () => ThemeMode.system,
  );
  late bool reduce = widget.saved.yes('reduced');

  void updateAppearance(ThemeMode next, bool reduced) {
    setState(() {
      mode = next;
      reduce = reduced;
    });
    unawaited(
      phone.call('updateAppearance', {'mode': mode.name, 'reduced': reduce}),
    );
  }

  @override
  void initState() {
    super.initState();
    phone.alert.addListener(showNotice);
    phone.listen();
  }

  void showNotice() {
    final text = phone.alert.value;
    if (text == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      messenger.currentState
        ?..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            behavior: SnackBarBehavior.floating,
            content: Text(text, maxLines: 5, overflow: TextOverflow.ellipsis),
          ),
        );
    });
  }

  @override
  void dispose() {
    phone.alert.removeListener(showNotice);
    phone.dispose();
    super.dispose();
  }

  ThemeData palette(ColorScheme c, Color background) => ThemeData(
    useMaterial3: true,
    colorScheme: c,
    scaffoldBackgroundColor: background,
    textTheme: Typography.material2021().black.apply(
      bodyColor: c.onSurface,
      displayColor: c.onSurface,
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: c.surfaceContainerHighest,
      border: OutlineInputBorder(
        borderSide: BorderSide.none,
        borderRadius: BorderRadius.circular(16),
      ),
    ),
  );
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Momentum',
    debugShowCheckedModeBanner: false,
    scaffoldMessengerKey: messenger,
    theme: palette(day, const Color(0xfff7f7fb)),
    darkTheme: palette(night, const Color(0xff17161b)),
    themeMode: mode,
    themeAnimationDuration: Duration.zero,
    builder: (ctx, child) => MediaQuery(
      data: MediaQuery.of(ctx).copyWith(
        disableAnimations: reduce || MediaQuery.disableAnimationsOf(ctx),
      ),
      child: child!,
    ),
    home: Shell(
      phone,
      mode,
      reduce,
      (m) => updateAppearance(m, reduce),
      (v) => updateAppearance(mode, v),
    ),
  );
}

class Shell extends StatefulWidget {
  final Phone phone;
  final ThemeMode theme;
  final bool reduce;
  final ValueChanged<ThemeMode> setTheme;
  final ValueChanged<bool> setMotion;
  const Shell(
    this.phone,
    this.theme,
    this.reduce,
    this.setTheme,
    this.setMotion, {
    super.key,
  });
  @override
  State<Shell> createState() => _Shell();
}

class _Shell extends State<Shell> with SingleTickerProviderStateMixin {
  late final position = AnimationController.unbounded(vsync: this);
  Phone get phone => widget.phone;
  int tab = 0, notice = 0;
  PageTravel? travel;
  PageEdges get visiblePages =>
      travel?.at(position.value) ?? PageEdges.at(position.value);

  void beginDrag() {
    travel = PageTravel(position.value, visiblePages);
  }

  bool drawer = false;
  String? previous;
  int? access;

  @override
  void initState() {
    super.initState();
    phone.addListener(refresh);
  }

  @override
  void dispose() {
    position.dispose();
    phone.removeListener(refresh);
    super.dispose();
  }

  void refresh() {
    if (!mounted) return;
    final old = previous;
    previous = phone.chat == null ? null : phone.owner;
    final reset = access != null && access != phone.access;
    access = phone.access;
    if (reset || (old != null && old != previous)) {
      FocusManager.instance.primaryFocus?.unfocus();
      if (!drawer || reset) Navigator.of(context).popUntil((r) => r.isFirst);
    }
    if (reset && !phone.paired) {
      tab = 0;
      travel = null;
      position.value = 0;
      unawaited(phone.surface(0, false));
    }
    if (notice != phone.openRequest) {
      notice = phone.openRequest;
      Navigator.of(context).popUntil((r) => r.isFirst);
      select(0, 0);
    }
    setState(() {});
  }

  void select(int value, double velocity, {bool tap = false}) {
    final next = value.clamp(0, 2);
    if (next == 0 && tab == 0 && phone.chat != null && tap) {
      projects();
      return;
    }
    if (next != tab) FocusManager.instance.primaryFocus?.unfocus();
    travel = PageTravel(position.value, visiblePages, next);
    setState(() => tab = next);
    unawaited(phone.surface(next, drawer));
    springTo(
      position,
      next.toDouble(),
      context.reduced,
      velocity: velocity.clamp(-4.0, 4.0),
    );
  }

  Future<void> projects({bool create = false}) async {
    if (drawer) return;
    if (!phone.paired) {
      select(2, 0);
      return;
    }
    drawer = true;
    unawaited(phone.surface(tab, true));
    try {
      final result = await projectSheet(context, phone, create);
      if (!mounted || result == null) return;
      if (tab != 0) select(0, 0);
      await phone.open(result.project, result.id);
    } finally {
      drawer = false;
      if (mounted) unawaited(phone.surface(tab, false));
    }
  }

  Future<void> back() async {
    FocusManager.instance.primaryFocus?.unfocus();
    if (tab != 0) {
      select(0, 0);
      return;
    }
    if (phone.chat != null) {
      if (phone.chat!.yes('busy') && !phone.chat!.yes('loading')) {
        phone.warn('正在等待电脑确认，请稍候');
        return;
      }
      await phone.session('back');
    }
  }

  @override
  Widget build(BuildContext context) {
    final m = MediaQuery.of(context);
    final c = context.c;
    final dark = c.brightness == Brightness.dark;
    final inset = math.max(m.viewInsets.bottom, m.viewPadding.bottom);
    final cover = m.viewInsets.bottom > m.viewPadding.bottom;
    final reduce = context.reduced;
    final overlay =
        (dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark)
            .copyWith(
              statusBarColor: Colors.transparent,
              systemNavigationBarColor: Colors.transparent,
            );
    final pages = <Widget>[
      if (phone.chat != null)
        Chat(phone, back, projects, key: ValueKey(phone.owner))
      else
        Home(phone, projects, () => select(2, 0)),
      Assistant(phone, () => select(2, 0)),
      More(
        phone,
        widget.theme,
        widget.reduce,
        widget.setTheme,
        widget.setMotion,
        () => select(0, 0),
        projects,
      ),
    ];
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: overlay,
      child: PopScope<Object?>(
        canPop: tab == 0 && phone.chat == null && !cover,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) unawaited(back());
        },
        child: Scaffold(
          resizeToAvoidBottomInset: false,
          body: SafeArea(
            bottom: false,
            child: Padding(
              padding: EdgeInsets.only(bottom: inset),
              child: Stack(
                children: [
                  Positioned.fill(
                    child: Stack(
                      fit: StackFit.expand,
                      clipBehavior: Clip.hardEdge,
                      children: [
                        for (int i = 0; i < pages.length; i++)
                          AnimatedBuilder(
                            animation: position,
                            child: IgnorePointer(
                              ignoring: i != tab,
                              child: ExcludeSemantics(
                                excluding: i != tab,
                                child: Focus(
                                  canRequestFocus: i == tab,
                                  descendantsAreFocusable: i == tab,
                                  child: RepaintBoundary(child: pages[i]),
                                ),
                              ),
                            ),
                            builder: (ctx, child) {
                              return revealPane(
                                reduce
                                    ? PageEdges.at(tab.toDouble())
                                    : visiblePages,
                                i,
                                child!,
                              );
                            },
                          ),
                      ],
                    ),
                  ),
                  if (!cover)
                    Positioned(
                      left: 0,
                      right: 0,
                      bottom: 0,
                      child: Dock(position, tab, select, beginDrag),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
