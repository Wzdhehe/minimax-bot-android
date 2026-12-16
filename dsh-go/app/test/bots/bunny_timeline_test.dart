// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_timeline.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

Map<String, dynamic> _row(String id, int? createdAtMs, {String role = 'assistant', String? text}) => <String, dynamic>{
  'id': id,
  'role': role,
  'text': text ?? id,
  'createdAtMs': ?createdAtMs,
};

int _at(int year, int month, int day, int hour, int minute, [int second = 0]) =>
    DateTime(year, month, day, hour, minute, second).millisecondsSinceEpoch;

void _background(WidgetTester tester) {
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
}

void _foreground(WidgetTester tester) {
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
}

void main() {
  test('only safe positive persisted times are accepted', () {
    expect(bunnyMessageCreatedAtMs({'createdAtMs': 1}), 1);
    expect(bunnyMessageCreatedAtMs({'createdAtMs': bunnyMessageMaxTimeMs}), bunnyMessageMaxTimeMs);
    for (final bad in <Object?>[null, 0, -1, bunnyMessageMaxTimeMs + 1, 1.5, '1797416400000', true]) {
      expect(bunnyMessageCreatedAtMs({'createdAtMs': bad}), isNull, reason: 'value: $bad');
    }
    expect(bunnyMessageCreatedAtMs(const <String, dynamic>{}), isNull);
  });

  test('marks the first reliable time, local day changes and five minute gaps only', () {
    final first = _at(2026, 11, 6, 23, 50);
    final fourMinutes = first + 4 * 60 * 1000;
    final fiveMinutes = fourMinutes + 5 * 60 * 1000;
    final nextDay = _at(2026, 11, 7, 0, 0);
    final threeMinutes = nextDay + 3 * 60 * 1000;
    final later = threeMinutes + 5 * 60 * 1000;
    final messages = [
      _row('a0', first),
      _row('a1', fourMinutes),
      _row('a2', fiveMinutes),
      _row('a3', nextDay),
      _row('a4', threeMinutes),
      _row('missing', null),
      _row('a5', later),
    ];
    final marks = bunnyTimelineMarks(messages);
    expect(marks.keys.toList(), ['a0', 'a2', 'a3', 'a5']);
    expect(marks['a0']!.previousMs, isNull);
    expect(marks['a2']!.previousMs, fourMinutes);
    expect(marks['a3']!.previousMs, fiveMinutes);
    expect(marks['a5']!.previousMs, threeMinutes, reason: 'rows without time do not advance the comparison');
  });

  test('mergeBunnyLatest keeps older pages, lets the newest page win and drops temporary rows', () {
    final m0 = _row('m0', 1, text: 'old');
    final m1Stale = _row('m1', 2, text: 'stale');
    final m1Fresh = _row('m1', 2, text: 'fresh');
    final m2 = _row('m2', 3);
    final current = [
      m0,
      m1Stale,
      {'id': 'local-1', 'role': 'user', 'text': 'pending', '_pending': true},
      {'id': 'local-2', 'role': 'user', 'text': 'failed', '_pending': false, '_error': 'send_failed'},
    ];
    final merged = mergeBunnyLatest(
      current: current,
      latest: [m1Fresh, m2, m2],
      currentCursor: 'cursor-old',
      latestCursor: 'cursor-latest',
    );
    expect(merged.messages.map((row) => row['id']), ['m0', 'm1', 'm2']);
    expect(merged.messages[1]['text'], 'fresh');
    expect(merged.nextCursor, 'cursor-old');

    final overlapping = mergeBunnyLatest(
      current: [m1Fresh],
      latest: [m1Fresh, m2],
      currentCursor: 'cursor-old',
      latestCursor: 'cursor-latest',
    );
    expect(overlapping.messages.map((row) => row['id']), ['m1', 'm2']);
    expect(overlapping.nextCursor, 'cursor-latest', reason: 'no older prefix remains');

    final disjoint = mergeBunnyLatest(
      current: [m0],
      latest: [m2],
      currentCursor: 'cursor-old',
      latestCursor: 'cursor-latest',
    );
    expect(disjoint.messages.map((row) => row['id']), ['m0', 'm2']);
    expect(disjoint.nextCursor, 'cursor-old');

    final empty = mergeBunnyLatest(
      current: [m0],
      latest: const [],
      currentCursor: 'cursor-old',
      latestCursor: null,
    );
    expect(empty.messages, isEmpty);
    expect(empty.nextCursor, isNull);
    empty.messages.add(_row('later', 4));
    expect(empty.messages.single['id'], 'later', reason: 'merge results stay growable for optimistic sends');
  });

  test('mergeBunnyOlder is ordered, idempotent and drops boundary duplicates', () {
    final current = [_row('m3', 3), _row('m4', 4)];
    final older = [_row('m1', 1), _row('m2', 2), _row('m2', 2), _row('m3', 3)];
    final merged = mergeBunnyOlder(current: current, older: older, nextCursor: 'cursor-older');
    expect(merged.messages.map((row) => row['id']), ['m1', 'm2', 'm3', 'm4']);
    expect(merged.nextCursor, 'cursor-older');
    final again = mergeBunnyOlder(current: merged.messages, older: older, nextCursor: null);
    expect(again.messages.map((row) => row['id']), ['m1', 'm2', 'm3', 'm4']);
    expect(again.nextCursor, isNull);
  });

  test('a thousand mixed messages page, refresh and dedupe without losing order or times', () {
    final base = DateTime(2026, 11, 1, 8, 0).millisecondsSinceEpoch;
    var time = base;
    final all = <Map<String, dynamic>>[];
    for (var i = 0; i < 1000; i++) {
      time += i % 7 == 0 ? 6 * 60 * 1000 : 37 * 1000;
      all.add(_row('m$i', i % 13 == 0 ? null : time, role: i.isEven ? 'assistant' : 'user'));
    }

    // Verify separator marks are exactly the first reliable message, local day
    // changes and gaps of at least five minutes between adjacent reliable rows.
    final marks = bunnyTimelineMarks(all);
    int? previous;
    DateTime? previousDate;
    var expectedMarks = 0;
    for (final row in all) {
      final ms = bunnyMessageCreatedAtMs(row);
      if (ms == null) continue;
      final date = DateTime.fromMillisecondsSinceEpoch(ms);
      final crossesDay = previousDate != null &&
          (previousDate.year != date.year || previousDate.month != date.month || previousDate.day != date.day);
      final gap = previous == null ? null : (ms - previous).abs();
      final expected = previous == null || crossesDay || gap! >= bunnyMessageTimeGapMs;
      expect(marks.containsKey('${row['id']}'), expected, reason: 'message ${row['id']}');
      if (expected) expectedMarks++;
      previous = ms;
      previousDate = date;
    }
    expect(marks.length, expectedMarks);
    expect(expectedMarks, greaterThan(50));
    expect(marks.length, lessThan(1000));

    // Walk older pages until the beginning.
    var current = all.sublist(970);
    String? cursor = 'c970';
    for (var end = 970; end > 0; end -= 30) {
      final start = end - 30 < 0 ? 0 : end - 30;
      final older = all.sublist(start, end);
      final next = start > 0 ? 'c$start' : null;
      final merged = mergeBunnyOlder(current: current, older: older, nextCursor: next);
      current = merged.messages;
      cursor = merged.nextCursor;
    }
    expect(current.length, 1000);
    expect(cursor, isNull);
    expect(current.map((row) => row['id']).toList(), all.map((row) => row['id']).toList());

    // Two new messages arrive while older pages are loaded: the latest window
    // shifts by two and refresh keeps every older or dropped-off message.
    final withNew = [
      ...all,
      _row('m1000', time + 6 * 60 * 1000),
      _row('m1001', time + 12 * 60 * 1000),
    ];
    final refreshed = mergeBunnyLatest(
      current: current,
      latest: withNew.sublist(972),
      currentCursor: cursor,
      latestCursor: 'c972',
    );
    expect(refreshed.messages.length, 1002);
    expect(refreshed.messages.map((row) => row['id']).toList(), withNew.map((row) => row['id']).toList());
    expect(refreshed.nextCursor, isNull, reason: 'all older pages were already loaded');

    // A refresh part-way through paging keeps the loaded prefix and its cursor.
    final mid = all.sublist(820);
    final midMerge = mergeBunnyLatest(
      current: mid,
      latest: withNew.sublist(972),
      currentCursor: 'c820',
      latestCursor: 'c972',
    );
    expect(midMerge.messages.length, 182);
    expect(midMerge.messages.first['id'], 'm820');
    expect(midMerge.messages.last['id'], 'm1001');
    expect(midMerge.messages.map((row) => row['id']).toSet().length, 182);
    expect(midMerge.nextCursor, 'c820');
  });

  testWidgets('timeline separators and selected full local time follow persisted rows', (tester) async {
    tester.view.physicalSize = const Size(420, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final client = FakeBunnyClient();
    final dayOne = _at(2026, 11, 6, 23, 50);
    final fourLater = dayOne + 4 * 60 * 1000;
    final dayTwo = _at(2026, 11, 7, 0, 10);
    client.state['messages'] = [
      _row('a0', dayOne, text: '第一'),
      _row('u1', fourLater, role: 'user', text: '四分钟后'),
      _row('a1', dayTwo, text: '跨日'),
      _row('u2', null, role: 'user', text: '无时间'),
    ];
    final settings = await memorySettings();
    final copied = mockClipboard(tester);
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('bunny.time.a0')), findsOneWidget);
    expect(find.byKey(const Key('bunny.time.u1')), findsNothing);
    expect(find.byKey(const Key('bunny.time.a1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.time.u2')), findsNothing);
    final context = tester.element(find.byKey(const Key('bunny.bubble.a0')));
    final localizations = MaterialLocalizations.of(context);
    final always24 = MediaQuery.alwaysUse24HourFormatOf(context);
    String separatorText(String id) => tester
        .widget<Text>(find.descendant(of: find.byKey(Key('bunny.time.$id')), matching: find.byType(Text)))
        .data!;
    final firstText = separatorText('a0');
    expect(firstText, contains(localizations.formatShortDate(DateTime.fromMillisecondsSinceEpoch(dayOne))));
    expect(firstText, contains(localizations.formatTimeOfDay(TimeOfDay.fromDateTime(DateTime.fromMillisecondsSinceEpoch(dayOne)), alwaysUse24HourFormat: always24)));
    final crossDayText = separatorText('a1');
    expect(crossDayText, contains(localizations.formatShortDate(DateTime.fromMillisecondsSinceEpoch(dayTwo))));
    expect(crossDayText, contains(localizations.formatTimeOfDay(TimeOfDay.fromDateTime(DateTime.fromMillisecondsSinceEpoch(dayTwo)), alwaysUse24HourFormat: always24)));

    final bubbleRect = tester.getRect(find.byKey(const Key('bunny.bubble.a0')));
    expect(find.byKey(const Key('bunny.fulltime.a0')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.bubble.a0')));
    await tester.pump();
    expect(find.byKey(const Key('bunny.fulltime.a0')), findsOneWidget);
    final fullTime = tester.widget<Text>(find.byKey(const Key('bunny.fulltime.a0'))).data!;
    expect(fullTime, contains(localizations.formatFullDate(DateTime.fromMillisecondsSinceEpoch(dayOne))));
    expect(fullTime, contains(localizations.formatTimeOfDay(TimeOfDay.fromDateTime(DateTime.fromMillisecondsSinceEpoch(dayOne)), alwaysUse24HourFormat: always24)));
    expect(tester.getRect(find.byKey(const Key('bunny.bubble.a0'))), bubbleRect);

    await tester.tap(find.byKey(const Key('bunny.copy.a0')));
    await tester.pump();
    expect(copied, ['第一']);
    await tester.tap(find.byKey(const Key('bunny.reply.a0')));
    await tester.pump();
    expect(find.byKey(const Key('bunny.quote')), findsOneWidget);
    expect(find.textContaining('Bunny: 第一'), findsOneWidget);

    await tester.tap(find.byKey(const Key('bunny.bubble.u2')));
    await tester.pump();
    expect(find.byKey(const Key('bunny.fulltime.u2')), findsNothing);
    expect(find.byKey(const Key('bunny.copy.u2')), findsOneWidget);
  });

  testWidgets('time formatting follows the 12/24 hour preference', (tester) async {
    tester.view.physicalSize = const Size(420, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final client = FakeBunnyClient();
    client.state['messages'] = [_row('a0', _at(2026, 11, 6, 23, 50), text: '夜间')];
    final settings = await memorySettings();
    Widget withPreference(bool use24) => bunnyApp(
          Builder(
            builder: (context) => MediaQuery(
              data: MediaQuery.of(context).copyWith(alwaysUse24HourFormat: use24),
              child: BunnyHome(client: client, settings: settings),
            ),
          ),
        );
    await tester.pumpWidget(withPreference(true));
    await tester.pumpAndSettle();
    String text() => tester
        .widget<Text>(find.descendant(of: find.byKey(const Key('bunny.time.a0')), matching: find.byType(Text)))
        .data!;
    final text24 = text();
    expect(text24, contains('23:50'));
    await tester.pumpWidget(withPreference(false));
    await tester.pumpAndSettle();
    final text12 = text();
    expect(text12, isNot(text24));
    expect(text12, isNot(contains('23:50')));
    expect(text12, contains('11:50'));
  });

  testWidgets('refresh after backgrounding keeps loaded older pages and dedupes boundary marks', (tester) async {
    tester.view.physicalSize = const Size(420, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final client = FakeBunnyClient();
    final t1000 = _at(2026, 11, 7, 10, 0);
    final t1004 = t1000 + 4 * 60 * 1000;
    final t1005 = t1000 + 5 * 60 * 1000;
    final t1020 = t1000 + 20 * 60 * 1000;
    client.state['messages'] = [
      _row('u2', t1004, role: 'user', text: '边界旧'),
      _row('u3', t1005, role: 'user', text: '边界新'),
    ];
    client.state['nextCursor'] = 'c-latest';
    client.older = [_row('u1', t1000, role: 'user', text: '更早')];
    client.olderCursor = 'c-older';
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.loadOlder')));
    await tester.pumpAndSettle();
    expect(client.calls.where((call) => call.$1 == 'history').single.$2, {'before': 'c-latest'});
    expect(find.text('更早'), findsOneWidget);
    expect(find.byKey(const Key('bunny.time.u1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.time.u2')), findsNothing, reason: 'boundary row is four minutes after u1');
    expect(find.byKey(const Key('bunny.time.u3')), findsNothing);
    final stateCalls = client.calls.where((call) => call.$1 == 'state').length;

    // A paused app does not refresh; resuming refreshes once and merges the new
    // newest page without losing the loaded older page or duplicating marks.
    _background(tester);
    await tester.pump();
    expect(client.calls.where((call) => call.$1 == 'state').length, stateCalls);
    client.state['messages'] = [
      _row('u2', t1004, role: 'user', text: '边界旧'),
      _row('u3', t1005, role: 'user', text: '边界新'),
      _row('u4', t1020, role: 'user', text: '回来后新消息'),
    ];
    client.state['nextCursor'] = 'c-u2';
    _foreground(tester);
    await tester.pumpAndSettle();
    expect(client.calls.where((call) => call.$1 == 'state').length, stateCalls + 1);
    for (final (id, text) in [
      ('u1', '更早'),
      ('u2', '边界旧'),
      ('u3', '边界新'),
      ('u4', '回来后新消息'),
    ]) {
      expect(find.byKey(Key('bunny.bubble.$id')), findsOneWidget);
      expect(find.text(text), findsOneWidget);
    }
    expect(find.byKey(const Key('bunny.time.u1')), findsOneWidget);
    expect(find.byKey(const Key('bunny.time.u2')), findsNothing);
    expect(find.byKey(const Key('bunny.time.u3')), findsNothing);
    expect(find.byKey(const Key('bunny.time.u4')), findsOneWidget);
    expect(find.byKey(const Key('bunny.loadOlder')), findsOneWidget, reason: 'older prefix keeps the old cursor');
  });

  testWidgets('background refresh keeps the scroll offset and read/reply state', (tester) async {
    tester.view.physicalSize = const Size(420, 700);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final client = FakeBunnyClient();
    final base = _at(2026, 11, 7, 8, 0);
    client.state['messages'] = [
      for (var i = 0; i < 30; i++)
        _row('m$i', base + i * 6 * 60 * 1000, role: i.isEven ? 'assistant' : 'user', text: '消息 $i')
          ..addAll(i.isOdd ? {'read': true} : const <String, dynamic>{}),
    ];
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    final controller = tester.widget<ListView>(find.byType(ListView)).controller!;
    controller.jumpTo(300);
    await tester.pump();
    final before = controller.offset;
    expect(before, 300);

    _background(tester);
    _foreground(tester);
    await tester.pumpAndSettle();
    expect(tester.widget<ListView>(find.byType(ListView)).controller!.offset, before);
    expect(client.calls.where((call) => call.$1 == 'state').length, 2);
    controller.jumpTo(0);
    await tester.pump();
    expect(find.byKey(const Key('bunny.read.m29')), findsOneWidget);
    expect(find.text('消息 29'), findsOneWidget);
  });
}
