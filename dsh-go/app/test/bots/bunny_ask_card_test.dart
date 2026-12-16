// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_ask_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('pending countdown can skip, reopen shows relative time and submits answer', (tester) async {
    final base = DateTime(2026, 12, 15, 10, 0);
    final now = DateTime(2026, 12, 15, 10, 0, 5);
    var skipped = 0;
    String? answer;
    final ask = {
      'steps': [
        {
          'question': 'Which?',
          'multiple': false,
          'options': [
            {'label': 'One', 'description': 'first'},
            {'label': 'Two', 'description': 'second'},
          ],
        },
      ],
      'createdAt': base.millisecondsSinceEpoch,
      'status': 'pending',
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'ask-1',
        ask: ask,
        now: () => now,
        onSkip: (id) async => skipped++,
        onAnswer: (id, text) async => answer = text,
      ),
    )));
    await tester.pump();
    expect(find.text('Which?'), findsOneWidget);
    expect(find.text('刚刚 55s'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.ask.skip.ask-1')));
    await tester.pump();
    expect(skipped, 1);

    final skippedAsk = {
      ...ask,
      'status': 'skipped',
      'skippedAt': base.millisecondsSinceEpoch + 60000,
    };
    final later = base.add(const Duration(minutes: 4, seconds: 5));
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'ask-1',
        ask: skippedAsk,
        now: () => later,
        onSkip: (id) async => skipped++,
        onAnswer: (id, text) async => answer = text,
      ),
    )));
    await tester.pump();
    expect(find.textContaining('已跳过 ·'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.countdown.ask-1')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.ask.answer.ask-1')));
    await tester.pump();
    expect(find.text('4分钟前'), findsOneWidget);
    expect(find.byKey(const Key('bunny.ask.countdown.ask-1')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.ask.option.ask-1.0.One')));
    await tester.pump();
    await tester.enterText(find.byKey(const Key('bunny.ask.custom.ask-1.0')), '补充');
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.submit.ask-1')));
    await tester.pump();
    expect(answer, 'One、补充');
  });

  testWidgets('multiple steps and multiple selection build a structured answer', (tester) async {
    String? answer;
    final ask = {
      'steps': [
        {
          'question': 'Pick many',
          'multiple': true,
          'options': [
            {'label': 'A', 'description': ''},
            {'label': 'B', 'description': ''},
          ],
        },
        {
          'question': 'Pick one',
          'multiple': false,
          'options': [
            {'label': 'C', 'description': ''},
          ],
        },
      ],
      'createdAt': DateTime.now().millisecondsSinceEpoch,
      'status': 'pending',
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'm2',
        ask: ask,
        onSkip: (id) async {},
        onAnswer: (id, text) async => answer = text,
      ),
    )));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.option.m2.0.A')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.option.m2.0.B')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.option.m2.1.C')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.submit.m2')));
    await tester.pump();
    expect(answer, 'Pick many: A、B\nPick one: C');
  });

  testWidgets('expired pending ask auto-skips once through the server callback', (tester) async {
    final base = DateTime(2026, 12, 15, 10, 0);
    var skipped = 0;
    final ask = {
      'steps': [
        {
          'question': 'Q',
          'multiple': false,
          'options': [],
        },
      ],
      'createdAt': base.millisecondsSinceEpoch,
      'status': 'pending',
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'm3',
        ask: ask,
        now: () => base.add(const Duration(seconds: 61)),
        onSkip: (id) async => skipped++,
        onAnswer: (id, text) async {},
      ),
    )));
    await tester.pump(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 1));
    expect(skipped, 1);
  });

  testWidgets('permission ask renders a shield and submits the localized allow answer', (tester) async {
    String? answer;
    final ask = {
      'steps': [
        {
          'question': 'Bunny 请求将文件「joke.txt」移动到「Trash」。是否允许？',
          'multiple': false,
          'options': [
            {'label': 'allow', 'description': ''},
            {'label': 'deny', 'description': ''},
          ],
        },
      ],
      'createdAt': DateTime.now().millisecondsSinceEpoch,
      'status': 'pending',
      'permission': {'action': 'move_deliverable', 'params': {'id': 'f1', 'folder': 'Trash'}, 'risk': 'high'},
    };
    await tester.pumpWidget(bunnyApp(Scaffold(
      body: BunnyAskCard(
        messageId: 'perm-1',
        ask: ask,
        onSkip: (id) async {},
        onAnswer: (id, text) async => answer = text,
      ),
    )));
    await tester.pump();
    expect(find.byKey(const Key('bunny.ask.permission.perm-1')), findsOneWidget);
    expect(find.text('允许'), findsOneWidget);
    expect(find.text('拒绝'), findsOneWidget);
    expect(find.text('仅本次允许'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.ask.option.perm-1.0.allow')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.ask.submit.perm-1')));
    await tester.pump();
    expect(answer, '允许');
  });

  test('relative time formatting', () {
    final base = DateTime(2026, 12, 15, 10, 0);
    expect(bunnyRelativeTime(base, base.add(const Duration(seconds: 10)), zh: true), '刚刚');
    expect(bunnyRelativeTime(base, base.add(const Duration(minutes: 4)), zh: true), '4分钟前');
    expect(bunnyRelativeTime(base, base.add(const Duration(hours: 3)), zh: true), '3小时前');
    expect(bunnyRelativeTime(base, base.add(const Duration(days: 2)), zh: false), '2d ago');
  });
}
