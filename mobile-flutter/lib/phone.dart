import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

typedef Fields = Map<String, Object?>;

Fields fields(Object? raw) {
  if (raw is! Map<Object?, Object?>) return const {};
  return {
    for (final e in raw.entries)
      if (e.key is String) e.key as String: e.value,
  };
}

extension ReadFields on Fields {
  String str(String key, [String fallback = '']) =>
      this[key] is String ? this[key] as String : fallback;
  bool yes(String key) => this[key] == true;
  int numOf(String key) => (this[key] as num?)?.toInt() ?? 0;
  Fields obj(String key) => fields(this[key]);
  List<Fields> rows(String key) {
    final value = this[key];
    return value is List<Object?>
        ? value.map(fields).toList(growable: false)
        : const [];
  }
}

class DraftPort extends ValueNotifier<String> {
  DraftPort() : super('');
  int _local = 0;
  int _confirmed = 0;
  int edit(String text) {
    value = text;
    return ++_local;
  }

  void receive(String text, int revision, {required bool reset}) {
    if (!reset && (revision < _local || revision < _confirmed)) return;
    _local = revision;
    _confirmed = revision;
    value = text;
  }
}

class Phone extends ChangeNotifier {
  Phone({MethodChannel? channel})
    : _actions = channel ?? const MethodChannel('com.momentum/phone.actions');
  final MethodChannel _actions;
  StreamSubscription<Object?>? _stream;
  Fields home = const {};
  Fields? chat;
  Fields assistant = const {};
  List<Fields> models = const [];
  List<Fields> history = const [];
  final reply = ValueNotifier<Fields>(const {});
  final draft = DraftPort(), mlinDraft = DraftPort();
  final alert = ValueNotifier<String?>(null);
  int openRequest = 0;
  bool _closed = false;
  Fields? _pendingReply;
  Fields? _pendingDraft;
  String? _lastError;
  bool get connected => home.yes('online');
  bool get paired => home.yes('paired');
  bool get canOpen => home.yes('canOpen') && !home.yes('picking');
  int get access => home.numOf('access');
  String get owner =>
      '${chat?.numOf("access")}/${chat?.numOf("view")}/${chat?.str("project")}';
  Fields get address => {
    'access': access,
    'project': chat?.str('project'),
    'id': chat?.str('id'),
    'view': chat?.numOf('view'),
  };
  void listen() {
    _stream = const EventChannel('com.momentum/phone.state')
        .receiveBroadcastStream()
        .listen(
          receive,
          onError: (Object error) {
            warn('与手机服务的连接中断，请重新打开应用');
          },
        );
    unawaited(surface(0, false));
  }

  bool _matches(Fields packet) =>
      chat != null &&
      ['view', 'access', 'project', 'id'].every((k) => packet[k] == chat![k]);

  // 一个变更包里同时替换会话身份、历史和草稿。早到的回复按会话匹配后再显示。
  void receive(Object? event) {
    if (_closed) return;
    final packet = fields(event);
    if (packet.containsKey('reply')) {
      final value = packet.obj('reply');
      if (_matches(value)) {
        _pendingReply = null;
        reply.value = value;
      } else {
        final v = chat?.numOf('view') ?? 0;
        if (value.numOf('access') >= access && value.numOf('view') >= v)
          _pendingReply = value;
      }
      return;
    }
    if (packet.containsKey('draftPacket')) {
      final value = packet.obj('draftPacket');
      if (_matches(value)) {
        _pendingDraft = null;
        draft.receive(value.str('text'), value.numOf('revision'), reset: false);
      } else {
        final v = chat?.numOf('view') ?? 0;
        final currentId = chat?.str('id');
        // 仅暂存更新视图（或新建会话回填 sessionId）的草稿包，避免旧会话草稿串入。
        final isNewerView =
            value.numOf('access') > access ||
            (value.numOf('access') == access &&
                (value.numOf('view') > v ||
                    (value.numOf('view') == v &&
                        currentId == '' &&
                        value.str('id').isNotEmpty)));
        if (isNewerView) _pendingDraft = value;
      }
      return;
    }
    if (packet.containsKey('mlinDraftPacket')) {
      final value = packet.obj('mlinDraftPacket');
      if (value.numOf('access') == access &&
          value.yes('granted') &&
          assistant.yes('granted')) {
        mlinDraft.receive(
          value.str('text'),
          value.numOf('revision'),
          reset: false,
        );
      }
      return;
    }
    final oldOwner = owner;
    final oldAccess = access;
    final oldID = chat?.str('id');
    if (packet.containsKey('home')) home = packet.obj('home');
    if (packet.containsKey('chat'))
      chat = packet['chat'] == null ? null : packet.obj('chat');
    if (packet.containsKey('assistant')) assistant = packet.obj('assistant');
    if (packet.containsKey('catalog')) models = packet.rows('catalog');
    if (packet.containsKey('history')) history = packet.rows('history');
    if (packet.yes('openChat')) openRequest++;
    final reset = oldOwner != owner || oldAccess != access;
    if (reset ||
        oldID != chat?.str('id') ||
        !connected ||
        chat?.str('unavailable').isNotEmpty == true) {
      final pending = _pendingReply;
      _pendingReply = null;
      reply.value = connected && pending != null && _matches(pending)
          ? pending
          : const {};
      if (!packet.containsKey('history') && reset) history = const [];
    }
    if (reset || packet.containsKey('draft')) {
      final baseText = packet.str('draft');
      final baseRev = packet.numOf('revision');
      final pendingDraft = _pendingDraft;
      if (pendingDraft != null && _matches(pendingDraft)) {
        _pendingDraft = null;
        if (!packet.containsKey('draft') ||
            pendingDraft.numOf('revision') >= baseRev) {
          draft.receive(
            pendingDraft.str('text'),
            pendingDraft.numOf('revision'),
            reset: reset,
          );
        } else {
          draft.receive(baseText, baseRev, reset: reset);
        }
      } else {
        if (reset) _pendingDraft = null;
        draft.receive(baseText, baseRev, reset: reset);
      }
    } else if (oldID != chat?.str('id')) {
      final pendingDraft = _pendingDraft;
      _pendingDraft = null;
      if (pendingDraft != null && _matches(pendingDraft)) {
        draft.receive(
          pendingDraft.str('text'),
          pendingDraft.numOf('revision'),
          reset: false,
        );
      }
    }
    if (!assistant.yes('granted') ||
        oldAccess != access ||
        packet.containsKey('mlinDraft')) {
      mlinDraft.receive(
        assistant.yes('granted') ? packet.str('mlinDraft') : '',
        packet.numOf('mlinRevision'),
        reset: oldAccess != access || !assistant.yes('granted'),
      );
    }
    final message = home.str('error');
    if (message.isNotEmpty && message != _lastError) {
      warn(message);
      unawaited(call('dismissError'));
    }
    _lastError = message;
    if (packet.keys.any(
      (k) =>
          !const {'draft', 'revision', 'mlinDraft', 'mlinRevision'}.contains(k),
    ))
      notifyListeners();
  }

  void warn(String text) {
    if (_closed) return;
    alert.value = null;
    alert.value = text;
  }

  Future<Object?> call(String method, [Fields args = const {}]) async {
    if (_closed) return null;
    final before = access;
    try {
      return await _actions.invokeMethod<Object?>(method, {
        'access': before,
        ...args,
      });
    } on PlatformException catch (e) {
      if (before == access &&
          method != 'draft' &&
          method != 'mlinDraft' &&
          e.code != 'CANCELLED') {
        warn(e.message ?? '电脑暂时没有响应，请重试');
      }
      return false;
    } on MissingPluginException {
      warn('请在 Android 开发版中使用此功能');
      return false;
    }
  }

  Future<void> surface(int tab, bool drawer) async {
    await call('visibility', {'tab': tab, 'drawer': drawer});
  }

  Future<bool> open(String project, String id) async {
    if (!canOpen) return false;
    return await call('open', {'project': project, 'id': id}) != false;
  }

  Future<Object?> session(String command, [Fields extra = const {}]) {
    if (chat == null) return Future<Object?>.value(false);
    return call(command, {...address, ...extra});
  }

  void edit(String value, {bool mlin = false}) {
    final input = mlin ? mlinDraft : draft;
    int at = 0;
    while (at < input.value.length &&
        at < value.length &&
        input.value.codeUnitAt(at) == value.codeUnitAt(at)) {
      at++;
    }
    final revision = input.edit(value);
    final args = {'text': value, 'revision': revision, 'from': at};
    unawaited(mlin ? call('mlinDraft', args) : session('draft', args));
  }

  @override
  void dispose() {
    _closed = true;
    unawaited(_stream?.cancel());
    draft.dispose();
    mlinDraft.dispose();
    reply.dispose();
    alert.dispose();
    super.dispose();
  }
}
