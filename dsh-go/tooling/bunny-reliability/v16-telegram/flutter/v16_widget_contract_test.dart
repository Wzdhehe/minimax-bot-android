// SPDX-License-Identifier: AGPL-3.0-only
// V16 clean-tree widget contract fixture. Verifies the real BunnyTaskDetailPage
// load/poll call sequence and mounted list counts without any product edits.
// Synthetic task/events only; no network, APK or device claims.

import 'dart:convert';

import 'package:dsh_app/bunny/bunny_chat_interactions.dart';
import 'package:dsh_app/bunny/bunny_settings.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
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

Map<String, dynamic> _task(int latestSeq, {String state = 'running'}) => <String, dynamic>{
  'sessionId': 'task-1',
  'title': 'V16 合成任务',
  'state': state,
  'createdAtMs': v16BaseMs - 1000,
  'updatedAtMs': v16BaseMs + latestSeq * 13,
  'latestSeq': latestSeq,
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
}) => <String, dynamic>{
  'task': _task(latestSeq),
  'events': events,
  'nextCursor': nextCursor ?? (events.isEmpty ? afterSeq : events.last['seq']),
  'hasMore': hasMore,
  if (liveThinking != null) 'liveThinking': liveThinking,
  'widgetsEnabled': false,
};

List<Map<String, dynamic>> _messages(int from, int to) => [
  for (var i = from; i <= to; i++) v16AssistantMessage(i, '事件 $i', messageId: 'a$i'),
];

int _itemCount(WidgetTester tester) => tester.widget<BunnyChatList>(find.byType(BunnyChatList)).itemCount;

Future<void> _pumpMicro(WidgetTester tester) async {
  for (var i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 10));
  }
}

void main() {
  testWidgets('opening a 50000-event running task loads only the latest 50 and builds one sliver list', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1600);
    addTearDown(tester.view.reset);
    final settings = await _settings();
    final bodies = <Map<String, dynamic>>[];
    await tester.pumpWidget(_app(BunnyTaskDetailPage(
      sessionId: 'task-1',
      settings: settings,
      call: (action, [body]) async {
        expect(action, 'task');
        bodies.add(Map<String, dynamic>.from(body ?? const <String, dynamic>{}));
        final after = body?['afterSeq'] as int?;
        if (after == null) {
          return _page(50000, _messages(1, 50), afterSeq: 0, hasMore: true, nextCursor: 50);
        }
        if (after == 49950) {
          return _page(50000, _messages(49951, 50000), afterSeq: 49950, hasMore: false, nextCursor: 50000);
        }
        throw StateError('unexpected afterSeq=$after body=$body');
      },
    )));
    await _pumpMicro(tester);
    expect(bodies.length, 2);
    expect(bodies[0].containsKey('afterSeq'), isFalse);
    expect(bodies[1]['afterSeq'], 49950);
    expect(bodies[1].containsKey('limit'), isFalse);
    expect(bodies.any((b) => (b['limit'] as int? ?? 0) > 50), isFalse);
    final count = _itemCount(tester);
    expect(count, lessThan(70));
    expect(find.byKey(const Key('bunny.task.message.50000')), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.message.1')), findsNothing);
    expect(find.byKey(const Key('bunny.task.message.49951')), findsNothing);
    // ignore: avoid_print
    print('V16TG|WIDGET|${jsonEncode({
      'case': 'open_50000',
      'dbTotalEvents': 50000,
      'loadedEvents': 50,
      'requests': bodies,
      'itemCount': count,
      'renderedMessageKey50000': true,
      'renderedMessageKey1': false,
    })}');
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('running task appends one then eight persisted events on tail polls', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1600);
    addTearDown(tester.view.reset);
    final settings = await _settings();
    final bodies = <Map<String, dynamic>>[];
    var phase = 0;
    await tester.pumpWidget(_app(BunnyTaskDetailPage(
      sessionId: 'task-1',
      settings: settings,
      call: (action, [body]) async {
        expect(action, 'task');
        bodies.add(Map<String, dynamic>.from(body ?? const <String, dynamic>{}));
        final after = body?['afterSeq'] as int?;
        if (after == null) {
          return _page(60, _messages(1, 50), afterSeq: 0, hasMore: true, nextCursor: 50);
        }
        if (after == 10 && bodies.length == 2) {
          return _page(60, _messages(11, 60), afterSeq: 10, hasMore: false, nextCursor: 60);
        }
        if (after == 60 && phase == 0) {
          phase = 1;
          return _page(61, _messages(61, 61), afterSeq: 60, hasMore: false, nextCursor: 61);
        }
        if (after == 61 && phase == 1) {
          phase = 2;
          return _page(69, _messages(62, 69), afterSeq: 61, hasMore: false, nextCursor: 69);
        }
        return _page(69, const [], afterSeq: after ?? 0, hasMore: false, nextCursor: after ?? 69);
      },
    )));
    await _pumpMicro(tester);
    final openCount = _itemCount(tester);
    expect(openCount, greaterThanOrEqualTo(50));
    await tester.pump(const Duration(milliseconds: 650));
    await tester.pump(const Duration(milliseconds: 10));
    await tester.pump(const Duration(milliseconds: 10));
    final afterOne = _itemCount(tester);
    expect(afterOne, openCount + 1);
    expect(find.byKey(const Key('bunny.task.message.61')), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 650));
    await tester.pump(const Duration(milliseconds: 10));
    await tester.pump(const Duration(milliseconds: 10));
    final afterEight = _itemCount(tester);
    expect(afterEight, afterOne + 8);
    expect(find.byKey(const Key('bunny.task.message.69')), findsOneWidget);
    expect(bodies.length, greaterThanOrEqualTo(4));
    expect(bodies[2]['afterSeq'], 60);
    expect(bodies[3]['afterSeq'], 61);
    // ignore: avoid_print
    print('V16TG|WIDGET|${jsonEncode({
      'case': 'append_1_then_8',
      'requests': bodies.take(4).toList(),
      'itemCountOpen': openCount,
      'itemCountAfter1': afterOne,
      'itemCountAfter8': afterEight,
      'delta1': afterOne - openCount,
      'delta8': afterEight - afterOne,
    })}');
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });

  testWidgets('live-only thinking text keeps persisted 50 events and cursor unchanged', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 1600);
    addTearDown(tester.view.reset);
    final settings = await _settings();
    final bodies = <Map<String, dynamic>>[];
    var liveText = '正在思考一';
    var liveCalls = 0;
    await tester.pumpWidget(_app(BunnyTaskDetailPage(
      sessionId: 'task-1',
      settings: settings,
      call: (action, [body]) async {
        expect(action, 'task');
        bodies.add(Map<String, dynamic>.from(body ?? const <String, dynamic>{}));
        final after = body?['afterSeq'] as int?;
        if (after == null) {
          return _page(60, _messages(1, 50), afterSeq: 0, hasMore: true, nextCursor: 50);
        }
        if (after == 10 && bodies.length == 2) {
          return _page(60, _messages(11, 60), afterSeq: 10, hasMore: false, nextCursor: 60);
        }
        liveCalls++;
        final text = liveCalls == 1 ? liveText : '正在思考二';
        return _page(
          60,
          const [],
          afterSeq: 60,
          hasMore: false,
          nextCursor: 60,
          liveThinking: {'roundId': 'r-live', 'step': 1, 'text': text},
        );
      },
    )));
    await _pumpMicro(tester);
    final openCount = _itemCount(tester);
    // First poll adds a live thinking item (no persisted events).
    await tester.pump(const Duration(milliseconds: 650));
    await tester.pump(const Duration(milliseconds: 10));
    await tester.pump(const Duration(milliseconds: 10));
    final afterLive1 = _itemCount(tester);
    // First live appearance adds one transient thinking row; persisted events stay 50.
    expect(afterLive1, openCount + 1);
    expect(bodies.last['afterSeq'], 60);
    // Second poll changes only the live text (280ms cadence with live).
    await tester.pump(const Duration(milliseconds: 280));
    await tester.pump(const Duration(milliseconds: 10));
    await tester.pump(const Duration(milliseconds: 10));
    final afterLive2 = _itemCount(tester);
    expect(afterLive2, afterLive1);
    expect(bodies.last['afterSeq'], 60);
    // ignore: avoid_print
    print('V16TG|WIDGET|${jsonEncode({
      'case': 'live_only',
      'itemCountOpen': openCount,
      'itemCountAfterLive1': afterLive1,
      'itemCountAfterLive2': afterLive2,
      'cursorStayedAt60': bodies.skip(2).every((b) => b['afterSeq'] == 60),
      'pollBodiesAfterOpen': bodies.skip(2).toList(),
    })}');
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });
}
