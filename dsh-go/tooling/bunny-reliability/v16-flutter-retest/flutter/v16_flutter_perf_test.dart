// SPDX-License-Identifier: AGPL-3.0-only
// V16 Flutter message-list / local-refresh offline fixture (extended from
// MCode08's v15-surface perf test; the four MCode08 scenarios keep the same
// synthetic payloads and event timing). Synthetic data only. Counts are
// Flutter test-binding counters, never device FPS or power.
// Retest copy (V16 combined cc5a6d9b): identical scenarios and assertions;
// adds pageBuilds / queueBuilds counters derived from the same rebuild probe
// so whole-page refreshes can be separated from child rebuilds.

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_settings.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

const int kSeed = int.fromEnvironment('V16_SEED', defaultValue: 20261230);
const int kRepeats = int.fromEnvironment('V16_REPEATS', defaultValue: 5);
const int kWarmup = int.fromEnvironment('V16_WARMUP', defaultValue: 1);
const String kOutDir = String.fromEnvironment('V16_OUT', defaultValue: '');
const String kMarker = 'V16FLUTTER|PERF|';

int nowMs() => DateTime.now().millisecondsSinceEpoch;
String _safe(String value) => value.replaceAll(RegExp(r'[^A-Za-z0-9]'), '_');

// ---------------------------------------------------------------------------
// Instrumentation: frame requests, timers, rebuilds. Stack samples are stored
// so every category label can be audited against the raw call site.
// ---------------------------------------------------------------------------

String _topStack(String stack, [int limit = 7]) {
  final lines = stack
      .split('\n')
      .map((l) => l.trim())
      .where((l) => l.isNotEmpty && !l.startsWith('====='))
      .where((l) => !l.contains('_topStack') && !l.contains('_classify'))
      .take(limit)
      .map((l) => l.length > 220 ? l.substring(0, 220) : l);
  return lines.join(' <- ');
}

String classifyTimerStack(String stack) {
  if (stack.contains('editable_text.dart')) return 'cursor';
  if (stack.contains('bunny_permission_panel.dart')) return 'timeout';
  if (stack.contains('bunny_ask_card.dart') || stack.contains('bunny_task_controls.dart')) return 'timeout';
  if (stack.contains('bunny_motion.dart')) return 'animation';
  if (stack.contains('bunny_home.dart')) {
    if (stack.contains('_scheduleTaskInbox') || stack.contains('_poll(') || stack.contains('_poll.') || stack.contains('_refreshTaskInbox') || stack.contains('_loadOlder') || stack.contains('_fetchOlder') || stack.contains('_retryDescriptor') || stack.contains('_recoverState')) {
      return 'polling';
    }
    if (stack.contains('_flash') || stack.contains('_showError') || stack.contains('_seek') || stack.contains('_highlight')) return 'timeout';
    return 'polling';
  }
  if (stack.contains('bunny_task_detail.dart')) {
    if (stack.contains('_schedulePoll') || stack.contains('_refreshTail') || stack.contains('_loadMore')) return 'polling';
    return 'timeout';
  }
  if (stack.contains('bunny_browser.dart') || stack.contains('bunny_notifications.dart') || stack.contains('bunny_schedules.dart')) return 'polling';
  if (stack.contains('bunny_chat_interactions.dart') || stack.contains('bunny_queue.dart')) return 'polling';
  if (stack.contains('ticker.dart') || stack.contains('animation_controller.dart') || stack.contains('transitions.dart')) return 'animation';
  if (stack.contains('tooltip.dart') || stack.contains('snack_bar.dart') || stack.contains('overlay.dart')) return 'timeout';
  if (stack.contains('keyboard') || stack.contains('view_insets')) return 'keyboard';
  return 'other';
}

String classifyFrameStack(String stack) {
  if (stack.contains('editable_text.dart')) {
    if (stack.contains('CursorBlink') || stack.contains('_cursor') || stack.contains('cursorTimer') || stack.contains('_startCursorBlink') || stack.contains('_onCursorTick')) {
      return 'cursor';
    }
    return 'keyboard';
  }
  if (stack.contains('bunny_motion.dart') || stack.contains('ticker.dart') || stack.contains('animation_controller.dart') || stack.contains('transitions.dart') || stack.contains('implicit_animations.dart')) {
    return 'animation';
  }
  if (stack.contains('bunny_home.dart') || stack.contains('bunny_task_detail.dart') || stack.contains('bunny_permission_panel.dart') || stack.contains('bunny_browser.dart') || stack.contains('bunny_chat')) {
    return 'rebuild';
  }
  if (stack.contains('media_query') || stack.contains('viewInsets') || stack.contains('text_input.dart')) {
    return 'keyboard';
  }
  return 'other';
}

class _FrameCounter extends AutomatedTestWidgetsFlutterBinding {
  int requests = 0;
  final Map<String, int> byCategory = {};
  final List<String> samples = [];
  bool record = false;

  void resetWindow() {
    requests = 0;
    byCategory.clear();
    samples.clear();
    record = true;
  }

  void stopWindow() {
    record = false;
  }

  @override
  void scheduleFrame() {
    final pending = hasScheduledFrame;
    super.scheduleFrame();
    if (!pending && hasScheduledFrame) {
      requests++;
      if (record) {
        final stack = StackTrace.current.toString();
        final cat = classifyFrameStack(stack);
        byCategory[cat] = (byCategory[cat] ?? 0) + 1;
        if (samples.length < 16 && !samples.any((s) => s.startsWith('$cat::'))) {
          samples.add('$cat::' + _topStack(stack, 8));
        }
      }
    }
  }
}

class _TrackedTimer implements Timer {
  _TrackedTimer(this._inner, this._owner, {required this.periodic});
  final Timer _inner;
  final _TimerCounter _owner;
  final bool periodic;
  bool _finished = false;

  void _finish() {
    if (_finished) return;
    _finished = true;
    _owner.active--;
  }

  @override
  bool get isActive => _inner.isActive;
  @override
  int get tick => _inner.tick;
  @override
  void cancel() {
    _finish();
    _inner.cancel();
  }
}

class _TimerCounter {
  int wakes = 0;
  int created = 0;
  int active = 0;
  final Map<String, int> wakeBy = {};
  final Map<String, int> createdBy = {};
  final List<String> samples = [];
  int _seq = 0;

  void resetWindow() {
    wakes = 0;
    wakeBy.clear();
    createdBy.clear();
    samples.clear();
  }

  Future<T> run<T>(Future<T> Function() body) => runZoned(body, zoneSpecification: ZoneSpecification(
        createTimer: (self, parent, zone, duration, callback) {
          final stack = StackTrace.current.toString();
          final cat = classifyTimerStack(stack);
          _seq++;
          created++;
          active++;
          createdBy[cat] = (createdBy[cat] ?? 0) + 1;
          if (samples.length < 24 && !samples.any((s) => s.startsWith('$cat::'))) {
            samples.add('$cat::' + _topStack(stack, 8));
          }
          late _TrackedTimer tracked;
          final inner = parent.createTimer(zone, duration, () {
            wakes++;
            wakeBy[cat] = (wakeBy[cat] ?? 0) + 1;
            tracked._finish();
            callback();
          });
          tracked = _TrackedTimer(inner, this, periodic: false);
          return tracked;
        },
        createPeriodicTimer: (self, parent, zone, period, callback) {
          final stack = StackTrace.current.toString();
          final cat = classifyTimerStack(stack);
          _seq++;
          created++;
          active++;
          createdBy[cat] = (createdBy[cat] ?? 0) + 1;
          if (samples.length < 24 && !samples.any((s) => s.startsWith('$cat::'))) {
            samples.add('$cat::' + _topStack(stack, 8));
          }
          final inner = parent.createPeriodicTimer(zone, period, (timer) {
            wakes++;
            wakeBy[cat] = (wakeBy[cat] ?? 0) + 1;
            callback(timer);
          });
          return _TrackedTimer(inner, this, periodic: true);
        },
      ));
}

class _BuildCounter {
  int rebuilds = 0;
  int _seq = 0;
  final Map<String, int> byType = {};
  final Map<String, int> byKey = {};
  void Function(Element, bool)? _old;

  void start() {
    rebuilds = 0;
    _seq++;
    byType.clear();
    byKey.clear();
    _old = debugOnRebuildDirtyWidget;
    final generation = _seq;
    debugOnRebuildDirtyWidget = (e, debugBuiltOnce) {
      if (generation == _seq) {
        rebuilds++;
        final w = e.widget;
        final type = w.runtimeType.toString();
        byType[type] = (byType[type] ?? 0) + 1;
        final key = w.key?.toString();
        if (key != null && key.isNotEmpty && key.length <= 64) {
          byKey[key] = (byKey[key] ?? 0) + 1;
        }
      }
      _old?.call(e, debugBuiltOnce);
    };
  }

  void stop() {
    debugOnRebuildDirtyWidget = _old;
    _old = null;
    _seq++;
  }
}

// ---------------------------------------------------------------------------
// Synthetic fixtures (identical to MCode08 v15-surface perf fixture).
// ---------------------------------------------------------------------------

Map<String, dynamic> taskSummary({
  required String id,
  String title = '',
  String state = 'completed',
  int updatedAtMs = 1700000000000,
  int latestSeq = 0,
}) =>
    {
      'sessionId': id,
      'title': title,
      'state': state,
      'createdAtMs': updatedAtMs - 1000,
      'updatedAtMs': updatedAtMs,
      'latestSeq': latestSeq,
      'space': {'id': 'space-1', 'name': '默认空间'},
      'model': {'providerId': 'p', 'modelId': 'Worker'},
    };

Map<String, dynamic> inboxPayload(
  List<Map<String, dynamic>> requests, {
  bool active = true,
  int reportTotal = 0,
  int reportLatestAtMs = 0,
}) =>
    {
      'mainSessionId': 'main',
      'active': active,
      'requests': requests,
      'reports': {'total': reportTotal, 'latestAtMs': reportLatestAtMs},
    };

Map<String, dynamic> permissionEntry({
  required String taskId,
  required String title,
  required String requestId,
  required String question,
  int ttlMs = 120000,
}) {
  final now = nowMs();
  final expires = now + ttlMs;
  return {
    'task': taskSummary(id: taskId, title: title, state: 'waiting_approval', latestSeq: 1, updatedAtMs: now),
    'request': {
      'requestId': requestId,
      'kind': 'permission',
      'status': 'pending',
      'question': question,
      'version': 1,
      'steps': [
        {
          'question': question,
          'options': [
            {'label': 'allow', 'description': '仅本次允许'},
            {'label': 'deny', 'description': '不执行此操作'},
          ],
        },
      ],
      'permission': {
        'action': 'overwrite_deliverable',
        'risk': 'high',
        'expiresAt': expires,
        'schemaVersion': 1,
        'requestId': requestId,
        'digest': 'digest-fixture-$requestId',
      },
      'expiresAtMs': expires,
      'createdAtMs': now,
    },
  };
}

Map<String, dynamic> askEntry({
  required String taskId,
  required String title,
  required String requestId,
  required String question,
  int ttlMs = 120000,
}) {
  final now = nowMs();
  return {
    'task': taskSummary(id: taskId, title: title, state: 'waiting_answer', latestSeq: 1, updatedAtMs: now),
    'request': {
      'requestId': requestId,
      'kind': 'ask',
      'status': 'pending',
      'question': question,
      'steps': [
        {
          'question': question,
          'multiple': false,
          'options': [
            {'label': '方案 A'},
            {'label': '方案 B'},
          ],
        },
      ],
      'createdAtMs': now,
      'expiresAtMs': now + ttlMs,
    },
  };
}

List<Map<String, dynamic>> historyRows(int n, {int startAt = 1, int? seed}) {
  if (seed == null) {
    return [
      for (var i = startAt; i < startAt + n; i++)
        {
          'id': 'm$i',
          'role': i.isOdd ? 'user' : 'assistant',
          'text': '历史消息 $i',
          'read': true,
        },
    ];
  }
  final rng = math.Random(seed);
  return [
    for (var i = startAt; i < startAt + n; i++)
      {
        'id': 'm$i',
        'role': i.isOdd ? 'user' : 'assistant',
        'text': '历史消息 $i · ' + List.filled(8 + rng.nextInt(42), '字').join(),
        'read': true,
      },
  ];
}

Map<String, dynamic> browserFixture({required bool manual, int revision = 1}) => {
      'revision': revision,
      'task': BunnyBrowser.mainOwner,
      'instance': 3,
      'host': 'fixture.example',
      'committedUrl': 'https://fixture.example/',
      'phase': 'idle',
      'manual': manual,
      'interactive': manual,
      'step': 'inspect',
      'canCollapse': true,
    };

class PerfClient extends BunnyClient {
  PerfClient() {
    state = {
      'preview': true,
      'models': [
        {
          'providerId': 'p',
          'modelId': 'MiniMax-M3',
          'name': 'Local',
          'efforts': ['max', 'low'],
          'contextWindow': 512000,
          'apiFormat': 'anthropic-messages',
          'inputs': ['text'],
        },
        {
          'providerId': 'p',
          'modelId': 'Worker',
          'name': 'Local',
          'efforts': <String>[],
          'contextWindow': 512000,
          'apiFormat': 'anthropic-messages',
          'inputs': ['text'],
        },
      ],
      'assistant': {'providerId': 'p', 'modelId': 'MiniMax-M3'},
      'task': null,
      'permission': 'default',
      'messages': <Map<String, dynamic>>[],
      'tasks': <Map<String, dynamic>>[],
      'inbox': inboxPayload([], active: false),
      'nextCursor': null,
      'active': null,
      'terminal': null,
    };
  }

  late Map<String, dynamic> state;
  final calls = <String>[];
  final bodies = <String, List<Map<String, dynamic>?>>{};

  @override
  Future<void> connect() async {}

  @override
  void close() {}

  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    calls.add(action);
    (bodies[action] ??= []).add(body == null ? null : Map<String, dynamic>.from(body));
    switch (action) {
      case 'state':
        return jsonDecode(jsonEncode(state)) as Map<String, dynamic>;
      case 'progress':
        return {'active': state['active']};
      case 'task/inbox':
        return jsonDecode(jsonEncode(state['inbox'])) as Map<String, dynamic>;
      case 'tasks':
        final tasks = jsonDecode(jsonEncode(state['tasks'] ?? const [])) as List;
        return {'tasks': tasks, 'hasMore': false, 'total': tasks.length};
      case 'send':
        return {'id': 'run-fixture'};
      case 'permission':
        state['permission'] = body?['mode'];
        return {'mode': body?['mode']};
      case 'stop':
      case 'skip':
        return {};
      case 'task/permission':
        return {
          'requestId': body?['requestId'],
          'sessionId': body?['sessionId'],
          'status': 'answered',
          'decision': body?['decision'],
          'outcome': 'executed',
          'accepted': true,
          'approval': 1,
        };
      case 'task/answer':
        return {'requestId': body?['requestId'], 'status': 'answered'};
      case 'task/append':
        return {'accepted': true, 'advanced': true};
      case 'task/stop':
        return {'ok': true};
      case 'history':
        return {'messages': <Map<String, dynamic>>[], 'nextCursor': null};
      case 'composerCatalog':
        return {'items': <Map<String, dynamic>>[]};
      default:
        return <String, dynamic>{};
    }
  }
}

// Synthetic paged DB: 600 rows total, newest 24 loaded initially, older pages
// of 24 requested only when the user scrolls to the top.
class PagedClient extends PerfClient {
  PagedClient({this.dbTotal = 600, this.pageSize = 24}) {
    _db = historyRows(dbTotal, startAt: 1, seed: kSeed);
    final start = dbTotal - pageSize;
    state['messages'] = _db.sublist(start);
    state['nextCursor'] = 'm$start';
    state['inbox'] = inboxPayload([], active: false);
  }

  final int dbTotal;
  final int pageSize;
  late final List<Map<String, dynamic>> _db;
  int olderServed = 0;

  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    if (action == 'history') {
      calls.add(action);
      (bodies[action] ??= []).add(body == null ? null : Map<String, dynamic>.from(body));
      final before = '${body?['before']}';
      final at = int.tryParse(before.replaceFirst('m', '')) ?? 0;
      final start = math.max(0, at - pageSize);
      final older = _db.sublist(start, at).toList();
      olderServed += older.length;
      return {
        'messages': older,
        'nextCursor': start > 0 ? 'm$start' : null,
      };
    }
    return super.call(action, body);
  }
}

// AppLifecycleListener rejects resumed -> paused directly; walk the platform
// order (resumed <-> inactive <-> hidden <-> paused).
Future<void> _setLifecycle(WidgetTester tester, AppLifecycleState target) async {
  const order = [
    AppLifecycleState.resumed,
    AppLifecycleState.inactive,
    AppLifecycleState.hidden,
    AppLifecycleState.paused,
    AppLifecycleState.detached,
  ];
  final from = order.indexOf(tester.binding.lifecycleState ?? AppLifecycleState.resumed);
  final to = order.indexOf(target);
  if (from < 0 || to < 0 || from == to) return;
  final step = to > from ? 1 : -1;
  for (var i = from + step; step > 0 ? i <= to : i >= to; i += step) {
    tester.binding.handleAppLifecycleStateChanged(order[i]);
    await tester.pump();
  }
}

Widget surfaceApp(Widget home) => MaterialApp(
      locale: AppLocale.zhCN,
      localizationsDelegates: L10n.localizationsDelegates,
      supportedLocales: L10n.supportedLocales,
      theme: bunnyTheme(ThemeData(brightness: Brightness.light)),
      home: home,
    );

Future<BunnySettings> memorySettings() async {
  SharedPreferences.setMockInitialValues({});
  final prefs = await SharedPreferences.getInstance();
  return BunnySettings(prefs: () async => prefs);
}

// ---------------------------------------------------------------------------
// Metrics artifacts.
// ---------------------------------------------------------------------------

final List<Map<String, dynamic>> _artifacts = [];

void _flushArtifacts() {
  if (kOutDir.isEmpty) return;
  try {
    final dir = Directory(kOutDir);
    if (!dir.existsSync()) dir.createSync(recursive: true);
    File('${kOutDir.replaceAll(RegExp(r'/+$'), '')}/v16-instrumentation.json')
        .writeAsStringSync(const JsonEncoder.withIndent(' ').convert({
      'seed': kSeed,
      'repeats': kRepeats,
      'warmup': kWarmup,
      'entries': _artifacts,
    }));
  } catch (_) {}
}

int? _listItemCount(WidgetTester tester) {
  final list = find.byType(ListView);
  if (list.evaluate().isEmpty) return null;
  return tester.widget<ListView>(list.first).childrenDelegate.estimatedChildCount;
}

int _mountedMessageRows(WidgetTester tester) {
  final rowKey = RegExp(r'^m\d+$');
  return find
      .byWidgetPredicate(
        (w) => w is KeyedSubtree && w.key is ValueKey<String> && rowKey.hasMatch((w.key as ValueKey<String>).value),
        skipOffstage: false,
      )
      .evaluate()
      .length;
}

bool _visible(Key key) => find.byKey(key).evaluate().isNotEmpty;

bool _draftFocused(WidgetTester tester) {
  final f = find.byKey(const Key('bunny.draft'));
  if (f.evaluate().isEmpty) return false;
  final w = tester.widget<TextField>(f);
  return w.focusNode?.hasFocus ?? false;
}

String _draftText(WidgetTester tester) {
  final f = find.byKey(const Key('bunny.draft'));
  if (f.evaluate().isEmpty) return '<absent>';
  return tester.widget<TextField>(f).controller?.text ?? '';
}

class _Run {
  _Run({
    required this.id,
    required this.run,
    required this.warmup,
    required this.simulatedMs,
    required this.loadedMessages,
    required this.dbTotalMessages,
    required this.renderedRows,
  });
  final String id;
  final int run;
  final bool warmup;
  final int simulatedMs;
  final int loadedMessages;
  final int dbTotalMessages;
  final int renderedRows;
  final extras = <String, dynamic>{};
  Map<String, int> frameBy = {};
  Map<String, int> timerWakeBy = {};
  Map<String, int> timerCreatedBy = {};
  Map<String, int> buildsByType = {};
  Map<String, int> buildsByKey = {};
  int totalReads = 0;
  Map<String, int> reads = {};
  int rebuilds = 0;
  int pageBuilds = 0;
  int queueBuilds = 0;
  int frames = 0;
  int timerWakeups = 0;
  List<String> frameSamples = [];
  List<String> timerSamples = [];
}

Future<_Run> _begin(
  WidgetTester tester,
  _FrameCounter frames,
  _TimerCounter timer,
  _BuildCounter builds,
  PerfClient client,
  String id,
  int runNo,
  bool warmup,
  int simulatedMs, {
  required int loadedMessages,
  required int dbTotalMessages,
}) async {
  await tester.pump();
  client.calls.clear();
  client.bodies.clear();
  timer.resetWindow();
  frames.resetWindow();
  builds.start();
  return _Run(
    id: id,
    run: runNo,
    warmup: warmup,
    simulatedMs: simulatedMs,
    loadedMessages: loadedMessages,
    dbTotalMessages: dbTotalMessages,
    renderedRows: _mountedMessageRows(tester),
  );
}

void _end(WidgetTester tester, _FrameCounter frames, _TimerCounter timer, _BuildCounter builds, PerfClient client, _Run run) {
  builds.stop();
  frames.stopWindow();
  run.frames = frames.requests;
  run.frameBy = Map<String, int>.from(frames.byCategory);
  run.frameSamples = List<String>.from(frames.samples);
  run.timerWakeups = timer.wakes;
  run.timerWakeBy = Map<String, int>.from(timer.wakeBy);
  run.timerCreatedBy = Map<String, int>.from(timer.createdBy);
  run.timerSamples = List<String>.from(timer.samples);
  run.rebuilds = builds.rebuilds;
  run.pageBuilds = builds.byType['BunnyHome'] ?? 0;
  run.queueBuilds = builds.byType['BunnyApprovalQueue'] ?? 0;
  run.buildsByType = Map<String, int>.from(builds.byType);
  run.buildsByKey = Map<String, int>.from(builds.byKey);
  run.totalReads = client.calls.length;
  for (final action in client.calls) {
    final k = _safe(action);
    run.reads[k] = (run.reads[k] ?? 0) + 1;
  }
}

void _emit(_Run run, {Map<String, dynamic> extra = const {}}) {
  final flat = <String>[
    'id=${run.id}',
    'run=${run.run}',
    'warmup=${run.warmup}',
    'seed=$kSeed',
    'simulatedMs=${run.simulatedMs}',
    'loadedMessages=${run.loadedMessages}',
    'dbTotalMessages=${run.dbTotalMessages}',
    'renderedRows=${run.renderedRows}',
    'totalReads=${run.totalReads}',
    for (final e in run.reads.entries) 'reads_${e.key}=${e.value}',
    'rebuilds=${run.rebuilds}',
    'pageBuilds=${run.pageBuilds}',
    'queueBuilds=${run.queueBuilds}',
    'frames=${run.frames}',
    'timerWakeups=${run.timerWakeups}',
    for (final c in const ['cursor', 'polling', 'timeout', 'animation', 'keyboard', 'other']) ...[
      'timer_$c=${run.timerWakeBy[c] ?? 0}',
      'timerCreated_$c=${run.timerCreatedBy[c] ?? 0}',
    ],
    for (final c in const ['cursor', 'polling', 'rebuild', 'animation', 'keyboard', 'timeout', 'other'])
      'frame_$c=${run.frameBy[c] ?? 0}',
    for (final e in run.extras.entries) '${e.key}=${e.value}',
    for (final e in extra.entries) '${e.key}=${e.value}',
  ];
  debugPrint('$kMarker${flat.join('|')}');
  if (!run.warmup) {
    final topTypes = run.buildsByType.entries.toList()..sort((a, b) => b.value.compareTo(a.value));
    final topKeys = run.buildsByKey.entries.toList()..sort((a, b) => b.value.compareTo(a.value));
    _artifacts.add({
      'scenario': run.id,
      'run': run.run,
      'simulatedMs': run.simulatedMs,
      'loadedMessages': run.loadedMessages,
      'dbTotalMessages': run.dbTotalMessages,
      'renderedRows': run.renderedRows,
      'reads': run.reads,
      'totalReads': run.totalReads,
      'rebuilds': run.rebuilds,
      'pageBuilds': run.pageBuilds,
      'queueBuilds': run.queueBuilds,
      'frames': run.frames,
      'frameBy': run.frameBy,
      'frameSamples': run.frameSamples,
      'timerWakeups': run.timerWakeups,
      'timerWakeBy': run.timerWakeBy,
      'timerCreatedBy': run.timerCreatedBy,
      'timerSamples': run.timerSamples,
      'buildsByType': {for (final e in topTypes.take(60)) e.key: e.value},
      'buildsByKey': {for (final e in topKeys.take(30)) e.key: e.value},
      'extras': {...run.extras, ...extra},
    });
    _flushArtifacts();
  }
}

List<String> _mockBrowserChannel(WidgetTester tester, List<String> calls) {
  final messenger = tester.binding.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
    calls.add(call.method);
    if (call.method == 'browserSettings') {
      return <String, dynamic>{'enabled': true, 'publicAuto': false, 'vision': false};
    }
    if (call.method.startsWith('browser')) return true;
    return null;
  });
  addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));
  return calls;
}

// ---------------------------------------------------------------------------
// Tests: every iteration mounts a fresh tree; warmup runs are unmeasured.
// ---------------------------------------------------------------------------

void main() {
  _FrameCounter();
  late _FrameCounter frames;
  final browserCalls = <String>[];

  setUp(() {
    frames = WidgetsBinding.instance as _FrameCounter;
    frames.requests = 0;
    frames.record = false;
    frames.byCategory.clear();
    frames.samples.clear();
    BunnyBrowser.state.value = null;
    browserCalls.clear();
  });
  tearDown(() {
    BunnyBrowser.state.value = null;
    frames.record = false;
  });

  testWidgets('V16 PERF idle main 600s', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PerfClient();
        client.state['messages'] = historyRows(24);
        client.state['inbox'] = inboxPayload([], active: false);
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        final run = await _begin(tester, frames, timer, builds, client, 'idle_main_600s', runNo, warm, 600000,
            loadedMessages: (client.state['messages'] as List).length, dbTotalMessages: 24);
        try {
          for (var i = 0; i < 600; i++) {
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        run.extras['inboxReads'] = client.calls.where((c) => c == 'task/inbox').length;
        _emit(run);
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF main browser approval 60s', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    _mockBrowserChannel(tester, browserCalls);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PerfClient();
        client.state['messages'] = historyRows(4);
        client.state['inbox'] = inboxPayload([], active: true);
        BunnyBrowser.state.value = browserFixture(manual: false);
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        await tester.enterText(find.byKey(const Key('bunny.draft')), '性能草稿');
        await tester.pump();
        final focusedBefore = _draftFocused(tester);
        final run = await _begin(tester, frames, timer, builds, client, 'main_browser_approval_60s', runNo, warm, 60000,
            loadedMessages: (client.state['messages'] as List).length, dbTotalMessages: 4);
        run.extras['draftFocusedBefore'] = focusedBefore;
        try {
          for (var i = 0; i < 60; i++) {
            if (i == 8) {
              client.state['inbox'] = inboxPayload([
                permissionEntry(
                  taskId: 'task-b', title: 'B权限任务', requestId: 'pPerf$iter',
                  question: 'Bunny 请求覆盖文件「v1/report.md」，是否允许？',
                ),
                askEntry(taskId: 'task-d', title: 'D提问任务', requestId: 'qPerf$iter', question: 'D任务确认范围？'),
              ], active: true);
            }
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        run.extras['draftVisible'] = _visible(const Key('bunny.draft'));
        run.extras['approvalRestoreShown'] = _visible(const Key('bunny.approvals.restore'));
        run.extras['draftFocusedAfter'] = _draftFocused(tester);
        run.extras['draftText'] = _draftText(tester);
        run.extras['inboxReads'] = client.calls.where((c) => c == 'task/inbox').length;
        run.extras['pendingTimersAtEnd'] = timer.active;
        _emit(run);
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF main browser approval 60s unfocused', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    _mockBrowserChannel(tester, browserCalls);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PerfClient();
        client.state['messages'] = historyRows(4);
        client.state['inbox'] = inboxPayload([], active: true);
        BunnyBrowser.state.value = browserFixture(manual: false);
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        await tester.enterText(find.byKey(const Key('bunny.draft')), '性能草稿');
        await tester.pump();
        FocusManager.instance.primaryFocus?.unfocus();
        await tester.pump();
        final run = await _begin(tester, frames, timer, builds, client, 'main_browser_approval_60s_unfocused', runNo, warm, 60000,
            loadedMessages: (client.state['messages'] as List).length, dbTotalMessages: 4);
        run.extras['draftFocusedBefore'] = _draftFocused(tester);
        try {
          for (var i = 0; i < 60; i++) {
            if (i == 8) {
              client.state['inbox'] = inboxPayload([
                permissionEntry(
                  taskId: 'task-b', title: 'B权限任务', requestId: 'pUnf$iter',
                  question: 'Bunny 请求覆盖文件「v1/report.md」，是否允许？',
                ),
                askEntry(taskId: 'task-d', title: 'D提问任务', requestId: 'qUnf$iter', question: 'D任务确认范围？'),
              ], active: true);
            }
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        run.extras['draftVisible'] = _visible(const Key('bunny.draft'));
        run.extras['approvalRestoreShown'] = _visible(const Key('bunny.approvals.restore'));
        run.extras['draftFocusedAfter'] = _draftFocused(tester);
        run.extras['inboxReads'] = client.calls.where((c) => c == 'task/inbox').length;
        _emit(run);
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF main browser approval 60s covered by route', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    _mockBrowserChannel(tester, browserCalls);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PerfClient();
        client.state['messages'] = historyRows(4);
        client.state['inbox'] = inboxPayload([], active: true);
        BunnyBrowser.state.value = browserFixture(manual: false);
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        await tester.enterText(find.byKey(const Key('bunny.draft')), '性能草稿');
        await tester.pump();
        final nav = Navigator.of(tester.element(find.byKey(const Key('bunny.draft'))));
        unawaited(nav.push(MaterialPageRoute<void>(builder: (_) => const Scaffold(body: Center(child: Text('覆盖页面'))))));
        await tester.pumpAndSettle();
        final run = await _begin(tester, frames, timer, builds, client, 'main_browser_approval_60s_covered', runNo, warm, 60000,
            loadedMessages: (client.state['messages'] as List).length, dbTotalMessages: 4);
        run.extras['draftFocusedBefore'] = _draftFocused(tester);
        try {
          for (var i = 0; i < 60; i++) {
            if (i == 8) {
              client.state['inbox'] = inboxPayload([
                permissionEntry(
                  taskId: 'task-b', title: 'B权限任务', requestId: 'pCov$iter',
                  question: 'Bunny 请求覆盖文件「v1/report.md」，是否允许？',
                ),
                askEntry(taskId: 'task-d', title: 'D提问任务', requestId: 'qCov$iter', question: 'D任务确认范围？'),
              ], active: true);
            }
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        run.extras['coverVisible'] = find.text('覆盖页面').evaluate().isNotEmpty;
        run.extras['draftFocusedAfter'] = _draftFocused(tester);
        run.extras['inboxReads'] = client.calls.where((c) => c == 'task/inbox').length;
        _emit(run);
        nav.pop();
        await tester.pumpAndSettle();
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF main browser approval 60s background', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    _mockBrowserChannel(tester, browserCalls);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PerfClient();
        client.state['messages'] = historyRows(4);
        client.state['inbox'] = inboxPayload([], active: true);
        BunnyBrowser.state.value = browserFixture(manual: false);
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        await tester.enterText(find.byKey(const Key('bunny.draft')), '性能草稿');
        await tester.pump();
        await _setLifecycle(tester, AppLifecycleState.paused);
        final run = await _begin(tester, frames, timer, builds, client, 'main_browser_approval_60s_background', runNo, warm, 60000,
            loadedMessages: (client.state['messages'] as List).length, dbTotalMessages: 4);
        run.extras['draftFocusedBefore'] = _draftFocused(tester);
        try {
          for (var i = 0; i < 60; i++) {
            if (i == 8) {
              client.state['inbox'] = inboxPayload([
                permissionEntry(
                  taskId: 'task-b', title: 'B权限任务', requestId: 'pBg$iter',
                  question: 'Bunny 请求覆盖文件「v1/report.md」，是否允许？',
                ),
                askEntry(taskId: 'task-d', title: 'D提问任务', requestId: 'qBg$iter', question: 'D任务确认范围？'),
              ], active: true);
            }
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        run.extras['draftFocusedAfter'] = _draftFocused(tester);
        run.extras['inboxReads'] = client.calls.where((c) => c == 'task/inbox').length;
        _emit(run);
        await _setLifecycle(tester, AppLifecycleState.resumed);
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF main browser approval 20s then dispose', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    _mockBrowserChannel(tester, browserCalls);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PerfClient();
        client.state['messages'] = historyRows(4);
        client.state['inbox'] = inboxPayload([], active: true);
        BunnyBrowser.state.value = browserFixture(manual: false);
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        await tester.enterText(find.byKey(const Key('bunny.draft')), '性能草稿');
        await tester.pump();
        final run = await _begin(tester, frames, timer, builds, client, 'main_browser_approval_20s_dispose', runNo, warm, 20000,
            loadedMessages: (client.state['messages'] as List).length, dbTotalMessages: 4);
        try {
          for (var i = 0; i < 20; i++) {
            if (i == 8) {
              client.state['inbox'] = inboxPayload([
                permissionEntry(
                  taskId: 'task-b', title: 'B权限任务', requestId: 'pDisp$iter',
                  question: 'Bunny 请求覆盖文件「v1/report.md」，是否允许？',
                ),
                askEntry(taskId: 'task-d', title: 'D提问任务', requestId: 'qDisp$iter', question: 'D任务确认范围？'),
              ], active: true);
            }
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        final wakesAtDispose = timer.wakes;
        final framesAtDispose = frames.requests;
        final readsAtDispose = client.calls.length;
        final activeAtDispose = timer.active;
        // Teardown itself schedules frames (unmount/rebuild). Flush that frame
        // first, then measure the 30 s idle window after disposal.
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
        final pendingAfterDispose = timer.active;
        final wakesJustAfter = timer.wakes - wakesAtDispose;
        final framesJustAfter = frames.requests - framesAtDispose;
        final wakesSettled = timer.wakes;
        final framesSettled = frames.requests;
        final readsSettled = client.calls.length;
        for (var i = 0; i < 30; i++) {
          await tester.pump(const Duration(seconds: 1));
        }
        run.extras['activeTimersBeforeDispose'] = activeAtDispose;
        run.extras['pendingTimersAfterDispose'] = pendingAfterDispose;
        run.extras['wakesJustAfterDispose'] = wakesJustAfter;
        run.extras['framesJustAfterDispose'] = framesJustAfter;
        run.extras['wakesAfterDispose'] = timer.wakes - wakesSettled;
        run.extras['framesAfterDispose'] = frames.requests - framesSettled;
        run.extras['readsAfterDispose'] = client.calls.length - readsSettled;
        run.extras['disposeClean'] = pendingAfterDispose == 0 && timer.wakes == wakesSettled && frames.requests == framesSettled && client.calls.length == readsSettled;
        _emit(run);
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF busy main typing 20', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PerfClient();
        client.state['messages'] = historyRows(24);
        client.state['inbox'] = inboxPayload([], active: false);
        client.state['active'] = {'id': 'running', 'sessionId': 'main', 'read': true, 'progress': 0, 'canSteer': true};
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        final run = await _begin(tester, frames, timer, builds, client, 'busy_main_typing_20', runNo, warm, 20000,
            loadedMessages: (client.state['messages'] as List).length, dbTotalMessages: 24);
        try {
          final draft = find.byKey(const Key('bunny.draft'));
          for (var i = 1; i <= 20; i++) {
            await tester.enterText(draft, '输入-$i');
            await tester.pump(const Duration(milliseconds: 1000));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        run.extras['draftValue'] = _draftText(tester);
        run.extras['draftFocusedAfter'] = _draftFocused(tester);
        run.extras['guideVisible'] = _visible(const Key('bunny.steer'));
        run.extras['stopVisible'] = _visible(const Key('bunny.stop'));
        run.extras['inboxReads'] = client.calls.where((c) => c == 'task/inbox').length;
        _emit(run);
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF busy main idle no focus 20s', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PerfClient();
        client.state['messages'] = historyRows(24);
        client.state['inbox'] = inboxPayload([], active: false);
        client.state['active'] = {'id': 'running', 'sessionId': 'main', 'read': true, 'progress': 0, 'canSteer': true};
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        FocusManager.instance.primaryFocus?.unfocus();
        await tester.pump();
        final run = await _begin(tester, frames, timer, builds, client, 'busy_main_idle_nofocus_20s', runNo, warm, 20000,
            loadedMessages: (client.state['messages'] as List).length, dbTotalMessages: 24);
        run.extras['draftFocusedBefore'] = _draftFocused(tester);
        run.extras['stopVisible'] = _visible(const Key('bunny.stop'));
        try {
          for (var i = 0; i < 20; i++) {
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        run.extras['inboxReads'] = client.calls.where((c) => c == 'task/inbox').length;
        _emit(run);
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF busy main idle focused 20s', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PerfClient();
        client.state['messages'] = historyRows(24);
        client.state['inbox'] = inboxPayload([], active: false);
        client.state['active'] = {'id': 'running', 'sessionId': 'main', 'read': true, 'progress': 0, 'canSteer': true};
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('bunny.draft')));
        await tester.pump();
        final run = await _begin(tester, frames, timer, builds, client, 'busy_main_idle_focus_20s', runNo, warm, 20000,
            loadedMessages: (client.state['messages'] as List).length, dbTotalMessages: 24);
        run.extras['draftFocusedBefore'] = _draftFocused(tester);
        run.extras['stopVisible'] = _visible(const Key('bunny.stop'));
        try {
          for (var i = 0; i < 20; i++) {
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        run.extras['inboxReads'] = client.calls.where((c) => c == 'task/inbox').length;
        _emit(run);
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF keyboard inset 20s', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PerfClient();
        client.state['messages'] = historyRows(24);
        client.state['inbox'] = inboxPayload([], active: false);
        client.state['active'] = {'id': 'running', 'sessionId': 'main', 'read': true, 'progress': 0, 'canSteer': true};
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('bunny.draft')));
        await tester.pump();
        final run = await _begin(tester, frames, timer, builds, client, 'keyboard_inset_20s', runNo, warm, 20000,
            loadedMessages: (client.state['messages'] as List).length, dbTotalMessages: 24);
        try {
          for (var i = 0; i < 20; i++) {
            if (i == 3) {
              tester.view.viewInsets = const FakeViewPadding(bottom: 300);
              await tester.pump();
            }
            if (i == 10) {
              tester.view.resetViewInsets();
              await tester.pump();
            }
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        run.extras['inboxReads'] = client.calls.where((c) => c == 'task/inbox').length;
        _emit(run);
        tester.view.resetViewInsets();
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF history paged 600 rows loaded vs rendered', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final client = PagedClient(dbTotal: 600, pageSize: 24);
        await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
        await tester.pumpAndSettle();
        final itemCountBefore = _listItemCount(tester);
        final loadedBefore = itemCountBefore == null
            ? (client.state['messages'] as List).length
            : itemCountBefore - 1; // itemCount includes the load-older row.
        final renderedBefore = _mountedMessageRows(tester);
        final run = await _begin(tester, frames, timer, builds, client, 'history_paged_600_24', runNo, warm, 10000,
            loadedMessages: loadedBefore, dbTotalMessages: client.dbTotal);
        run.extras['itemCountBefore'] = itemCountBefore ?? -1;
        run.extras['renderedRowsBefore'] = renderedBefore;
        try {
          await tester.pump(const Duration(seconds: 1));
          await tester.pump(const Duration(seconds: 1));
          // Jump the chat list's own controller (not an arbitrary Scrollable).
          final listView = tester.widget<ListView>(find.byType(ListView).first);
          final chatScroll = listView.controller!;
          chatScroll.jumpTo(chatScroll.position.maxScrollExtent);
          await tester.pump();
          await tester.pump(const Duration(seconds: 1));
          await tester.pumpAndSettle();
          for (var i = 0; i < 8; i++) {
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          _end(tester, frames, timer, builds, client, run);
        }
        final itemCountAfter = _listItemCount(tester);
        final loadedAfter = itemCountAfter == null
            ? loadedBefore + client.olderServed
            : itemCountAfter - 1;
        run.extras['itemCountAfter'] = itemCountAfter ?? -1;
        run.extras['loadedBefore'] = loadedBefore;
        run.extras['loadedAfter'] = loadedAfter;
        run.extras['loadedMessages'] = loadedAfter;
        run.extras['olderServed'] = client.olderServed;
        run.extras['renderedRows'] = _mountedMessageRows(tester);
        run.extras['historyReads'] = client.calls.where((c) => c == 'history').length;
        run.extras['inboxReads'] = client.calls.where((c) => c == 'task/inbox').length;
        _emit(run);
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });

  testWidgets('V16 PERF task detail running 60s', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    for (var iter = 0; iter < kWarmup + kRepeats; iter++) {
      final warm = iter < kWarmup;
      final runNo = warm ? 0 : iter - kWarmup + 1;
      final timer = _TimerCounter();
      final builds = _BuildCounter();
      await timer.run(() async {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        final calls = <String>[];
        await tester.pumpWidget(surfaceApp(BunnyTaskDetailPage(
          sessionId: 'job',
          call: (action, [body]) async {
            calls.add(action);
            if (action != 'task') return <String, dynamic>{};
            return <String, dynamic>{
              'task': {'sessionId': 'job', 'title': '运行任务', 'state': 'running'},
              'events': <Map<String, dynamic>>[],
              'nextCursor': 0,
              'hasMore': false,
            };
          },
        )));
        await tester.pumpAndSettle();
        await tester.pump();
        calls.clear();
        timer.resetWindow();
        frames.resetWindow();
        builds.start();
        final run = _Run(
          id: 'task_detail_running_60s', run: runNo, warmup: warm, simulatedMs: 60000,
          loadedMessages: 0, dbTotalMessages: 0, renderedRows: 0,
        );
        try {
          for (var i = 0; i < 60; i++) {
            await tester.pump(const Duration(seconds: 1));
          }
        } finally {
          builds.stop();
          frames.stopWindow();
          run.frames = frames.requests;
          run.frameBy = Map<String, int>.from(frames.byCategory);
          run.frameSamples = List<String>.from(frames.samples);
          run.timerWakeups = timer.wakes;
          run.timerWakeBy = Map<String, int>.from(timer.wakeBy);
          run.timerCreatedBy = Map<String, int>.from(timer.createdBy);
          run.timerSamples = List<String>.from(timer.samples);
          run.rebuilds = builds.rebuilds;
          run.buildsByType = Map<String, int>.from(builds.byType);
          run.buildsByKey = Map<String, int>.from(builds.byKey);
          run.totalReads = calls.length;
          for (final action in calls) {
            final k = _safe(action);
            run.reads[k] = (run.reads[k] ?? 0) + 1;
          }
        }
        run.extras['taskReads'] = calls.where((c) => c == 'task').length;
        _emit(run);
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      });
    }
  });
}
