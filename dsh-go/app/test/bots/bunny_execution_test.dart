// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_execution.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  Finder key(String s) => find.byKey(Key(s));
  testWidgets('multiline draft grows, expands and keeps selection on collapse and sends the full draft', (t) async {
    await t.binding.setSurfaceSize(const Size(340, 720));
    addTearDown(() => t.binding.setSurfaceSize(null));
    final client = FakeBunnyClient();
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    final field = key('bunny.draft');
    final first = t.getSize(field).height;
    expect(key('bunny.draft.expand'), findsNothing);
    await t.enterText(field, 'One\nTwo');
    await t.pumpAndSettle();
    expect(t.getSize(field).height, greaterThan(first));
    expect(key('bunny.draft.expand'), findsNothing);
    final long = '内容自动换行 ' * 100;
    await t.enterText(field, long);
    await t.pumpAndSettle();
    await t.tap(key('bunny.draft.expand'));
    await t.pumpAndSettle();
    final expanded = key('bunny.draft.expanded');
    expect(t.getSize(expanded).height, greaterThan(350));
    await t.enterText(expanded, '${long}end');
    t.widget<TextField>(expanded).controller!.selection = const TextSelection.collapsed(offset: 3);
    await t.tap(key('bunny.draft.collapse'));
    await t.pumpAndSettle();
    expect(t.widget<TextField>(field).controller!.selection.baseOffset, 3);
    await t.tap(key('bunny.draft.expand'));
    await t.pumpAndSettle();
    await t.tap(key('bunny.draft.expanded.send'));
    await t.pump(const Duration(milliseconds: 500));
    expect(client.sentBodies.single['text'], '${long}end');
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('only outgoing bubbles over eight rendered lines fold', (t) async {
    final client = FakeBunnyClient();
    final long = List.generate(10, (i) => 'line $i').join('\n');
    client.state['messages'] = [
      {'id': 'a', 'role': 'assistant', 'text': long},
      {'id': 's', 'role': 'user', 'text': 'short'},
      {'id': 'b', 'role': 'user', 'text': long},
    ];
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    expect(key('bunny.fold.a'), findsNothing);
    expect(key('bunny.fold.s'), findsNothing);
    final button = key('bunny.fold.b');
    final bubble = key('bunny.bubble.b');
    final before = t.getSize(bubble).height;
    await Scrollable.ensureVisible(t.element(button), alignment: .45);
    await t.tap(button);
    await t.pumpAndSettle();
    expect(t.getSize(bubble).height, greaterThan(before));
    expect(find.text('收起'), findsOneWidget);
    await Scrollable.ensureVisible(t.element(button), alignment: .45);
    await t.tap(button);
    await t.pumpAndSettle();
    expect(t.getSize(bubble).height, before);
    expect(find.text('显示更多'), findsOneWidget);
  });
  testWidgets('task composer expands and a long outgoing assignment folds independently of replies', (t) async {
    await t.binding.setSurfaceSize(const Size(320, 720));
    addTearDown(() => t.binding.setSurfaceSize(null));
    final client = FakeBunnyClient();
    final long = '任务目标很长，需要换行。' * 24;
    String? sent;
    await t.pumpWidget(
      bunnyApp(
        BunnyHome(
          client: client,
          settings: await memorySettings(),
          taskChat: BunnyTaskChat(
            catalog: client.state,
            showTime: (_) {},
            send: (data) async {
              sent = data['text'];
              return true;
            },
            layout: (composer, bubble, restore) => Scaffold(
              body: Column(
                children: [
                  Expanded(
                    child: ListView(
                      children: [
                        bubble({'role': 'user', 'text': long, 'id': 'assignment'}),
                      ],
                    ),
                  ),
                  composer,
                ],
              ),
            ),
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    final button = key('bunny.fold.assignment');
    expect(button, findsOneWidget);
    await t.tap(button);
    await t.pumpAndSettle();
    expect(find.text('收起'), findsOneWidget);
    final input = key('bunny.task.append.field');
    await t.enterText(input, long);
    await t.pumpAndSettle();
    await t.tap(key('bunny.draft.expand'));
    await t.pumpAndSettle();
    await t.tap(key('bunny.draft.expanded.send'));
    await t.pumpAndSettle();
    expect(sent, long);
    expect(t.widget<TextField>(input).controller!.text, isEmpty);
    expect(key('bunny.draft.expand'), findsNothing);
  });

  testWidgets('stop a child in its owner session from the details panel', (t) async {
    final task = BunnyTaskModel.fromMap({
      'sessionId': 'task-a',
      'title': 'A',
      'state': 'running',
      'children': [
        {
          'id': 'agent-1',
          'prompt': 'Check totals',
          'status': 'running',
          'model': 'worker',
          'summaries': ['Progress'],
          'tools': [
            {'name': 'run_code', 'script': 'return 3'},
          ],
        },
      ],
    });
    bool stopped = false, refreshed = false;
    await t.pumpWidget(
      bunnyApp(
        Scaffold(
          body: ListView(
            children: [
              BunnyChildrenPanel(
                task: task,
                call: (action, [body]) async {
                  expect(action, 'task/child/stop');
                  expect(body, {'sessionId': 'task-a', 'id': 'agent-1'});
                  stopped = true;
                  return {};
                },
                refresh: () async {
                  refreshed = true;
                },
              ),
            ],
          ),
        ),
      ),
    );
    await t.tap(find.text('Check totals'));
    await t.pumpAndSettle();
    expect(find.textContaining('return 3'), findsOneWidget);
    await t.tap(find.text('停止此子 Agent'));
    await t.pumpAndSettle();
    expect(stopped && refreshed, isTrue);
  });

  testWidgets('Chief risk, automatic review and usage without quotas', (t) async {
    final client = FakeBunnyClient();
    final s = <String, dynamic>{
      'slots': 2, 'revision': 1, 'childLimit': 3, 'autoReview': true,
      'usage': {
        'total': 123, 'autoReview': 4, 'memory': 1,
        'tokens': {'memory': {'input': 58, 'output': 14, 'cached': 21, 'reported': 1}},
        'compaction': {'transcript': 8000, 'summary': 620},
      },
    };
    client.handler = (action, body) async {
      if (action != 'spaces') return {};
      if (body?['op'] == 'settings') s.addAll(body!);
      return {...s, '__handled__': true};
    };
    await t.pumpWidget(bunnyApp(BunnyExecutionPage(call: client.call)));
    await t.pumpAndSettle();
    for (final name in ['risk', 'autoReview']) {
      final control = key('bunny.execution.$name');
      await t.scrollUntilVisible(control, 200, scrollable: find.byType(Scrollable).first);
      await t.pumpAndSettle();
      await t.tap(control);
      await t.pumpAndSettle();
    }
    expect(s['autoReview'], isFalse);
    await t.pumpAndSettle();
    expect(s['riskOnly'], isTrue);
    expect(key('bunny.execution.wakeLimit'), findsNothing);
    await t.scrollUntilVisible(find.textContaining('123'), 120, scrollable: find.byType(Scrollable).first);
    expect(find.textContaining('123'), findsOneWidget);
    await t.scrollUntilVisible(find.text('8000 → 620'), 100, scrollable: find.byType(Scrollable).first);
    expect(find.text('58 / 14 / 21 · 1'), findsOneWidget);
  });

  testWidgets('execution settings save limits and validate model context', (t) async {
    final client = FakeBunnyClient();
    final s = <String, dynamic>{'slots': 2, 'revision': 1, 'childLimit': 3, 'autoReview': false};
    client.handler = (action, body) async {
      if (action != 'spaces') return {};
      if (body?['op'] == 'settings') s.addAll(body!);
      return {...s, '__handled__': true};
    };
    await t.pumpWidget(bunnyApp(BunnyExecutionPage(call: client.call)));
    await t.pumpAndSettle();
    for (final id in ['bunny.slots.0', 'bunny.limit.7', 'bunny.execution.wake', 'bunny.execution.subagent']) {
      await t.scrollUntilVisible(key(id), id == 'bunny.execution.subagent' ? -150 : 150, scrollable: find.byType(Scrollable).first);
      await t.pumpAndSettle();
      await t.tap(key(id));
      await t.pumpAndSettle();
    }
    expect(s['slots'], 0);
    expect(s['autoWake'], isTrue);
    expect(s['childLimit'], 7);
    final field = key('bunny.model.window');
    await t.ensureVisible(field);
    await t.enterText(field, '512001');
    await t.pumpAndSettle();
    final confirm = key('bunny.model.confirm');
    expect(t.widget<FilledButton>(confirm).onPressed, isNull);
    await t.enterText(field, '64000');
    await t.pumpAndSettle();
    await t.tap(confirm);
    await t.pumpAndSettle();
    final payload = client.calls.firstWhere((e) => e.$1 == 'model').$2!;
    expect(payload['role'], 'subagent');
    expect(payload['contextWindow'], 64000);
  });
}
