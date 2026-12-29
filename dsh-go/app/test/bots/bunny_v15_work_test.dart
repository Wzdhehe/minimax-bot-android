// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';
import 'bunny_tasks_test.dart' show taskSummary, taskInboxPayload;

void main() {
  testWidgets('busy main guidance uses its own receipt and permits withdrawal without stopping', (tester) async {
    final c = FakeBunnyClient();
    c.state['active'] = {'id': 'running', 'sessionId': 'main', 'canSteer': true, 'read': true};
    final row = <String, dynamic>{'id': 'u', 'role': 'user', 'text': 'original'};
    c.state['messages'] = [row];
    final sent = <Map>[];
    c.handler = (action, body) async {
      if (action != 'send') return {};
      final args = body!['steer'] as Map;
      sent.add(args);
      final withdraw = args['withdraw'] == true;
      row['steering'] = withdraw
          ? []
          : [
              {...args, 'text': body['text'], 'status': 'queued'},
            ];
      return {'__handled__': true, 'accepted': true, ...args, 'status': withdraw ? 'withdrawn' : 'queued'};
    };
    await tester.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await tester.pump();
    await tester.pump();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '补充条件');
    await tester.pump();
    expect(find.byKey(const Key('bunny.stop')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.steer')));
    await tester.pump();
    await tester.pump();
    expect(sent.single['id'], 'running');
    final id = sent.single['requestId'];
    await tester.tap(find.byKey(Key('bunny.withdraw.$id')));
    await tester.pump();
    await tester.pump();
    expect(sent.last['withdraw'], true);
    expect(sent.last['requestId'], id);
    expect(find.byKey(Key('bunny.withdraw.$id')), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('unconfirmed guidance preserves draft and retries the same request', (tester) async {
    final c = FakeBunnyClient();
    c.state['active'] = {'id': 'running', 'sessionId': 'main', 'canSteer': true, 'read': true};
    final requests = <String>[];
    c.handler = (action, body) async {
      if (action != 'send') return {};
      final args = body!['steer'] as Map;
      requests.add(args['requestId'] as String);
      return {
        '__handled__': true,
        ...args,
        'accepted': true,
        'status': 'queued',
        if (requests.length == 1) 'sessionId': 'wrong',
      };
    };
    await tester.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await tester.pump();
    await tester.pump();
    await tester.enterText(find.byKey(const Key('bunny.draft')), '继续查');
    await tester.pump();
    for (var i = 0; i < 2; i++) {
      await tester.tap(find.byKey(const Key('bunny.steer')));
      await tester.pump();
      await tester.pump();
    }
    expect(requests, hasLength(2));
    expect(requests.first, requests.last);
    expect(find.byKey(const Key('bunny.steer')), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('browser keeps another task question collapsed until user chooses it', (tester) async {
    final c = FakeBunnyClient();
    BunnyBrowser.state.value = {
      'task': BunnyBrowser.mainOwner,
      'host': 'example.org',
      'phase': 'ready',
      'canCollapse': true,
    };
    addTearDown(() => BunnyBrowser.state.value = null);
    c.state['inbox'] = taskInboxPayload([
      {
        'task': taskSummary(id: 't', title: '后台任务', state: 'waiting_answer', latestSeq: 1, updatedAtMs: 1000),
        'request': {
          'requestId': 'q',
          'kind': 'ask',
          'status': 'pending',
          'question': '选哪个？',
          'steps': [
            {
              'question': '选哪个？',
              'options': [
                {'label': '方案 A'},
              ],
            },
          ],
          'createdAtMs': 1000,
        },
      },
    ]);
    await tester.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await tester.pump();
    await tester.pump();
    expect(find.byType(BunnyBrowserCard), findsOneWidget);
    expect(find.text('方案 A'), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.approvals.restore')));
    await tester.pump();
    await tester.pump();
    expect(find.text('方案 A'), findsOneWidget);
    expect(find.byKey(const Key('bunny.task.inbox.bubble.q')), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });
}
