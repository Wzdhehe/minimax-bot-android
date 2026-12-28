// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_files.dart';
import 'package:gpt_markdown/gpt_markdown.dart';
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:dsh_app/bunny/bunny_chat_interactions.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

BunnyData message(int i) => {'id': 'm$i', 'role': 'assistant', 'text': 'row $i'};

Future<BunnyHomeState> mount(WidgetTester t, FakeBunnyClient c) async {
  await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
  await t.pumpAndSettle();
  return t.state<BunnyHomeState>(find.byType(BunnyHome));
}

Future<void> resume(WidgetTester t) async {
  for (final state in const [
    AppLifecycleState.inactive,
    AppLifecycleState.hidden,
    AppLifecycleState.paused,
    AppLifecycleState.hidden,
    AppLifecycleState.inactive,
    AppLifecycleState.resumed,
  ]) {
    t.binding.handleAppLifecycleStateChanged(state);
  }
  await t.pumpAndSettle();
}

void main() {
  testWidgets('locate in 10000 variable rows without building the gap', (t) async {
    final c = FakeBunnyClient();
    c.state['messages'] = List.generate(10000, (i) => message(i)..['text'] = 'part $i\n' * (1 + i % 6));
    final state = await mount(t, c);
    state.locateMessage('m422');
    await t.pumpAndSettle();
    expect(find.byKey(const Key('bunny.highlight.m422')), findsOneWidget);
    expect(find.byType(BunnyMarkdown).evaluate().length, lessThan(40));
    await t.pump(const Duration(seconds: 2));
    expect(find.byKey(const Key('bunny.highlight.m422')), findsNothing);
    await t.tap(find.byKey(const Key('bunny.jumpBottom')));
    await t.pumpAndSettle();
    expect(state.scroll.offset, 0);
    expect(find.byKey(const Key('bunny.bubble.m9999')), findsOneWidget);
  });

  testWidgets('exact quote ID pages past duplicate text, legacy quote stays inert', (t) async {
    final c = FakeBunnyClient();
    c.state['messages'] = [
      ...List.generate(30, message),
      for (final id in ['old', 'new'])
        {
          'id': id,
          'role': 'user',
          'text': 'question',
          'quote': {'role': 'assistant', 'text': 'row 1', if (id == 'new') 'messageId': 'm-3'},
        },
    ];
    c.state['nextCursor'] = 'A';
    c.handler = (action, body) async => action == 'history'
        ? {
            '__handled__': true,
            'messages': body!['before'] == 'A' ? [message(-1)] : [message(-3)..['text'] = 'row 1', message(-1)],
            'nextCursor': body['before'] == 'A' ? 'B' : null,
          }
        : {};
    final state = await mount(t, c);
    expect(t.widget<GestureDetector>(find.byKey(const Key('bunny.quote.old'))).onTap, isNull);
    await t.tap(find.byKey(const Key('bunny.quote.new')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('bunny.highlight.m-3')), findsOneWidget);
    expect(state.messages.where((m) => m['id'] == 'm-1'), hasLength(1));
    state.locateMessage('gone');
    await t.pumpAndSettle();
    expect(find.text('原消息不可用或已删除'), findsOneWidget);
  });

  testWidgets('resume with progress, duplicate IDs and user rows counts committed replies once', (t) async {
    final c = FakeBunnyClient();
    final rows = List.generate(55, message);
    c.state['messages'] = rows;
    final state = await mount(t, c);
    state.scroll.jumpTo(1300);
    await t.pumpAndSettle();
    rows.addAll([message(55)..['role'] = 'user', message(56), message(56), message(57)]);
    await resume(t);
    expect(state.scroll.offset, greaterThan(1000));
    expect(find.text('↓ 2条新消息'), findsOneWidget);
    rows.last['text'] = 'updated';
    await resume(t);
    expect(find.text('↓ 2条新消息'), findsOneWidget);
    expect(find.byKey(const Key('bunny.jumpBottom')), findsOneWidget);
    await t.tap(find.byKey(const Key('bunny.unread')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('bunny.highlight.m56')), findsOneWidget);
    expect(find.byType(BunnyUnreadLine), findsOneWidget);
    expect(find.byKey(const Key('bunny.unread')), findsNothing);
  });

  testWidgets('inline tasks use fresh metadata, deduplicate and remove, send IDs only', (t) async {
    final c = FakeBunnyClient();
    c.state['messages'] = [message(1)..['text'] = '[旧名称](#bunny/task/a) 和 [任务二](#bunny/task/b)'];
    c.handler = (action, body) async => action == 'task'
        ? {
            '__handled__': true,
            'task': {
              'sessionId': 'a',
              'title': '新名称',
              'state': 'running',
              'space': {'name': '项目一'},
            },
          }
        : {};
    final state = await mount(t, c);
    expect(find.text('💬 任务二'), findsOneWidget);
    await t.longPress(find.text('💬 旧名称'));
    await t.pumpAndSettle();
    expect(find.textContaining('项目一'), findsOneWidget);
    await t.tap(find.text('引用任务'));
    await t.pumpAndSettle();
    expect(find.text('💬 新名称'), findsOneWidget);
    state.quoteTask('a', '新名称');
    state.quoteTask('b', '任务二');
    state.quoteTask('c', '移除');
    await t.pumpAndSettle();
    t.widget<InputChip>(find.byKey(const Key('bunny.ref.c'))).onDeleted!();
    await t.enterText(find.byKey(const Key('bunny.draft')), '比较');
    await t.pump();
    await t.tap(find.byKey(const Key('bunny.send')));
    await t.pump();
    expect(c.sentBodies.single, {
      'text': '比较',
      'taskRefs': [
        {'sessionId': 'a'},
        {'sessionId': 'b'},
      ],
    });
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('fold preserves full Markdown and delivery card starts at three files', (t) async {
    final c = FakeBunnyClient();
    c.state['messages'] = [
      message(1)
        ..['text'] = '**text** ' * 200
        ..['files'] = [for (int i = 0; i < 5; i++) fileRow('f$i', name: 'test$i.txt')],
    ];
    final state = await mount(t, c);
    expect(find.byKey(const Key('bunny.filecard.f3')), findsNothing);
    await t.tap(find.byKey(const Key('bunny.files.more.m1')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('bunny.filecard.f4')), findsOneWidget);
    final toggle = find.byKey(const Key('bunny.fold.m1'));
    for (final open in [true, false]) {
      await Scrollable.ensureVisible(t.element(toggle), alignment: .5);
      await t.pumpAndSettle();
      await t.tap(toggle);
      await t.pumpAndSettle();
      expect(t.widget<BunnyMarkdown>(find.byType(BunnyMarkdown)).text == state.messages.single['text'], open);
    }
  });
  testWidgets('unavailable refs keep draft and removable tags without automatic resend', (t) async {
    final c = FakeBunnyClient();
    c.handler = (action, body) async {
      if (action == 'send') throw const BunnyAttachmentException('task_ref_unavailable');
      return {};
    };
    final state = await mount(t, c);
    state.quoteTask('gone', '已移走');
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('bunny.draft')), '继续');
    await t.pump();
    await t.tap(find.byKey(const Key('bunny.send')));
    await t.pumpAndSettle();
    expect(find.textContaining('引用任务不可用'), findsOneWidget);
    expect(state.draft.text, '继续');
    expect(find.byKey(const Key('bunny.ref.gone')), findsOneWidget);
    expect(c.calls.where((e) => e.$1 == 'send'), hasLength(1));
  });

  testWidgets('V11 strips ID, acknowledged reply retains original after reopening', (t) async {
    final settings = await memorySettings();
    final c = FakeBunnyClient();
    c.state['messages'] = [message(1), message(2)..['text'] = 'row 1'];
    Future<void> showChat() async {
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: settings)));
      await t.pumpAndSettle();
    }

    await showChat();
    await t.tap(find.byKey(const Key('bunny.bubble.m1')));
    await t.pump();
    await t.tap(find.byKey(const Key('bunny.reply.m1')));
    await t.pump();
    await t.enterText(find.byKey(const Key('bunny.draft')), 'OK');
    await t.pump();
    await t.tap(find.byKey(const Key('bunny.send')));
    await t.pump();
    expect(c.sentBodies.single['quote']['messageId'], 'm1');
    (c.state['messages'] as List).add(<String, dynamic>{
      'id': 'reply',
      'role': 'user',
      'text': 'OK',
      'quote': {'role': 'assistant', 'text': 'row 1'},
    });
    await t.pump(const Duration(seconds: 1));
    await t.pumpAndSettle();
    await t.pumpWidget(const SizedBox());
    await showChat();
    await t.tap(find.byKey(const Key('bunny.quote.reply')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('bunny.highlight.m1')), findsOneWidget);
  });

  testWidgets('explicit file link only opens a single attachment ID from this row', (t) async {
    final opened = <String>[];
    await t.pumpWidget(
      bunnyApp(
        Scaffold(
          body: BunnyMarkdown(
            text: '[result.txt](bunny-file:///f1) and `result.txt`',
            files: [BunnyFileEntry.fromMap(fileRow('f1', name: 'result.txt'))],
            onOpenFile: (f) => opened.add(f.id),
          ),
        ),
      ),
    );
    final md = t.widget<GptMarkdown>(find.byType(GptMarkdown));
    expect(md.data, '[result.txt](bunny-file:///f1) and `result.txt`');
    for (final url in ['bunny-file:///f2', 'bunny-file:///f1/other', 'bunny-file:///f1?path=x', 'bunny-file:///f1']) {
      md.onLinkTap!(url, '');
    }
    expect(opened, ['f1']);
    md.onLinkTap!('#bunny/file/f1', '');
    md.onLinkTap!('bunny-file:///a/../f1', '');
    expect(opened, ['f1', 'f1']);
  });

  test('dismissal survives draft chunks, status updates and duplicate delivery', () {
    final unread = BunnyUnread();
    addTearDown(unread.dispose);
    const present = {'m2', 'm3', 'm4', 'm5'};
    unread.reconcile([message(2)..['progress'] = true, message(2)], {}, reading: true, present: present);
    expect(unread.count.value, 1);
    unread.count.value = 0;
    unread.reconcile(
      [
        message(2),
        message(3)..['_stream'] = true,
        message(4)..['ask'] = {'status': 'answered'},
      ],
      {'m2'},
      reading: true,
      present: present,
    );
    expect(unread.count.value, 0);
    expect(unread.boundary.value, 'm2');
    unread.reconcile([message(5)], {'m2'}, reading: true, present: present);
    expect(unread.count.value, 2);
    unread.clear();
    expect(unread.boundary.value, isNull);
  });

  test('task event cursor excludes old rows, drafts, user events and repeats', () {
    final unread = BunnyUnread();
    addTearDown(unread.dispose);
    final events = [
      for (final (i, type) in ['message.assistant', 'thinking.summary', 'message.user', 'message.assistant'].indexed)
        <String, dynamic>{
          'type': type,
          'seq': i + 1,
          'eventId': 'e$i',
          'payload': {'text': 'part'},
        },
    ];
    unread.appendTaskEvents(events, afterSeq: 1, reading: true);
    unread.appendTaskEvents(events, afterSeq: 1, reading: true);
    expect(unread.count.value, 1);
    expect(unread.boundary.value, 'e3');
    unread.appendTaskEvents(events, afterSeq: 4, reading: false);
    expect(unread.count.value, 0);
  });

  testWidgets('closing prompt leaves boundary and separate bottom control', (t) async {
    final c = FakeBunnyClient();
    final rows = List.generate(35, message);
    c.state['messages'] = rows;
    final state = await mount(t, c);
    state.scroll.jumpTo(500);
    await t.pumpAndSettle();
    rows.add(message(35)..['progress'] = true);
    await resume(t);
    await t.tap(find.byKey(const Key('bunny.unread.close')));
    await t.pumpAndSettle();
    await resume(t);
    expect(find.byKey(const Key('bunny.unread')), findsNothing);
    expect(state.messages.where((m) => m['progress'] == true), hasLength(1));
    await t.tap(find.byKey(const Key('bunny.jumpBottom')));
    await t.pumpAndSettle();
    expect(state.scroll.offset, 0);
    expect(find.byType(BunnyUnreadLine), findsNothing);
  });

  testWidgets('tap dispatches only the selected inline task', (t) async {
    final opened = <String>[];
    await t.pumpWidget(
      bunnyApp(
        Scaffold(
          body: BunnyMarkdown(
            text: '[one](#bunny/task/a) [two](#bunny/task/b) [bad](#bunny/task/../invalid)',
            onOpenTask: opened.add,
          ),
        ),
      ),
    );
    await t.tap(find.text('💬 two'));
    expect(opened, ['b']);
    expect(find.text('💬 bad'), findsNothing);
  });
}
