import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:momentum_mobile/chat.dart';
import 'package:momentum_mobile/design.dart';
import 'package:momentum_mobile/dock.dart';
import 'package:momentum_mobile/markdown.dart';
import 'package:momentum_mobile/phone.dart';
import 'package:momentum_mobile/workspace.dart';
import 'package:momentum_mobile/editor.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('local.test.mock');
  late Phone p;
  final commands = <MethodCall>[];
  setUp(() {
    commands.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          commands.add(call);
          return null;
        });
    p = Phone(channel: channel);
  });
  tearDown(() {
    p.dispose();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null);
  });

  test('会话直接进入更多时没有空白或中间页，反向与抓取接续当前画面', () {
    for (final (from, to) in [(0.0, 2), (2.0, 0)]) {
      final path = PageTravel(from, PageEdges.at(from), to);
      for (int index = 0; index <= 100; index++) {
        final p = from + (to - from) * index / 100;
        final middle = path.at(p);
        expect(middle.first, middle.second);
        final next = PageTravel(p, middle, from.toInt()).at(p);
        expect(next.first, closeTo(middle.first, .0001));
        expect(next.second, closeTo(middle.second, .0001));
        final grabbed = PageTravel(p, middle);
        expect(grabbed.at(p).first, closeTo(middle.first, .0001));
        for (final x in [0.0, .5, 1.0, 1.5, 2.0]) {
          final frame = grabbed.at(x);
          final spans = [for (int i = 0; i < 3; i++) frame.segment(i)];
          expect(
            spans.every((s) => s.$2 >= s.$1 && s.$1 >= 0 && s.$2 <= 1),
            isTrue,
          );
          expect(
            spans.fold<double>(0, (sum, s) => sum + s.$2 - s.$1),
            closeTo(1, .0001),
          );
        }
      }
    }
  });

  test('代码围栏保留大小写、缩进和空行，流式输入时也能展示', () {
    final sample = messageParts(
      '结果\n\n~~~dart\n  var Result = 1;\n\n~~~\n\n下一个问题',
    );
    expect(sample.map((v) => v.text), ['结果', '  var Result = 1;\n', '下一个问题']);
    expect(sample[1].language, 'dart');
    expect(messageParts('```\nabc').single.text, 'abc');
    expect(messageParts('````\n```\n````').single.text, '```');
  });

  testWidgets('统计缺失时没有伪进度，收到上下文事件之后才显示容量', (tester) async {
    p.receive({
      'home': {'online': true, 'access': 1},
      'chat': {'project': 'p', 'id': 's', 'view': 1, 'access': 1},
    });
    await tester.pumpWidget(
      MaterialApp(home: Scaffold(body: Stats(p, p.owner))),
    );
    expect(find.text('暂未上报'), findsOneWidget);
    expect(find.byType(LinearProgressIndicator), findsNothing);
    p.receive({
      'chat': {
        ...p.chat!,
        'usage': {'tokens': 48000, 'contextWindow': 128000},
      },
    });
    await tester.pump();
    expect(find.text('37.5%'), findsOneWidget);
    expect(find.text('80,000'), findsOneWidget);
    expect(
      tester
          .widget<LinearProgressIndicator>(find.byType(LinearProgressIndicator))
          .value,
      .375,
    );
    await tester.pumpWidget(const SizedBox());
  });

  test('草稿按设备、项目和会话隔离；迟到回执不覆盖本地输入', () {
    p.receive({
      'home': {'online': true, 'access': 1},
      'chat': {'project': 'p', 'id': 's', 'view': 1, 'access': 1},
      'draft': '海边',
      'revision': 0,
    });
    p.edit('海边散步');
    p.receive({'draft': '海边', 'revision': 0});
    expect(p.draft.value, '海边散步');
    p.receive({
      'chat': {'project': 'p', 'id': 't', 'view': 2, 'access': 1},
      'draft': '旧城',
      'revision': 1,
    });
    expect(p.draft.value, '旧城');
    expect(p.address['id'], 't');
  });
  test('快切、断开和撤权时不串流，不保留 Mlin 正文', () {
    p.receive({
      'home': {'online': true, 'access': 1},
      'chat': {'id': 'a', 'project': 'p', 'view': 1, 'access': 1},
      'history': [
        {'text': 'A'},
      ],
      'assistant': {
        'granted': true,
        'messages': [
          {'text': 'B'},
        ],
      },
      'mlinDraft': 'draft',
    });
    p.receive({
      'reply': {
        'id': 'a',
        'project': 'p',
        'view': 1,
        'access': 1,
        'text': 'A++',
      },
    });
    expect(p.reply.value['text'], 'A++');
    p.receive({
      'chat': {'id': 'b', 'project': 'p', 'view': 2, 'access': 1},
      'history': [
        {'text': 'B'},
      ],
    });
    p.receive({
      'reply': {
        'id': 'a',
        'project': 'p',
        'view': 1,
        'access': 1,
        'text': 'A+++',
      },
    });
    expect(p.reply.value, isEmpty);
    expect(p.history.single['text'], 'B');
    p.receive({
      'home': {'online': false, 'paired': false, 'access': 2},
      'chat': null,
      'assistant': {'granted': false},
    });
    expect(p.history, isEmpty);
    expect(p.mlinDraft.value, isEmpty);
    expect(p.assistant.rows('messages'), isEmpty);
  });
  test('只把较早的历史接到阅读窗口，保留已显示的消息', () {
    final fixed = <Fields>[
      {'id': 'b', 'text': 'original'},
    ];
    final merged = mergeReadingWindow(fixed, [
      {'id': 'a'},
      {'id': 'b', 'text': 'later'},
      {'id': 'c'},
    ]);
    expect(merged.length, 2);
    expect(merged.last['text'], 'original');
  });
  test('回到底部按钮离开底部半屏才显示，回到 80px 内收起', () {
    // 视口 800：超过 400 显示；80 以内收起；中间区间保持原状态。
    expect(showJumpButton(visible: false, offset: 0, viewport: 800), isFalse);
    expect(showJumpButton(visible: false, offset: 401, viewport: 800), isTrue);
    expect(showJumpButton(visible: false, offset: 400, viewport: 800), isFalse);
    expect(showJumpButton(visible: true, offset: 80, viewport: 800), isFalse);
    expect(showJumpButton(visible: true, offset: 81, viewport: 800), isTrue);
    expect(showJumpButton(visible: false, offset: 200, viewport: 800), isFalse);
    expect(showJumpButton(visible: true, offset: 200, viewport: 800), isTrue);
    expect(showJumpButton(visible: true, offset: 0, viewport: 0), isFalse);
    expect(amount(0), '0');
    expect(amount(null), '—');
    expect(amount(1234567), '1,234,567');
  });
  testWidgets('未配对时没有任何虚构项目，入口包含扫码和从图片配对', (tester) async {
    p.receive({
      'home': {'ready': true, 'paired': false},
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: Home(p, ({bool create = false}) async {}, () {})),
      ),
    );
    expect(find.text('扫描二维码'), findsOneWidget);
    expect(find.text('从图片识别'), findsOneWidget);
    await tester.tap(find.text('从图片识别'));
    await tester.pump();
    expect(commands.single.method, 'pickQr');
  });
  testWidgets('展开调档时保持编辑器和草稿，滑轨松手只发一次', (tester) async {
    p.receive({
      'home': {'online': true, 'access': 1},
      'chat': {
        'project': 'p',
        'id': 's',
        'view': 1,
        'access': 1,
        'model': 'm',
        'modelName': '测试模型',
        'level': 'medium',
        'levelName': '中',
        'levels': [
          {'id': 'low', 'name': '低'},
          {'id': 'medium', 'name': '中'},
          {'id': 'high', 'name': '高'},
        ],
      },
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomCenter,
            child: Composer(p, () {}),
          ),
        ),
      ),
    );
    await tester.tap(find.byType(TextField));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '保留输入');
    await tester.tap(find.text('测试模型'));
    await tester.pumpAndSettle();
    expect(find.text('完成'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '保留输入法的迟到更新');
    await tester.pump();
    expect(find.text('完成'), findsOneWidget);
    final track = find.byWidgetPredicate(
      (w) => w is CustomPaint && w.painter is Rail,
    );
    final rect = tester.getRect(track);
    final touch = await tester.startGesture(rect.center);
    await touch.moveTo(rect.centerRight - const Offset(14, 0));
    await tester.pump();
    expect(commands.where((e) => e.method == 'effort'), isEmpty);
    await touch.up();
    await tester.pumpAndSettle();
    final command = commands.where((e) => e.method == 'effort').single;
    expect((command.arguments as Map<Object?, Object?>)['level'], 'high');
    expect(p.draft.value, '保留输入法的迟到更新');
    await tester.pumpWidget(const SizedBox());
  });

  test('独立草稿包不触发全局通知，并按会话身份、版本与 Mlin 授权严格隔离', () {
    var notifications = 0;
    p.addListener(() => notifications++);
    p.receive({
      'home': {'online': true, 'access': 1},
      'chat': {'project': 'p', 'id': 's', 'view': 1, 'access': 1},
      'assistant': {'granted': true},
    });
    final baseline = notifications;
    p.receive({
      'draftPacket': {
        'access': 1,
        'view': 1,
        'project': 'p',
        'id': 's',
        'text': '你好',
        'revision': 1,
      },
    });
    expect(p.draft.value, '你好');
    expect(notifications, baseline);
    p.edit('你好世界');
    p.receive({
      'draftPacket': {
        'access': 1,
        'view': 1,
        'project': 'p',
        'id': 's',
        'text': '你好',
        'revision': 1,
      },
    });
    expect(p.draft.value, '你好世界');
    p.receive({
      'draftPacket': {
        'access': 1,
        'view': 2,
        'project': 'p',
        'id': 't',
        'text': '下个会话',
        'revision': 2,
      },
    });
    expect(p.draft.value, '你好世界');
    p.receive({
      'chat': {'project': 'p', 'id': 't', 'view': 2, 'access': 1},
    });
    expect(p.draft.value, '下个会话');
    p.receive({
      'draftPacket': {
        'access': 1,
        'view': 1,
        'project': 'p',
        'id': 's',
        'text': '串会话',
        'revision': 99,
      },
    });
    expect(p.draft.value, '下个会话');
    final beforeMlin = notifications;
    p.receive({
      'mlinDraftPacket': {
        'access': 1,
        'granted': true,
        'text': '问 Mlin',
        'revision': 1,
      },
    });
    expect(p.mlinDraft.value, '问 Mlin');
    expect(notifications, beforeMlin);
    p.receive({
      'mlinDraftPacket': {
        'access': 2,
        'granted': true,
        'text': '旧配对',
        'revision': 9,
      },
    });
    expect(p.mlinDraft.value, '问 Mlin');
    p.receive({
      'home': {'online': true, 'access': 1},
      'assistant': {'granted': false},
    });
    expect(p.mlinDraft.value, isEmpty);
    p.receive({
      'mlinDraftPacket': {
        'access': 1,
        'granted': true,
        'text': '撤权后',
        'revision': 10,
      },
    });
    expect(p.mlinDraft.value, isEmpty);
  });

  testWidgets('AnswerText 行内缓存同主题复用并在亮暗切换时更新色值', (tester) async {
    const sample = '- 项\n`code` **bold**';
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(colorScheme: day),
        home: const Scaffold(body: AnswerText(sample, key: ValueKey('light1'))),
      ),
    );
    final lightSpan1 = tester
        .widget<SelectableText>(find.byType(SelectableText))
        .textSpan;
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(colorScheme: day),
        home: const Scaffold(body: AnswerText(sample, key: ValueKey('light2'))),
      ),
    );
    final lightSpan2 = tester
        .widget<SelectableText>(find.byType(SelectableText))
        .textSpan;
    expect(identical(lightSpan1, lightSpan2), isTrue);

    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(colorScheme: night),
        home: const Scaffold(body: AnswerText(sample, key: ValueKey('dark'))),
      ),
    );
    await tester.pumpAndSettle();
    final darkSpan = tester
        .widget<SelectableText>(find.byType(SelectableText))
        .textSpan;
    expect(identical(lightSpan1, darkSpan), isFalse);
    final children = darkSpan!.children!.whereType<TextSpan>().toList();
    expect(
      children.any((s) => s.text == '•  ' && s.style?.color == night.primary),
      isTrue,
    );
    expect(
      children.any(
        (s) =>
            s.text == 'code' &&
            s.style?.backgroundColor == night.primaryContainer,
      ),
      isTrue,
    );
  });

  test('Rail.shouldRepaint 检测 hold 动画实例变化', () {
    const pos = AlwaysStoppedAnimation<double>(0);
    const holdA = AlwaysStoppedAnimation<double>(0);
    const holdB = AlwaysStoppedAnimation<double>(1);
    expect(
      Rail(pos, holdB, 2, day).shouldRepaint(Rail(pos, holdA, 2, day)),
      isTrue,
    );
    expect(
      Rail(pos, holdA, 2, day).shouldRepaint(Rail(pos, holdA, 2, day)),
      isFalse,
    );
  });

  testWidgets('revealPane 隐藏不可见页并保持节点状态，拖出后立即显示', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Stack(
          fit: StackFit.expand,
          children: [revealPane(PageEdges.at(0), 1, const Text('Mlin'))],
        ),
      ),
    );
    expect(tester.widget<Visibility>(find.byType(Visibility)).visible, isFalse);
    expect(find.text('Mlin'), findsNothing);
    expect(find.text('Mlin', skipOffstage: false), findsOneWidget);

    await tester.pumpWidget(
      MaterialApp(
        home: Stack(
          fit: StackFit.expand,
          children: [revealPane(PageEdges.at(0.05), 1, const Text('Mlin'))],
        ),
      ),
    );
    expect(tester.widget<Visibility>(find.byType(Visibility)).visible, isTrue);
    expect(find.text('Mlin'), findsOneWidget);
  });

  testWidgets('空会话收到流式回复时立即隐藏占位并展示回复正文', (tester) async {
    p.receive({
      'home': {'online': true, 'access': 1},
      'chat': {
        'project': 'p',
        'id': 's',
        'view': 1,
        'access': 1,
        'name': '测试',
        'projectName': '项目',
      },
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: Chat(p, () {}, ({bool create = false}) async {})),
      ),
    );
    expect(find.text('开始这段会话'), findsOneWidget);
    p.receive({
      'reply': {
        'project': 'p',
        'id': 's',
        'view': 1,
        'access': 1,
        'text': '第一段流式回复',
      },
    });
    await tester.pump();
    expect(find.text('开始这段会话'), findsNothing);
    expect(
      find.byWidgetPredicate(
        (w) => w is SelectableText && w.data == '第一段流式回复',
      ),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox());
  });
}
