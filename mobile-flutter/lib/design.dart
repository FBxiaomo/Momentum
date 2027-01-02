import 'dart:ui' show ImageFilter;

import 'package:material_ui/material_ui.dart';

import 'art.g.dart';
import 'motion.g.dart';

const day = ColorScheme.light(
  primary: Color(0xff7150d5),
  onPrimary: Colors.white,
  secondary: Color(0xffab355c),
  secondaryContainer: Color(0xffefeaff),
  onSecondaryContainer: Color(0xff47336e),
  primaryContainer: Color(0xffefeaff),
  onPrimaryContainer: Color(0xff47336e),
  surface: Colors.white,
  onSurface: Color(0xff21212a),
  surfaceContainerHighest: Color(0xfff0eff5),
  onSurfaceVariant: Color(0xff676575),
  outline: Color(0xff787687),
  outlineVariant: Color(0xffe9e8f0),
  error: Color(0xffb43446),
);
const night = ColorScheme.dark(
  primary: Color(0xffbba7ff),
  onPrimary: Color(0xff301865),
  secondary: Color(0xfff292b5),
  secondaryContainer: Color(0xff382c52),
  onSecondaryContainer: Color(0xffe7dbff),
  primaryContainer: Color(0xff382c52),
  onPrimaryContainer: Color(0xffe7dbff),
  surface: Color(0xff25242a),
  onSurface: Color(0xffeeeaf2),
  surfaceContainerHighest: Color(0xff333137),
  onSurfaceVariant: Color(0xffbfbbcb),
  outline: Color(0xffada9bd),
  outlineVariant: Color(0xff3a3943),
  error: Color(0xffffa8ac),
);
const motionTime = Duration(milliseconds: effectsFastDurationMs);
final track = SpringDescription.withDampingRatio(
  mass: 1,
  stiffness: spatialTrackStiffness.toDouble(),
  ratio: spatialTrackDamping,
);
final spatial = SpringDescription.withDampingRatio(
  mass: 1,
  stiffness: spatialDefaultStiffness.toDouble(),
  ratio: spatialDefaultDamping,
);
final press = SpringDescription.withDampingRatio(
  mass: 1,
  stiffness: spatialFastStiffness.toDouble(),
  ratio: spatialFastDamping,
);
void springTo(
  AnimationController ctrl,
  double to,
  bool reduced, {
  double velocity = 0,
  SpringDescription? spec,
}) {
  if (reduced) {
    ctrl.value = to;
    return;
  }
  ctrl.animateWith(
    ScrollSpringSimulation(spec ?? track, ctrl.value, to, velocity),
  );
}

extension ThemeOf on BuildContext {
  ColorScheme get c => Theme.of(this).colorScheme;
  bool get reduced => MediaQuery.disableAnimationsOf(this);
}

class Tap extends StatefulWidget {
  final VoidCallback onTap;
  final Widget child;
  final String? label;
  const Tap(this.onTap, this.child, {this.label, super.key});
  @override
  State<Tap> createState() => _TapState();
}

class _TapState extends State<Tap> {
  bool held = false;
  void hold(bool v) {
    if (held != v) setState(() => held = v);
  }

  @override
  Widget build(BuildContext context) => Semantics(
    container: widget.label != null,
    button: true,
    label: widget.label,
    child: GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: widget.onTap,
      onTapDown: (_) => hold(true),
      onTapUp: (_) => hold(false),
      onTapCancel: () => hold(false),
      child: AnimatedScale(
        scale: held && !context.reduced ? .98 : 1,
        duration: context.reduced ? Duration.zero : motionTime,
        curve: Curves.easeOut,
        child: Opacity(opacity: held ? .72 : 1, child: widget.child),
      ),
    ),
  );
}

Widget label(
  String s, {
  double size = 15,
  Color? color,
  int weight = 400,
  int lines = 1,
  double? height,
  TextAlign? align,
}) => Text(
  s,
  overflow: TextOverflow.ellipsis,
  maxLines: lines,
  textAlign: align,
  style: TextStyle(
    color: color,
    fontWeight: FontWeight.values[(weight / 100).round().clamp(1, 9) - 1],
    fontSize: size,
    height: (height ?? size + 6) / size,
  ),
);
/// 流光磨砂（中性半透明玻璃）：只保留半透明主题底色与柔和纵深阴影，
/// 不叠加紫/玫色光，也不加内沿高光/倒影。以后接入自定义背景时，
/// 底层颜色可透过气泡与悬浮控件显现。
/// 传 blur 时对背后内容做真实磨砂模糊（用于悬浮控件）；气泡默认不模糊以保滚动性能。
/// 仅当调用方显式传 edge（如输入框聚焦描边）时才画边框。
class Frost extends StatelessWidget {
  final double radius;
  final Widget child;
  final Color? edge;
  final double blur;
  const Frost(
    this.radius,
    this.child, {
    this.edge,
    this.blur = 0,
    super.key,
  });

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final radiusValue = BorderRadius.circular(radius);
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: radiusValue,
        color: dark ? const Color(0xA6212124) : const Color(0xB3FFFFFF),
        boxShadow: dark
            ? const [
                BoxShadow(
                  color: Color(0x55000000),
                  blurRadius: 25,
                  spreadRadius: -12,
                  offset: Offset(0, 8),
                ),
              ]
            : const [
                BoxShadow(
                  color: Color(0x2927233b),
                  blurRadius: 24,
                  spreadRadius: -12,
                  offset: Offset(0, 8),
                ),
                BoxShadow(
                  color: Color(0x0527233b),
                  blurRadius: 5,
                  offset: Offset(0, 2),
                ),
              ],
      ),
      child: ClipRRect(
        borderRadius: radiusValue,
        child: blur > 0
            ? BackdropFilter(
                filter: ImageFilter.blur(sigmaX: blur, sigmaY: blur),
                child: Stack(
                  children: [
                    child,
                    if (edge != null)
                      Positioned.fill(
                        child: IgnorePointer(
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                              borderRadius: radiusValue,
                              border: Border.all(color: edge!),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              )
            : Stack(
                children: [
                  child,
                  if (edge != null)
                    Positioned.fill(
                      child: IgnorePointer(
                        child: DecoratedBox(
                          decoration: BoxDecoration(
                            borderRadius: radiusValue,
                            border: Border.all(color: edge!),
                          ),
                        ),
                      ),
                    ),
                ],
              ),
      ),
    );
  }
}

Widget card(Color color, double radius, Widget child, {double lift = 0}) =>
    DecoratedBox(
      decoration: BoxDecoration(
        color: color,
        borderRadius: BorderRadius.circular(radius),
        boxShadow: lift > 0
            ? [
                BoxShadow(
                  color: const Color(0x12292255),
                  blurRadius: 2 + lift * 2,
                  offset: Offset(0, lift * .55),
                ),
              ]
            : null,
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(radius),
        child: child,
      ),
    );
void stroke(Canvas canvas, String id, Color tint, double width) {
  canvas.drawPath(
    drawings[id]!,
    Paint()
      ..color = tint
      ..strokeWidth = width
      ..strokeJoin = StrokeJoin.round
      ..strokeCap = StrokeCap.round
      ..style = PaintingStyle.stroke,
  );
}

class Art extends CustomPainter {
  final String id;
  final Color tint;
  Art(this.id, this.tint);
  @override
  void paint(Canvas canvas, Size size) {
    final s = size.shortestSide;
    if (id == 'cat' || id == 'mascot') {
      canvas.scale(s / 256);
      final fill = id == 'mascot';
      if (fill) {
        canvas.drawPath(
          drawings['cat']!,
          Paint()
            ..shader = const LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xff9d80f4), Color(0xff7952dd), Color(0xffe984ad)],
            ).createShader(const Rect.fromLTRB(62, 40, 190, 212)),
        );
        for (final x in [57.0, 180.0]) {
          canvas.drawOval(
            Rect.fromLTWH(x, 144, 30, 14),
            Paint()..color = const Color(0x77ffb6da),
          );
        }
      } else {
        stroke(canvas, 'cat', tint, 16);
      }
      final face = fill ? Colors.white : tint;
      for (final x in [96.0, 169.0]) {
        canvas.drawCircle(
          Offset(x, 127),
          fill ? 11 : 13,
          Paint()..color = face,
        );
      }
      stroke(canvas, 'catFace', face, fill ? 10 : 13);
    } else {
      canvas.scale(s / 24);
      stroke(canvas, id, tint, id == 'more' || id == 'wave' ? 3.2 : 1.75);
    }
  }

  @override
  bool shouldRepaint(Art old) => old.id != id || old.tint != tint;
}

class Glyph extends StatelessWidget {
  final String id;
  final double size;
  final Color? tint;
  const Glyph(this.id, [this.size = 22, this.tint]);
  @override
  Widget build(BuildContext context) => CustomPaint(
    size: Size.square(size),
    painter: Art(id, tint ?? context.c.onSurface),
  );
}

Widget action(
  String icon,
  String title,
  VoidCallback tap, {
  double size = 22,
  Color? color,
}) => Tap(
  tap,
  SizedBox.square(
    dimension: 48,
    child: Center(child: Glyph(icon, size, color)),
  ),
  label: title,
);

class Header extends StatelessWidget {
  final String title, lead, trail;
  final String? sub;
  final VoidCallback? onTitle;
  final VoidCallback left, right;
  const Header(
    this.title,
    this.lead,
    this.left,
    this.trail,
    this.right, {
    this.sub,
    this.onTitle,
    super.key,
  });
  @override
  Widget build(BuildContext context) => SizedBox(
    height: 62,
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 10),
      child: Row(
        children: [
          Frost(
            24,
            action(
              lead,
              lead == 'menu'
                  ? '浏览项目'
                  : lead == 'desktop'
                  ? '设备管理'
                  : '返回',
              left,
            ),
            blur: 18,
          ),
          Expanded(
            child: GestureDetector(
              onTap: onTitle,
              behavior: HitTestBehavior.opaque,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 9),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    label(title, size: sub == null ? 18 : 16, weight: 650),
                    if (sub != null)
                      label(
                        sub!,
                        size: 12,
                        color: context.c.onSurfaceVariant,
                        height: 17,
                      ),
                  ],
                ),
              ),
            ),
          ),
          Frost(
            24,
            action(
              trail,
              trail == 'more'
                  ? '更多操作'
                  : trail == 'menu'
                  ? '浏览项目'
                  : trail == 'scan'
                  ? '连接电脑'
                  : '新建会话',
              right,
            ),
            blur: 18,
          ),
        ],
      ),
    ),
  );
}

class MorphPainter extends CustomPainter {
  final Animation<double> signal;
  final Color tint;
  MorphPainter(this.signal, this.tint) : super(repaint: signal);
  @override
  void paint(Canvas canvas, Size s) {
    final f = signal.value.clamp(0.0, 1.0);
    double pt(int i) =>
        ((sendPath[i] * (1 - f) + stopPath[i] * f - 16) * (.84 + f * .22) +
            16) *
        s.width /
        32;
    final p = Path()..moveTo(pt(0), pt(1));
    int i = 2;
    while (i < sendPath.length) {
      p.quadraticBezierTo(pt(i), pt(i + 1), pt(i + 2), pt(i + 3));
      i += 4;
      if (i < sendPath.length) {
        p.lineTo(pt(i), pt(i + 1));
        i += 2;
      }
    }
    p.close();
    canvas.drawPath(p, Paint()..color = tint);
  }

  @override
  bool shouldRepaint(MorphPainter old) =>
      tint != old.tint || signal != old.signal;
}

class Send extends StatefulWidget {
  final bool stop, enabled;
  final VoidCallback submit;
  const Send(this.stop, this.enabled, this.submit, {super.key});
  @override
  State<Send> createState() => _Send();
}

class _Send extends State<Send> with SingleTickerProviderStateMixin {
  late final p = AnimationController.unbounded(
    vsync: this,
    value: widget.stop ? 1 : 0,
  );
  @override
  void didUpdateWidget(Send old) {
    super.didUpdateWidget(old);
    if (old.stop != widget.stop)
      springTo(p, widget.stop ? 1 : 0, MediaQuery.disableAnimationsOf(context));
  }

  @override
  void dispose() {
    p.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.c;
    final shape = SizedBox.square(
      dimension: 48,
      child: Center(
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: widget.enabled ? c.primary : c.surfaceContainerHighest,
            shape: BoxShape.circle,
          ),
          child: CustomPaint(
            size: const Size.square(42),
            painter: MorphPainter(p, widget.enabled ? c.onPrimary : c.outline),
          ),
        ),
      ),
    );
    final name = widget.stop ? '停止' : '发送';
    return widget.enabled
        ? Tap(widget.submit, shape, label: name)
        : Semantics(button: true, enabled: false, label: name, child: shape);
  }
}
