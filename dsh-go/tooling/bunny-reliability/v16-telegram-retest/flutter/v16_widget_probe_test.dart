// SPDX-License-Identifier: AGPL-3.0-only
// V16 widget probe test: runs ONLY against the one-time instrumented app copy
// created by run-probe.mjs. Reads v16Diag counters; never part of product.

import 'dart:convert';

import 'package:dsh_app/bunny/bunny_settings.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:dsh_app/bunny/v16_diag.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'v16_support.dart';

Widget _app(Widget home) => MaterialApp(
  locale: AppLocale.zhCN,
  localizationsDelegates: L10n.localizationsDelegates,
  supportedLocales: L10n.supportedLocales,
  theme: bunnyTheme(ThemeData(brightness: Brightness.light)),
  home: home,
);

Future<BunnySettings> _settings() async {
  SharedPreferences.setMockInitialValues(<String, Object>{});
  final prefs = await SharedPreferences.getInstance();
  return BunnySettings(prefs: () async => prefs);
}

Map<String, dynamic> _task(int latestSeq, {String state = 'running', int todoDone = 0}) => <String, dynamic>{
  'sessionId': 'task-1',
  'title': 'V16 探针任务',
  'state': state,
  'createdAtMs': v16BaseMs - 1000,
  'updatedAtMs': v16BaseMs + latestSeq * 13,
  'latestSeq': latestSeq,
  'todoTotal': 2,
  'todoCompleted': todoDone,
  'todos': [
    {'content': '检查数据', 'status': todoDone > 0 ? 'completed' : 'in_progress'},
    {'content': '导出报告', 'status': 'pending'},
  ],
  'space': {'id': 'space-1', 'name': '默认空间'},
  'model': {'providerId': 'p', 'modelId': 'Worker'},
};

Map<String, dynamic> _page(
  int latestSeq,
  List<Map<String, dynamic>> events, {
  required int afterSeq,
  required bool hasMore,
  int? nextCursor,
  Map<String, dynamic>? liveThinking,
  int todoDone = 0,
}) => <String, dynamic>{
  'task': _task(latestSeq, todoDone: todoDone),
  'events': events,
  'nextCursor': nextCursor ?? (events.isEmpty ? afterSeq : events.last['seq']),
  'hasMore': hasMore,
  if (liveThinking != null) 'liveThinking': liveThinking,
  'widgetsEnabled': false,
};

List<Map<String, dynamic>> _messages(int from, int to) => [
  for (var i = from; i <= to; i++) v16AssistantMessage(i, '事件 $i', messageId: 'a$i'),
];

Future<void> _pumpMicro(WidgetTester tester) async {
  for (var i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 10));
  }
}

Map<String, int> _diag() => Map<String, int>.from(v16Diag);

Map<String, dynamic> _brief(Map<String, int> m) => <String, dynamic>{
  for (final entry in m.entries)
    if (entry.value != 0) entry.key: entry.value,
};

void main() {
  testWidgets('probe: open 50k loads 50, idle polls rebuild nothing, append 1/8 rebuilds once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1600);
    addTearDown(tester.view.reset);
    final settings = await _settings();
    final bodies = <Map<String, dynamic>>[];
    var stage = 0;
    var latestSeq = 50000;
    v16ResetDiag();
    await tester.pumpWidget(_app(BunnyTaskDetailPage(
      sessionId: 'task-1',
      settings: settings,
      call: (action, [body]) async {
        bodies.add(Map<String, dynamic>.from(body ?? const <String, dynamic>{}));
        final after = body?['afterSeq'] as int?;
        if (after == null) {
          return _page(50000, _messages(1, 50), afterSeq: 0, hasMore: true, nextCursor: 50);
        }
        if (after == 49950) {
          return _page(50000, _messages(49951, 50000), afterSeq: 49950, hasMore: false, nextCursor: 50000);
        }
        if (after == 50000 && stage == 1) {
          stage = 2;
          latestSeq = 50001;
          return _page(latestSeq, [v16AssistantMessage(50001, '事件 50001', messageId: 'a50001')],
              afterSeq: 50000, hasMore: false, nextCursor: 50001);
        }
        if (after == 50001 && stage == 2) {
          stage = 3;
          latestSeq = 50009;
          return _page(latestSeq, _messages(50002, 50009), afterSeq: 50001, hasMore: false, nextCursor: 50009);
        }
        return _page(latestSeq, const [], afterSeq: after ?? 0, hasMore: false, nextCursor: after ?? 0);
      },
    )));
    await _pumpMicro(tester);
    final openDiag = _diag();
    expect(openDiag['rebuildTimelineCalls'], 1);
    expect(openDiag['actualBatch'], 50);
    expect(openDiag['buildInputEvents'], 50);
    expect(openDiag['timelineValueNotifications'], 1);
    expect(openDiag['taskRowsBuilt'], 1);
    expect(openDiag['taskRowsCount'], 50);
    expect(openDiag['timelineItemCount'], 50);
    expect(openDiag['taskActivityCalls'], 1);
    expect(openDiag['refreshTailCalls'] ?? 0, 0);
    final openResult = _brief(openDiag);

    // 30s idle with a running task and no live text: no events, no rebuilds.
    v16ResetDiag();
    final idleStart = bodies.length;
    for (var i = 0; i < 600; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    await _pumpMicro(tester);
    final idlePolls = bodies.length - idleStart;
    final idleDiag = _diag();
    expect(idleDiag['rebuildTimelineCalls'] ?? 0, 0);
    expect(idleDiag['taskRowsBuilt'] ?? 0, 0);
    expect(idleDiag['timelineValueNotifications'] ?? 0, 0);
    expect(idleDiag['detailBuilds'] ?? 0, 0);
    expect(idleDiag['taskActivityCalls'] ?? 0, 0);
    expect(idleDiag['refreshTailCalls'], idlePolls);
    expect(idleDiag['refreshNoChangePolls'], idlePolls);
    final idleResult = {'polls': idlePolls, ..._brief(idleDiag)};

    // Append exactly one persisted event on the next poll.
    v16ResetDiag();
    stage = 1;
    final oneStart = bodies.length;
    for (var i = 0; i < 40 && bodies.length == oneStart; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    await _pumpMicro(tester);
    final oneDiag = _diag();
    expect(oneDiag['rebuildTimelineCalls'], 1);
    expect(oneDiag['actualBatch'], 1);
    expect(oneDiag['buildInputEvents'], 51);
    expect(oneDiag['timelineValueNotifications'], 1);
    expect(oneDiag['taskRowsBuilt'], 1);
    expect(oneDiag['taskRowsCount'], 51);
    expect(oneDiag['refreshChangedPolls'], 1);
    final oneResult = {'polls': bodies.length - oneStart, ..._brief(oneDiag)};

    // Append eight persisted events in one poll (batch update).
    v16ResetDiag();
    final eightStart = bodies.length;
    for (var i = 0; i < 40 && bodies.length == eightStart; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    await _pumpMicro(tester);
    final eightDiag = _diag();
    expect(eightDiag['rebuildTimelineCalls'], 1);
    expect(eightDiag['actualBatch'], 8);
    expect(eightDiag['buildInputEvents'], 59);
    expect(eightDiag['timelineValueNotifications'], 1);
    expect(eightDiag['taskRowsBuilt'], 1);
    expect(eightDiag['taskRowsCount'], 59);
    expect(eightDiag['refreshChangedPolls'], 1);
    final eightResult = {'polls': bodies.length - eightStart, ..._brief(eightDiag)};

    // ignore: avoid_print
    print('V16TG|PROBE|${jsonEncode({
      'case': 'open_idle_append',
      'open': openResult,
      'idle30s': idleResult,
      'append1': oneResult,
      'append8': eightResult,
    })}');
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('probe: live-only thinking and 30s streaming cadence', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1600);
    addTearDown(tester.view.reset);
    final settings = await _settings();
    final bodies = <Map<String, dynamic>>[];
    var liveCalls = 0;
    var liveText = '';
    var varying = false;
    v16ResetDiag();
    await tester.pumpWidget(_app(BunnyTaskDetailPage(
      sessionId: 'task-1',
      settings: settings,
      call: (action, [body]) async {
        bodies.add(Map<String, dynamic>.from(body ?? const <String, dynamic>{}));
        final after = body?['afterSeq'] as int?;
        if (after == null) {
          return _page(60, _messages(1, 50), afterSeq: 0, hasMore: true, nextCursor: 50);
        }
        if (after == 10 && bodies.length == 2) {
          return _page(60, _messages(11, 60), afterSeq: 10, hasMore: false, nextCursor: 60);
        }
        liveCalls++;
        if (varying) liveText = '流式思考 $liveCalls';
        return _page(60, const [], afterSeq: 60, hasMore: false, nextCursor: 60,
            liveThinking: {'roundId': 'r-live', 'step': 1, 'text': liveText});
      },
    )));
    await _pumpMicro(tester);

    // First live item appears: one full rebuild including the transient item.
    v16ResetDiag();
    liveText = '第一段思考';
    final liveStart = bodies.length;
    for (var i = 0; i < 40 && bodies.length == liveStart; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    await _pumpMicro(tester);
    final firstLiveDiag = _diag();
    expect(firstLiveDiag['rebuildTimelineCalls'], 1);
    expect(firstLiveDiag['buildInputEvents'], 51);
    expect(firstLiveDiag['timelineValueNotifications'], 1);
    final firstLive = {'polls': bodies.length - liveStart, ..._brief(firstLiveDiag)};

    // Text-only delta: no full rebuild, only the live notifier changes.
    v16ResetDiag();
    liveText = '第二段思考';
    final deltaStart = bodies.length;
    await tester.pump(const Duration(milliseconds: 280));
    await _pumpMicro(tester);
    final deltaDiag = _diag();
    expect(bodies.length, greaterThan(deltaStart));
    expect(deltaDiag['rebuildTimelineCalls'] ?? 0, 0);
    expect(deltaDiag['buildInputEvents'] ?? 0, 0);
    expect(deltaDiag['timelineValueNotifications'] ?? 0, 0);
    expect(deltaDiag['taskRowsBuilt'] ?? 0, 0);
    expect(deltaDiag['liveDeltaPolls'], 1);
    expect(deltaDiag['liveNotifications'], 1);
    final deltaResult = {'polls': bodies.length - deltaStart, ..._brief(deltaDiag)};

    // Same text again: no build, no notification.
    v16ResetDiag();
    final sameStart = bodies.length;
    await tester.pump(const Duration(milliseconds: 280));
    await _pumpMicro(tester);
    final sameDiag = _diag();
    expect(bodies.length, greaterThan(sameStart));
    expect(sameDiag['rebuildTimelineCalls'] ?? 0, 0);
    expect(sameDiag['liveNotifications'] ?? 0, 0);
    expect(sameDiag['liveDeltaPolls'] ?? 0, 0);
    expect(sameDiag['refreshNoChangePolls'], bodies.length - sameStart);
    final sameResult = {'polls': bodies.length - sameStart, ..._brief(sameDiag)};

    // 30s streaming text changes on every poll: 280ms cadence, no full rebuild.
    v16ResetDiag();
    varying = true;
    final streamStart = bodies.length;
    for (var i = 0; i < 600; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    await _pumpMicro(tester);
    final streamPolls = bodies.length - streamStart;
    final streamDiag = _diag();
    expect(streamDiag['rebuildTimelineCalls'] ?? 0, 0);
    expect(streamDiag['buildInputEvents'] ?? 0, 0);
    expect(streamDiag['timelineValueNotifications'] ?? 0, 0);
    expect(streamDiag['liveDeltaPolls'], streamPolls);
    expect(streamDiag['liveNotifications'], streamPolls);
    expect(streamDiag['taskActivityCalls'] ?? 0, 0);
    final streamResult = {'polls': streamPolls, 'perSecond': (streamPolls / 30 * 100).round() / 100, ..._brief(streamDiag)};

    // 30s idle with the same live text already present: pace backs off.
    v16ResetDiag();
    varying = false;
    final idleStart = bodies.length;
    for (var i = 0; i < 600; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    await _pumpMicro(tester);
    final liveIdlePolls = bodies.length - idleStart;
    final liveIdleDiag = _diag();
    expect(liveIdleDiag['rebuildTimelineCalls'] ?? 0, 0);
    expect(liveIdleDiag['timelineValueNotifications'] ?? 0, 0);
    expect(liveIdleDiag['liveNotifications'] ?? 0, 0);
    final liveIdleResult = {'polls': liveIdlePolls, ..._brief(liveIdleDiag)};

    // ignore: avoid_print
    print('V16TG|PROBE|${jsonEncode({
      'case': 'live_only',
      'firstLiveAppearance': firstLive,
      'liveTextDelta': deltaResult,
      'liveSameText': sameResult,
      'streaming30s': streamResult,
      'liveIdle30s': liveIdleResult,
    })}');
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('probe: todo and updatedAt-only polls rebuild nothing', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1600);
    addTearDown(tester.view.reset);
    final settings = await _settings();
    final bodies = <Map<String, dynamic>>[];
    var todoDone = 0;
    v16ResetDiag();
    await tester.pumpWidget(_app(BunnyTaskDetailPage(
      sessionId: 'task-1',
      settings: settings,
      call: (action, [body]) async {
        bodies.add(Map<String, dynamic>.from(body ?? const <String, dynamic>{}));
        final after = body?['afterSeq'] as int?;
        if (after == null) {
          return _page(60, _messages(1, 50), afterSeq: 0, hasMore: true, nextCursor: 50, todoDone: todoDone);
        }
        if (after == 10 && bodies.length == 2) {
          return _page(60, _messages(11, 60), afterSeq: 10, hasMore: false, nextCursor: 60, todoDone: todoDone);
        }
        todoDone = todoDone == 0 ? 1 : 0;
        return _page(60, const [], afterSeq: 60, hasMore: false, nextCursor: 60, todoDone: todoDone);
      },
    )));
    await _pumpMicro(tester);
    v16ResetDiag();
    final start = bodies.length;
    for (var i = 0; i < 300; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    await _pumpMicro(tester);
    final polls = bodies.length - start;
    final diag = _diag();
    expect(polls, greaterThan(5));
    expect(diag['rebuildTimelineCalls'] ?? 0, 0);
    expect(diag['taskRowsBuilt'] ?? 0, 0);
    expect(diag['timelineValueNotifications'] ?? 0, 0);
    expect(diag['detailBuilds'] ?? 0, 0);
    expect(diag['refreshNoChangePolls'], polls);
    // ignore: avoid_print
    print('V16TG|PROBE|${jsonEncode({
      'case': 'todo_metadata_only',
      'pollsOver15s': polls,
      ..._brief(diag),
    })}');
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });
}
