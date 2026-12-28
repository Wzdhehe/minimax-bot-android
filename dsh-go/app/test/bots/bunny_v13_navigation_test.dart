// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_chat_interactions.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_chat_interactions_test.dart' show message, mount, resume;
import 'bunny_tasks_test.dart' show detailResponse, taskDetail, taskEvent;
import 'bunny_test_support.dart';

void main() {
  testWidgets('empty pages stop a changing cursor, late results cannot hijack resume', (t) async {
    final client = FakeBunnyClient();
    client.state['messages'] = List.generate(50, message);
    client.state['nextCursor'] = 'start';
    var calls = 0;
    final gate = Completer<BunnyData>();
    var latePage = false;
    client.handler = (action, body) async {
      if (action != 'history') return {};
      if (latePage) return gate.future;
      return {'__handled__': true, 'messages': [], 'nextCursor': ++calls < 8 ? 'cursor$calls' : null};
    };
    final home = await mount(t, client);
    home.locateMessage('gone');
    await t.pumpAndSettle();
    expect(calls, 1);
    latePage = true;
    home.locateMessage('m-1');
    await t.pump();
    await resume(t);
    gate.complete({
      '__handled__': true,
      'messages': [message(-1)],
    });
    await t.pumpAndSettle();
    expect(home.messages.any((m) => m['id'] == 'm-1'), isFalse);
    expect(find.byKey(const Key('bunny.highlight.m-1')), findsNothing);
  });

  testWidgets('same title archived task opens by session and locates only its own source', (t) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      ...List.generate(100, message),
      message(100)..['text'] = '[同名](#bunny/task/a) 和 [同名](#bunny/task/b)',
    ];
    client.handler = (action, body) async {
      if (action != 'task') return {};
      final id = body!['sessionId'] as String;
      return {
        '__handled__': true,
        ...detailResponse({
          ...taskDetail(id: id, title: '同名', state: id == 'b' ? 'archived' : 'completed'),
          'originMessageId': id == 'b' ? 'm4' : 'm8',
        }, []),
      };
    };
    await mount(t, client);
    for (final action in ['引用任务', '在主聊中定位']) {
      final id = action == '引用任务' ? 'a' : 'b';
      await t.tap(find.byKey(Key('bunny.task.link.$id')));
      await t.pumpAndSettle();
      expect(t.widget<BunnyTaskDetailPage>(find.byType(BunnyTaskDetailPage)).sessionId, id);
      await t.tap(find.byKey(const Key('bunny.task.header')));
      await t.pumpAndSettle();
      if (id == 'b') expect(find.text('引用任务'), findsNothing);
      await t.tap(find.text(action));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('bunny.ref.a')), findsOneWidget);
    }
    expect(find.byKey(const Key('bunny.highlight.m4')), findsOneWidget);
  });

  testWidgets('task reply pages by messageId even when a different event has that ID', (t) async {
    final calls = <int>[];
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          settings: await memorySettings(),
          call: (action, [body]) async {
            if (action != 'task') return {};
            final after = body?['afterSeq'] as int? ?? 0;
            calls.add(after);
            return detailResponse(taskDetail(latestSeq: 200), [
              for (int i = after + 1; i <= after + 50; i++)
                taskEvent(
                  seq: i,
                  type: 'message.user',
                  payload: {
                    'text': 'line $i',
                    'messageId': i == 7 ? 'task-1:199' : 'm$i',
                    if (i == 200) 'quote': {'role': 'user', 'text': 'line 7', 'messageId': 'task-1:199'},
                  },
                ),
            ], hasMore: after < 150);
          },
        ),
      ),
    );
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.quote.task-1:200')));
    await t.pumpAndSettle();
    expect(calls, [0, 150, 100, 50, 0]);
    expect(find.byKey(const Key('bunny.task.highlight.task-1:7')), findsOneWidget);
    expect(find.text('line 7'), findsOneWidget);
    await t.tap(find.byKey(const Key('bunny.task.bottom')));
    await t.pumpAndSettle();
    expect(find.text('line 200'), findsOneWidget);
  });

  testWidgets('reader 30px from tail keeps position, refresh counts only new replies', (t) async {
    var n = 150;
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          settings: await memorySettings(),
          call: (action, [body]) async => action != 'task'
              ? {}
              : detailResponse(taskDetail(latestSeq: n), [
                  for (int i = 1; i <= n; i++)
                    taskEvent(
                      seq: i,
                      type: i == 152 ? 'message.assistant' : 'message.user',
                      payload: {'text': 'line $i', 'messageId': 'm$i'},
                    ),
                ]),
        ),
      ),
    );
    await t.pumpAndSettle();
    final scroll = t.widget<BunnyChatList>(find.byType(BunnyChatList)).controller;
    scroll.jumpTo(scroll.position.maxScrollExtent - 30);
    await t.pumpAndSettle();
    final offset = scroll.offset;
    n = 152;
    await t.tap(find.byKey(const Key('bunny.task.refresh')));
    await t.pumpAndSettle();
    expect(scroll.offset, closeTo(offset, 1));
    expect(find.text('↓ 1条新消息'), findsOneWidget);
    await t.tap(find.byKey(const Key('bunny.unread')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('bunny.task.highlight.task-1:152')), findsOneWidget);
  });

  testWidgets('deleted task drops cached summary, title actions and poll', (t) async {
    var calls = 0;
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          settings: await memorySettings(),
          initialSummary: BunnyTaskModel.fromMap(taskDetail(state: 'running', title: '失效缓存')),
          call: (action, [body]) async {
            if (action != 'task') return {};
            calls++;
            throw const BunnyTaskException('bunny_task_not_found');
          },
        ),
      ),
    );
    await t.pumpAndSettle();
    await t.pump(const Duration(seconds: 5));
    expect(calls, 1);
    expect(find.text('任务不存在或已被移除'), findsOneWidget);
    expect(find.text('失效缓存'), findsNothing);
    expect(find.byKey(const Key('bunny.task.append.field')), findsNothing);
  });

  testWidgets('expanded todos leave timeline and composer usable above keyboard', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(360, 700);
    addTearDown(t.view.reset);
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'task-1',
          settings: await memorySettings(),
          call: (action, [body]) async => action != 'task'
              ? {}
              : detailResponse(
                  {
                    ...taskDetail(latestSeq: 1, state: 'stopped'),
                    'todos': [
                      for (int i = 0; i < 40; i++)
                        {'content': '工作 $i', 'status': i == 1 ? 'in_progress' : 'pending', 'priority': 'high'},
                    ],
                  },
                  [
                    taskEvent(seq: 1, type: 'message.user', payload: {'text': '正文'}),
                  ],
                ),
        ),
      ),
    );
    await t.pumpAndSettle();
    final bar = find.byKey(const Key('bunny.todo'));
    expect(find.textContaining('工作 1'), findsOneWidget);
    await t.tap(bar);
    t.view.viewInsets = const FakeViewPadding(bottom: 300);
    await t.pumpAndSettle();
    final chat = t.getRect(find.byType(BunnyChatList));
    final input = t.getRect(find.byKey(const Key('bunny.task.append.field')));
    expect(t.getBottomLeft(bar).dy, lessThanOrEqualTo(chat.top));
    expect(chat.height, greaterThan(60));
    expect(chat.bottom, lessThanOrEqualTo(input.top));
    expect(input.bottom, lessThanOrEqualTo(400));
    expect(find.byKey(const Key('bunny.todo.items')), findsOneWidget);
  });

  testWidgets('own quoted message retains its ID across reload with identical user text', (t) async {
    final client = FakeBunnyClient();
    client.state['messages'] = [
      for (final id in ['first', 'second']) {'role': 'user', 'id': id, 'text': '重复'},
    ];
    await mount(t, client);
    await t.tap(find.byKey(const Key('bunny.bubble.first')));
    await t.pump();
    await t.tap(find.byKey(const Key('bunny.reply.first')));
    await t.pump();
    await t.enterText(find.byKey(const Key('bunny.draft')), '回复');
    await t.pump();
    await t.tap(find.byKey(const Key('bunny.send')));
    await t.pump();
    final quote = client.sentBodies.single['quote'];
    expect(quote['messageId'], 'first');
    await t.pumpWidget(const SizedBox());
    client.state['messages'] = [
      ...client.state['messages'],
      {'role': 'user', 'id': 'later', 'text': '回复', 'quote': quote},
    ];
    await mount(t, client);
    await t.tap(find.byKey(const Key('bunny.quote.later')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('bunny.highlight.first')), findsOneWidget);
  });
}
