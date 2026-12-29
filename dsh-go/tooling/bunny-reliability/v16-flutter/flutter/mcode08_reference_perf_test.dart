// SPDX-License-Identifier: AGPL-3.0-only
// QA V15 surface performance comparison fixture.
// Runs identical synthetic Flutter workloads against the product tree passed
// via the runner. Measures synthesized read requests, widget rebuilds, frame
// requests and timer wakeups only; no real device, APK or power claims.

import 'dart:async';
import 'dart:convert';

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

class _FrameCounter extends AutomatedTestWidgetsFlutterBinding {
  int requests = 0;
  @override
  void scheduleFrame() {
    final pending = hasScheduledFrame;
    super.scheduleFrame();
    if (!pending && hasScheduledFrame) requests++;
  }
}

class _TimerCounter {
  int wakes = 0;
  Future<T> run<T>(Future<T> Function() body) => runZoned(
        body,
        zoneSpecification: ZoneSpecification(
          createTimer: (self, parent, zone, duration, callback) => parent.createTimer(
              zone, duration, () {
            wakes++;
            callback();
          }),
          createPeriodicTimer: (self, parent, zone, period, callback) => parent
              .createPeriodicTimer(zone, period, (timer) {
            wakes++;
            callback(timer);
          }),
        ),
      );
}

int nowMs() => DateTime.now().millisecondsSinceEpoch;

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

List<Map<String, dynamic>> historyRows(int n) => [
      for (var i = 1; i <= n; i++)
        {
          'id': 'm$i',
          'role': i.isOdd ? 'user' : 'assistant',
          'text': '历史消息 $i',
          'read': true,
        },
    ];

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

  @override
  Future<void> connect() async {}

  @override
  void close() {}

  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    calls.add(action);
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

List<String> mockBrowserChannel(WidgetTester tester) {
  final calls = <String>[];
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

class _Metrics {
  _Metrics(this.id, this.simulatedMs);
  final String id;
  final int simulatedMs;
  final reads = <String, int>{};
  int rebuilds = 0;
  int frames = 0;
  int timerWakeups = 0;
  int totalReads = 0;

  void emit(Map<String, dynamic> extras) {
    final flat = <String>[
      'id=$id',
      'simulatedMs=$simulatedMs',
      'totalReads=$totalReads',
      for (final entry in reads.entries) 'reads_${_safe(entry.key)}=${entry.value}',
      'rebuilds=$rebuilds',
      'frames=$frames',
      'timerWakeups=$timerWakeups',
      for (final entry in extras.entries) '${entry.key}=${entry.value}',
    ];
    debugPrint('V15SURFACE|PERF|${flat.join('|')}');
  }
}

String _safe(String value) => value.replaceAll(RegExp(r'[^A-Za-z0-9]'), '_');

Future<void> _resetCounter(WidgetTester tester, PerfClient client, _TimerCounter timer, _FrameCounter binding) async {
  // Let any pumpAndSettle / focus frames finish before starting the window.
  await tester.pump();
  client.calls.clear();
  timer.wakes = 0;
  binding.requests = 0;
}

void main() {
  _FrameCounter();
  late _FrameCounter frames;
  setUp(() {
    frames = WidgetsBinding.instance as _FrameCounter;
    frames.requests = 0;
    BunnyBrowser.state.value = null;
  });
  tearDown(() {
    BunnyBrowser.state.value = null;
  });

  testWidgets('PERF idle main 600s', (tester) async {
    final timer = _TimerCounter();
    await timer.run(() async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 800);
      addTearDown(tester.view.reset);
      final client = PerfClient();
      client.state['messages'] = historyRows(24);
      client.state['inbox'] = inboxPayload([], active: false);
      await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
      await tester.pumpAndSettle();
      await _resetCounter(tester, client, timer, frames);
      final old = debugOnRebuildDirtyWidget;
      final metrics = _Metrics('idle_main_600s', 600000);
      debugOnRebuildDirtyWidget = (e, b) {
        metrics.rebuilds++;
        old?.call(e, b);
      };
      final startFrames = frames.requests;
      try {
        for (var i = 0; i < 600; i++) {
          await tester.pump(const Duration(seconds: 1));
        }
      } finally {
        debugOnRebuildDirtyWidget = old;
      }
      metrics.frames = frames.requests - startFrames;
      for (final action in client.calls) {
        metrics.reads[action] = (metrics.reads[action] ?? 0) + 1;
        metrics.totalReads++;
      }
      metrics.timerWakeups = timer.wakes;
      metrics.emit({'inboxReads': client.calls.where((c) => c == 'task/inbox').length});
      await tester.pumpWidget(const SizedBox());
      await tester.pump();
    });
  });

  testWidgets('PERF main browser approval 60s', (tester) async {
    final timer = _TimerCounter();
    await timer.run(() async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 800);
      addTearDown(tester.view.reset);
      final client = PerfClient();
      client.state['messages'] = historyRows(4);
      client.state['inbox'] = inboxPayload([], active: true);
      mockBrowserChannel(tester);
      BunnyBrowser.state.value = browserFixture(manual: false);
      await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('bunny.draft')), '性能草稿');
      await tester.pump();
      await _resetCounter(tester, client, timer, frames);
      final old = debugOnRebuildDirtyWidget;
      final metrics = _Metrics('main_browser_approval_60s', 60000);
      debugOnRebuildDirtyWidget = (e, b) {
        metrics.rebuilds++;
        old?.call(e, b);
      };
      final startFrames = frames.requests;
      try {
        for (var i = 0; i < 60; i++) {
          if (i == 8) {
            client.state['inbox'] = inboxPayload([
              permissionEntry(
                taskId: 'task-b', title: 'B权限任务', requestId: 'pPerf',
                question: 'Bunny 请求覆盖文件「v1/report.md」，是否允许？',
              ),
              askEntry(taskId: 'task-d', title: 'D提问任务', requestId: 'qPerf', question: 'D任务确认范围？'),
            ], active: true);
          }
          await tester.pump(const Duration(seconds: 1));
        }
      } finally {
        debugOnRebuildDirtyWidget = old;
      }
      metrics.frames = frames.requests - startFrames;
      for (final action in client.calls) {
        metrics.reads[action] = (metrics.reads[action] ?? 0) + 1;
        metrics.totalReads++;
      }
      metrics.timerWakeups = timer.wakes;
      final draftVisible = find.byKey(const Key('bunny.draft')).evaluate().isNotEmpty;
      final restoreShown = find.byKey(const Key('bunny.approvals.restore')).evaluate().isNotEmpty;
      metrics.emit({
        'draftVisible': draftVisible,
        'approvalRestoreShown': restoreShown,
        'inboxReads': client.calls.where((c) => c == 'task/inbox').length,
      });
      await tester.pumpWidget(const SizedBox());
      await tester.pump();
    });
  });

  testWidgets('PERF busy main typing 20', (tester) async {
    final timer = _TimerCounter();
    await timer.run(() async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 800);
      addTearDown(tester.view.reset);
      final client = PerfClient();
      client.state['messages'] = historyRows(24);
      client.state['inbox'] = inboxPayload([], active: false);
      client.state['active'] = {'id': 'running', 'sessionId': 'main', 'read': true, 'progress': 0, 'canSteer': true};
      await tester.pumpWidget(surfaceApp(BunnyHome(client: client, settings: await memorySettings())));
      await tester.pumpAndSettle();
      await _resetCounter(tester, client, timer, frames);
      final old = debugOnRebuildDirtyWidget;
      final metrics = _Metrics('busy_main_typing_20', 20000);
      debugOnRebuildDirtyWidget = (e, b) {
        metrics.rebuilds++;
        old?.call(e, b);
      };
      final startFrames = frames.requests;
      try {
        final draft = find.byKey(const Key('bunny.draft'));
        for (var i = 1; i <= 20; i++) {
          await tester.enterText(draft, '输入-$i');
          await tester.pump(const Duration(milliseconds: 1000));
        }
      } finally {
        debugOnRebuildDirtyWidget = old;
      }
      metrics.frames = frames.requests - startFrames;
      for (final action in client.calls) {
        metrics.reads[action] = (metrics.reads[action] ?? 0) + 1;
        metrics.totalReads++;
      }
      metrics.timerWakeups = timer.wakes;
      metrics.emit({
        'draftValue': tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller?.text ?? '',
        'inboxReads': client.calls.where((c) => c == 'task/inbox').length,
      });
      await tester.pumpWidget(const SizedBox());
      await tester.pump();
    });
  });

  testWidgets('PERF task detail running 60s', (tester) async {
    final timer = _TimerCounter();
    await timer.run(() async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 800);
      addTearDown(tester.view.reset);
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
      timer.wakes = 0;
      frames.requests = 0;
      final old = debugOnRebuildDirtyWidget;
      final metrics = _Metrics('task_detail_running_60s', 60000);
      debugOnRebuildDirtyWidget = (e, b) {
        metrics.rebuilds++;
        old?.call(e, b);
      };
      final startFrames = frames.requests;
      try {
        for (var i = 0; i < 60; i++) {
          await tester.pump(const Duration(seconds: 1));
        }
      } finally {
        debugOnRebuildDirtyWidget = old;
      }
      metrics.frames = frames.requests - startFrames;
      for (final action in calls) {
        metrics.reads[action] = (metrics.reads[action] ?? 0) + 1;
        metrics.totalReads++;
      }
      metrics.timerWakeups = timer.wakes;
      metrics.emit({'taskReads': calls.where((c) => c == 'task').length});
      await tester.pumpWidget(const SizedBox());
      await tester.pump();
    });
  });
}
