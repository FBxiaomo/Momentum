import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import 'design.dart';

const tabs = ['会话', 'Mlin', '更多'];

/// 悬浮 Dock 需要页面避让的高度：Dock 本体 66 + 上下留白 20，键盘弹出时 Dock 隐藏。
/// 页面滚动内容与输入区据此让出底部空间，让 Dock 浮在内容上方而不遮挡操作。
double dockClearance(BuildContext context) {
  final m = MediaQuery.of(context);
  return m.viewInsets.bottom > m.viewPadding.bottom ? 0 : 86;
}

/// 两个分界点划出三页可见区域。点按跨页时，两个边界一起移动，
/// 因此不会在会话和更多之间露出 Mlin 的内容。
class PageEdges {
  final double first;
  final double second;
  const PageEdges(this.first, this.second);

  factory PageEdges.at(double position) =>
      PageEdges((1 - position).clamp(0.0, 1.0), (2 - position).clamp(0.0, 1.0));

  PageEdges toward(PageEdges target, double amount) {
    final t = amount.clamp(0.0, 1.0);
    if (t == 1) return target;
    return PageEdges(
      first + (target.first - first) * t,
      second + (target.second - second) * t,
    );
  }

  (double, double) segment(int index) => switch (index) {
    0 => (0.0, first),
    1 => (first, second),
    _ => (second, 1.0),
  };
}

class PageTravel {
  final double start;
  final PageEdges edges;
  final int? target;
  const PageTravel(this.start, this.edges, [this.target]);

  PageEdges at(double x) {
    // 抓住尚未停稳的滑块时，从当前画面接续，越过下一格后继续逐格跟手。
    final to = target ?? (x > start ? start.floor() + 1 : start.ceil() - 1);
    if (target == null && ((x > start && x >= to) || (x < start && x <= to))) {
      return PageEdges.at(x);
    }
    if ((to - start).abs() < .0001) return PageEdges.at(to.toDouble());
    return edges.toward(
      PageEdges.at(to.toDouble()),
      (x - start) / (to - start),
    );
  }
}

class _PaneClip extends CustomClipper<Rect> {
  final double left;
  final double right;
  const _PaneClip(this.left, this.right);

  @override
  Rect getClip(Size size) => Rect.fromLTRB(
    (size.width * left).roundToDouble(),
    0,
    (size.width * right).roundToDouble(),
    size.height,
  );
  @override
  bool shouldReclip(_PaneClip old) => old.left != left || old.right != right;
}

Widget revealPane(PageEdges edges, int index, Widget child) {
  final (left, right) = edges.segment(index);
  final shown = right > left;
  // 不可见页切到 Offstage 跳过无效合成；内层 TickerMode 继续暂停隐藏页 ticker，避免后台耗电。
  return Visibility(
    visible: shown,
    maintainState: true,
    maintainAnimation: true,
    maintainSize: false,
    child: ClipRect(
      clipper: _PaneClip(left, right),
      child: FractionalTranslation(
        translation: Offset(left + right - 1, 0),
        child: TickerMode(enabled: shown, child: child),
      ),
    ),
  );
}

class _DockPillPainter extends CustomPainter {
  final Animation<double> position;
  final Animation<double> press;
  final Color color;
  final double cell;
  final bool reduce;
  final Paint _paint;

  _DockPillPainter({
    required this.position,
    required this.press,
    required this.color,
    required this.cell,
    required this.reduce,
    required Listenable repaint,
  }) : _paint = Paint()..color = color,
       super(repaint: repaint);

  @override
  void paint(Canvas canvas, Size size) {
    final p = position.value.clamp(0.0, 2.0);
    final width = cell * (.92 + (reduce ? 0 : .24 * (p - p.round()).abs()));
    final high = size.height * (.94 + .035 * press.value);
    final rect = Rect.fromCenter(
      center: Offset((p + .5) * cell, size.height / 2),
      width: width,
      height: high,
    );
    canvas.drawRRect(
      RRect.fromRectAndRadius(rect, const Radius.circular(30)),
      _paint,
    );
  }

  @override
  bool shouldRepaint(_DockPillPainter old) =>
      old.position != position ||
      old.press != press ||
      old.color != color ||
      old.cell != cell ||
      old.reduce != reduce;
}

class _DockTab extends StatelessWidget {
  final int index;
  final bool selected;
  final Color primary;
  final Color onSurfaceVariant;
  final bool reduce;

  const _DockTab({
    required this.index,
    required this.selected,
    required this.primary,
    required this.onSurfaceVariant,
    required this.reduce,
  });

  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<Color?>(
    tween: ColorTween(end: selected ? primary : onSurfaceVariant),
    duration: reduce ? Duration.zero : motionTime,
    builder: (ctx, color, _) => Column(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Glyph(
          const ['home', 'cat', 'grid'][index],
          index == 1 ? 24 : 22,
          color,
        ),
        label(
          tabs[index],
          size: 11,
          height: 16,
          color: color,
          weight: selected ? 650 : 500,
        ),
      ],
    ),
  );
}

class Dock extends StatefulWidget {
  final AnimationController position;
  final int tab;
  final void Function(int, double, {bool tap}) select;
  final VoidCallback beginDrag;
  const Dock(this.position, this.tab, this.select, this.beginDrag, {super.key});
  @override
  State<Dock> createState() => _Dock();
}

class _Dock extends State<Dock> with TickerProviderStateMixin {
  late final follow = createTicker(tick);
  late final pressAnim = AnimationController.unbounded(vsync: this);
  late final tipOpacity = AnimationController(
    vsync: this,
    duration: motionTime,
    value: 0,
  );
  late final labelPosition = ValueNotifier<double>(widget.position.value);
  late final activeTab = ValueNotifier<int>(widget.tab);
  late final Listenable pillRepaint = Listenable.merge([
    widget.position,
    pressAnim,
  ]);
  double start = 0, previous = 0, speed = 0;
  int lastUs = 0;
  Duration previousTick = Duration.zero;
  Duration end = Duration.zero;
  bool moving = false, tip = false;
  int? pointer;

  void syncActiveTab(int index) {
    final clamped = index.clamp(0, 2);
    if (activeTab.value != clamped) activeTab.value = clamped;
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (context.reduced) {
      tipOpacity.duration = Duration.zero;
      if (tip || tipOpacity.value != 0) {
        tip = false;
        tipOpacity.value = 0;
      }
      if (follow.isActive) follow.stop();
    } else {
      tipOpacity.duration = motionTime;
    }
  }

  @override
  void didUpdateWidget(Dock old) {
    super.didUpdateWidget(old);
    if (!moving) syncActiveTab(widget.tab);
  }

  void tick(Duration t) {
    final k = 1 - math.exp(-(t - previousTick).inMicroseconds / 44000);
    previousTick = t;
    labelPosition.value += (widget.position.value - labelPosition.value) * k;
    if (!moving && t >= end) {
      follow.stop();
      if (mounted && tip) {
        tip = false;
        if (context.reduced) {
          tipOpacity.duration = Duration.zero;
          tipOpacity.value = 0;
        } else {
          tipOpacity.duration = motionTime;
          tipOpacity.reverse();
        }
      }
    }
  }

  void showLabel() {
    if (context.reduced) {
      tip = false;
      tipOpacity.duration = Duration.zero;
      tipOpacity.value = 0;
      if (follow.isActive) follow.stop();
      return;
    }
    if (!follow.isActive) {
      previousTick = Duration.zero;
      follow.start();
    }
    if (!tip) {
      tip = true;
      tipOpacity.duration = motionTime;
      tipOpacity.forward();
    }
    end = previousTick + const Duration(milliseconds: 490);
  }

  void handle(PointerEvent e, double cell) {
    if (e is PointerDownEvent) {
      if (pointer != null) return;
      pointer = e.pointer;
      start = e.localPosition.dx;
      previous = start;
      speed = 0;
      lastUs = e.timeStamp.inMicroseconds;
      return;
    }
    if (e.pointer != pointer) return;
    final x = e.localPosition.dx;
    final p = (x / cell - .5).clamp(0.0, 2.0);
    final delta = e.timeStamp.inMicroseconds - lastUs;
    if (delta > 80000)
      speed = 0;
    else if (delta > 0 && x != previous)
      speed = .7 * speed + .3 * (x - previous) * 1e6 / cell / delta;
    previous = x;
    lastUs = e.timeStamp.inMicroseconds;
    if (!moving && (x - start).abs() > 8) {
      moving = true;
      widget.beginDrag();
      if (!context.reduced) showLabel();
      springTo(pressAnim, 1, context.reduced, spec: press);
    }
    if (moving) {
      widget.position.value = p;
      syncActiveTab(p.round());
    }
    if (e is PointerUpEvent || e is PointerCancelEvent) {
      final good =
          e is PointerUpEvent &&
          e.localPosition.dy >= -56 &&
          e.localPosition.dy <= 112;
      if (good || moving) {
        final target = good
            ? (p + (moving ? (speed * .035).clamp(-.14, .14) : 0)).round()
            : widget.tab;
        syncActiveTab(target);
        widget.select(target, good && moving ? speed : 0, tap: !moving);
        if (moving && !context.reduced) showLabel();
      }
      pointer = null;
      moving = false;
      springTo(pressAnim, 0, context.reduced, spec: press);
    }
  }

  @override
  void dispose() {
    follow.dispose();
    pressAnim.dispose();
    tipOpacity.dispose();
    labelPosition.dispose();
    activeTab.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.c;
    final reduce = context.reduced;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 17, vertical: 10),
      child: SizedBox(
        height: 66,
        child: LayoutBuilder(
          builder: (ctx, b) {
            final cell = (b.maxWidth - 10) / 3;
            void read(PointerEvent e) => handle(e, cell);
            return Stack(
              clipBehavior: Clip.none,
              children: [
                Positioned.fill(
                  // 外层隔离圆角裁剪与大阴影底板，内层隔离每帧胶囊与图标缩放重绘。
                  child: RepaintBoundary(
                    child: Frost(
                      36,
                      blur: 22,
                      Padding(
                        padding: const EdgeInsets.all(5),
                        child: Listener(
                          behavior: HitTestBehavior.opaque,
                          onPointerDown: read,
                          onPointerMove: read,
                          onPointerUp: read,
                          onPointerCancel: read,
                          child: RepaintBoundary(
                            child: Stack(
                              fit: StackFit.expand,
                              children: [
                                Positioned.fill(
                                  child: RepaintBoundary(
                                    child: CustomPaint(
                                      painter: _DockPillPainter(
                                        position: widget.position,
                                        press: pressAnim,
                                        color: c.primaryContainer,
                                        cell: cell,
                                        reduce: reduce,
                                        repaint: pillRepaint,
                                      ),
                                    ),
                                  ),
                                ),
                                Row(
                                  children: [
                                    for (int i = 0; i < 3; i++)
                                      Expanded(
                                        child: Semantics(
                                          label: tabs[i],
                                          selected: widget.tab == i,
                                          button: true,
                                          onTap: () =>
                                              widget.select(i, 0, tap: true),
                                          child: ExcludeSemantics(
                                            child: reduce
                                                ? ValueListenableBuilder<int>(
                                                    valueListenable: activeTab,
                                                    builder: (ctx, active, _) =>
                                                        _DockTab(
                                                          index: i,
                                                          selected: active == i,
                                                          primary: c.primary,
                                                          onSurfaceVariant: c
                                                              .onSurfaceVariant,
                                                          reduce: reduce,
                                                        ),
                                                  )
                                                : AnimatedBuilder(
                                                    animation: pillRepaint,
                                                    child:
                                                        ValueListenableBuilder<
                                                          int
                                                        >(
                                                          valueListenable:
                                                              activeTab,
                                                          builder:
                                                              (
                                                                ctx,
                                                                active,
                                                                _,
                                                              ) => _DockTab(
                                                                index: i,
                                                                selected:
                                                                    active == i,
                                                                primary:
                                                                    c.primary,
                                                                onSurfaceVariant:
                                                                    c.onSurfaceVariant,
                                                                reduce: reduce,
                                                              ),
                                                        ),
                                                    builder: (ctx, child) {
                                                      final p = widget
                                                          .position
                                                          .value
                                                          .clamp(0.0, 2.0);
                                                      return Transform.scale(
                                                        scale:
                                                            1 +
                                                            .09 *
                                                                pressAnim
                                                                    .value *
                                                                (1 - (p - i).abs())
                                                                    .clamp(
                                                                      0,
                                                                      1,
                                                                    ),
                                                        child: child,
                                                      );
                                                    },
                                                  ),
                                          ),
                                        ),
                                      ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
                Positioned(
                  left: 5,
                  right: 5,
                  top: -38,
                  child: IgnorePointer(
                    child: ExcludeSemantics(
                      child: FadeTransition(
                        opacity: tipOpacity,
                        child: ValueListenableBuilder<double>(
                          valueListenable: labelPosition,
                          child: Center(
                            child: card(
                              c.onSurface,
                              22,
                              Padding(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 13,
                                  vertical: 5,
                                ),
                                child: ValueListenableBuilder<int>(
                                  valueListenable: activeTab,
                                  builder: (ctx, active, _) => label(
                                    tabs[active],
                                    size: 12,
                                    color: c.surface,
                                    weight: 600,
                                  ),
                                ),
                              ),
                            ),
                          ),
                          builder: (ctx, l, child) => Transform.translate(
                            offset: Offset((l - 1) * cell, 0),
                            child: child,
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
      ),
    );
  }
}
