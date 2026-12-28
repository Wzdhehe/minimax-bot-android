// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_permission_panel.dart';
import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';
import 'bunny_tasks_test.dart' show taskDetail, detailResponse;

import 'package:dsh_app/bunny/bunny_task_detail.dart';

Map<String, dynamic> row(String id) {
  final now = DateTime.now().millisecondsSinceEpoch;
  return {
    'id': id,
    'role': 'assistant',
    'text': '',
    'ask': {
      'createdAt': now,
      'expiresAt': now + 60000,
      'status': 'pending',
      'steps': [
        {
          'question': '更改项目 ' + ('说明很长' * 500),
          'options': [
            {'label': 'allow'},
            {'label': 'deny'},
          ],
        },
      ],
      'permission': {
        'schemaVersion': 1,
        'requestId': 'perm_abcdefgh$id',
        'risk': 'high',
        'action': 'bunny_task_space_create',
        'params': {'name': '公考上岸'},
        'digest': 'a' * 64,
        'targetVersion': null,
        'expiresAt': now + 60000,
      },
    },
  };
}

void main() {
  testWidgets('main hung submit then offline lookup, minimize, restore and reconcile once', (tester) async {
    final client = FakeBunnyClient();
    final ack = Completer<ApprovalMap>();
    client.state['messages'] = [row('timeout')];
    var reads = 0;
    client.handler = (action, body) async {
      if (action == 'send') return ack.future;
      if (action == 'permission') {
        if (++reads == 1) throw StateError('offline');
        return {'__handled__': true, 'requestId': 'perm_abcdefghtimeout',
          'accepted': true, 'decision': 'allow', 'outcome': 'executed'};
      }
      return {};
    };
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    final allow = find.byKey(const Key('bunny.approval.allow.timeout'));
    await tester.tap(allow);
    await tester.pump();
    await tester.pump(const Duration(seconds: 11));
    await tester.pump();
    final receipt = find.byKey(const Key('bunny.approvals.receipt'));
    expect(receipt, findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.approvals.minimize')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.approvals.restore')));
    await tester.pump();
    await tester.tap(receipt);
    await tester.pump();
    ack.complete({'__handled__': true, 'requestId': 'perm_abcdefghtimeout', 'accepted': true});
    await tester.pump();
    expect(allow, findsNothing);
    expect(reads, 2);
    expect(client.calls.where((c) => c.$1 == 'send'), hasLength(1));
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 2));
  });

  for (final main in [true, false]) {
    testWidgets('${main ? "main" : "task"} hard deadline, late ack and read-only retry', (tester) async {
      final ledger = ApprovalLedger();
      final action = main ? 'send' : 'task/permission';
      final owner = {'requestId': 'hung', if (main) 'askId': 'a' else 'sessionId': 's'};
      final ack = Completer<ApprovalMap>();
      final calls = <String>[];
      Future<ApprovalMap> call(String op, ApprovalMap body) async {
        calls.add(op);
        if (op == action) return ack.future;
        expectSync(body, {'op': 'receipt', ...owner});
        if (calls.length == 2) return Completer<ApprovalMap>().future;
        return {'requestId': 'hung', 'accepted': true, 'outcome': 'queue_cancelled'};
      }
      final result = expectLater(ledger.decide(call, action, {'decision': 'allow'}, owner),
          throwsA(isA<TimeoutException>()));
      await tester.pump(const Duration(seconds: 10));
      expect(ledger.busy('hung'), isTrue);
      await expectLater(ledger.decide(call, action, {'decision': 'deny'}, owner), throwsStateError);
      await tester.pump(const Duration(seconds: 5));
      await result;
      expect(ledger.busy('hung'), isFalse);
      expect(ledger.uncertain('hung'), isTrue);
      ack.complete({'requestId': 'hung', 'accepted': true, 'status': 'answered', 'decision': 'allow'});
      await tester.pump();
      expect(ledger.uncertain('hung'), isTrue);
      await ledger.refresh(call, 'hung');
      expect(ledger.closed('hung'), isTrue);
      expect(calls, [action, 'permission', 'permission']);
      ledger.dispose();
    });
  }

  test('synthetic permission turn cannot appear as a retryable user message', () {
    final rows = bunnyBuildTaskTimeline([
      {
        'seq': 1,
        'type': 'message.user',
        'payload': {'kind': 'permission', 'text': '允许该操作，请继续。'},
      },
      {
        'seq': 2,
        'type': 'message.user',
        'payload': {'kind': 'append', 'text': '允许'},
      },
    ]);
    expect(rows.single.text, '允许');
  });
  testWidgets('queued approval history distinguishes expiry and cancellation', (tester) async {
    for (final outcome in ['queue_expired', 'queue_cancelled']) {
      await tester.pumpWidget(bunnyApp(Scaffold(body: ApprovalHistory({
        'permission': {'outcome': outcome},
      }))));
      expect(find.textContaining(outcome == 'queue_expired' ? '排队超时未执行' : '排队已取消，未执行'), findsOneWidget);
    }
  });

  testWidgets('main approval remains actionable while generating and advances on host acknowledgement', (tester) async {
    final client = FakeBunnyClient();
    final ack = Completer<Map<String, dynamic>>();
    client.state['messages'] = [row('a'), row('b')];
    client.state['active'] = {'id': 'old', 'read': true};
    client.handler = (action, body) async {
      if (action == 'send') return ack.future;
      return {};
    };
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    final minimize = find.byKey(const Key('bunny.approvals.minimize'));
    expect(minimize, findsOneWidget);
    await tester.tap(minimize);
    await tester.pump();
    await tester.tap(find.byKey(const Key('bunny.approvals.restore')));
    await tester.pump();
    tester.view.viewInsets = const FakeViewPadding(bottom: 240);
    addTearDown(tester.view.resetViewInsets);
    await tester.pump();
    final allow = find.byKey(const Key('bunny.approval.allow.a'));
    await tester.tap(allow);
    await tester.tap(allow);
    await tester.pump();
    expect(client.calls.where((c) => c.$1 == 'send'), hasLength(1));
    expect(find.byKey(const Key('bunny.approval.submitting')), findsOneWidget);
    ack.complete({
      '__handled__': true,
      'accepted': true,
      'requestId': 'perm_abcdefgha',
      'decision': 'allow',
      'id': 'new',
    });
    await tester.pump();
    await tester.pump();
    expect(allow, findsNothing);
    expect(find.byKey(const Key('bunny.approval.deny.b')), findsOneWidget);
    expect(find.text('允许'), findsNothing);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 2));
  });
  test('structured preview strips identifiers, credential fields and escapes', () {
    final result = approvalPreview(r'更新 · {"name":"公考上岸","summary":"一\n二","token":"secret","id":"abc"}');
    expect(result, '更新 · 名称 · 公考上岸\n摘要 · 一\n二\n•••');
    expect(approvalPreview('mvs_7bf1180bf6444069801245a1ac994114'), '…');
  });

  test('task detail and inbox race shares one versioned decision', () async {
    final ack = Completer<ApprovalMap>();
    final calls = <ApprovalMap>[];
    final request = BunnyTaskRequest.fromMap({
      'version': 7,
      'requestId': 'race',
      'kind': 'permission',
    }, sessionId: 'owner');
    Future<ApprovalMap> call(String action, ApprovalMap body) {
      calls.add(body);
      return ack.future;
    }

    final first = decideTaskPermission(call, request, 'deny');
    await expectLater(decideTaskPermission(call, request, 'allow'), throwsStateError);
    ack.complete({'requestId': 'race', 'status': 'answered', 'decision': 'deny'});
    await first;
    await expectLater(decideTaskPermission(call, request, 'allow'), throwsStateError);
    expect(calls, [
      {'sessionId': 'owner', 'requestId': 'race', 'version': 7, 'decision': 'deny'},
    ]);
  });

  testWidgets('lost response leaves only read-only reconciliation after switching routes', (tester) async {
    final ledger = ApprovalLedger.shared;
    final calls = <String>[];
    Future<ApprovalMap> call(String action, ApprovalMap body) async {
      calls.add(action);
      if (calls.length < 3) throw StateError('offline');
      expect(body, {'op': 'receipt', 'askId': 'm', 'requestId': 'lost'});
      return {'requestId': 'lost', 'accepted': true, 'decision': 'allow', 'outcome': 'executed'};
    }

    await expectLater(
      ledger.decide(
        call,
        'send',
        {
          'permission': {'decision': 'allow'},
        },
        {'askId': 'm', 'requestId': 'lost'},
      ),
      throwsStateError,
    );
    final end = DateTime.now().millisecondsSinceEpoch + 60000;
    Widget page(String key) => Scaffold(
      key: ValueKey(key),
      body: BunnyApprovalQueue(
        [(id: 'lost', expires: end, child: const Text('danger'))],
        call: call,
        composer: const Text('composer'),
      ),
    );
    await tester.pumpWidget(bunnyApp(page('home')));
    final nav = Navigator.of(tester.element(find.text('待审批 · 1')));
    unawaited(nav.push<void>(MaterialPageRoute(builder: (_) => page('detail'))));
    await tester.pumpAndSettle();
    expect(find.text('danger'), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.approvals.receipt')));
    await tester.pumpAndSettle();
    nav.pop();
    await tester.pumpAndSettle();
    expect(find.text('composer'), findsOneWidget);
    expect(calls, ['send', 'permission', 'permission']);
  });
  testWidgets('expired entries never mount and duplicate IDs count once', (tester) async {
    final now = DateTime.now().millisecondsSinceEpoch;
    final live = (id: 'unique', expires: now + 60000, child: const Text('live'));
    await tester.pumpWidget(
      bunnyApp(
        Scaffold(
          body: BunnyApprovalQueue(
            [(id: 'expired', expires: now - 1, child: const Text('expired')), live, live],
            call: (_, __) async => {},
            composer: const SizedBox(),
          ),
        ),
      ),
    );
    expect(find.text('expired'), findsNothing);
    expect(find.text('待审批 · 1'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
  for (final mode in ['default', 'auto', 'bypassPermissions']) {
    testWidgets('public browser while generating in ' + mode, (tester) async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final client = FakeBunnyClient();
      final item = row(mode);
      item['ask']['steps'][0]['question'] = 'Browser · https://example.com\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。';
      item['ask']['permission']['action'] = 'browser';
      client.state['messages'] = [item];
      client.state['active'] = {'id': 'old', 'read': true};
      client.state['permission'] = mode;
      final calls = <String>[];
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
        calls.add(call.method);
        if (call.method == 'browserSettings') return {'enabled': true, 'publicAuto': false};
        return true;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));
      client.handler = (action, body) async {
        if (action == 'send') {
          calls.add('send');
          expect(body!['acknowledge'], isTrue);
          return {
            '__handled__': true,
            'accepted': true,
            'requestId': 'perm_abcdefgh' + mode,
            'decision': 'allow',
            'id': 'new',
          };
        }
        return {};
      };
      await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
      for (var i = 0; i < 6; i++) await tester.pump(const Duration(milliseconds: 100));
      expect(
        calls.where((v) => ['browserSettings', 'browserApprove', 'send'].contains(v)),
        mode == 'default' ? ['browserSettings'] : ['browserApprove', 'send'],
      );
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 2));
    });
  }

  testWidgets('full access browser dispatch passes an older manual approval', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final client = FakeBunnyClient();
    const mode = 'bypassPermissions';
    const id = 'queuedWeb';
    final item = row(id);
    item['ask']['steps'][0]['question'] = 'Browser · https://example.com\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。';
    item['ask']['permission']['action'] = 'browser';
    client.state['messages'] = [row('manualFirst'), item];
    client.state['active'] = {'id': 'old', 'read': true};
    client.state['permission'] = mode;
    final calls = <String>[];
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      calls.add(call.method);
      if (call.method == 'browserSettings') return {'enabled': true, 'publicAuto': false};
      return true;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));
    client.handler = (action, body) async {
      if (action == 'send') {
        calls.add('send');
        expect(body!['acknowledge'], isTrue);
        return {
          '__handled__': true,
          'accepted': true,
          'requestId': 'perm_abcdefgh' + id,
          'decision': 'allow',
          'id': 'new',
        };
      }
      return {};
    };
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    for (var i = 0; i < 6; i++) await tester.pump(const Duration(milliseconds: 100));
    expect(
      calls.where((v) => ['browserSettings', 'browserApprove', 'send'].contains(v)),
      ['browserApprove', 'send'],
    );
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('a newly eligible browser card restores a minimized queue once', (tester) async {
    final deadline = DateTime.now().millisecondsSinceEpoch + 60000;
    Widget app(bool web) => bunnyApp(Scaffold(body: BunnyApprovalQueue([
      (id: 'manual', expires: deadline, child: const Text('manual card')),
      if (web) (id: 'web', expires: deadline, child: const Text('web card')),
    ], publicBrowserIds: web ? {'web'} : const <String>{},
      composer: const SizedBox(), call: (_, _) async => {})));
    await tester.pumpWidget(app(false));
    await tester.tap(find.byKey(const Key('bunny.approvals.minimize')));
    await tester.pump();
    expect(find.text('manual card'), findsNothing);
    await tester.pumpWidget(app(true));
    expect(find.text('web card'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.approvals.minimize')));
    await tester.pumpWidget(app(true));
    expect(find.text('web card'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('versioned task acknowledges while its subsequent reload remains blocked', (tester) async {
    final task = taskDetail(id: 'worker', title: '公开搜索', state: 'waiting_approval', latestSeq: 0);
    task['pendingRequest'] = {
      'requestId': 'searchId',
      'kind': 'permission',
      'version': 5,
      'status': 'pending',
      'steps': [
        {'question': '搜索公开信息'},
      ],
      'permission': {
        'requestId': 'searchId',
        'action': 'web_search',
        'risk': 'high',
        'expiresAt': DateTime.now().millisecondsSinceEpoch + 60000,
      },
    };
    final reload = Completer<ApprovalMap>();
    var count = 0;
    await tester.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'worker',
          settings: await memorySettings(),
          call: (action, [body]) async {
            if (action == 'task') return count == 0 ? detailResponse(task, []) : await reload.future;
            if (action == 'task/permission') {
              count++;
              expect(body, {'requestId': 'searchId', 'sessionId': 'worker', 'version': 5, 'decision': 'allow'});
              return {'requestId': 'searchId', 'status': 'answered', 'decision': 'allow'};
            }
            return {};
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    final allow = find.byKey(const Key('bunny.task.request.allow.searchId'));
    await tester.tap(allow);
    await tester.pump();
    await tester.pump();
    expect(count, 1);
    expect(allow, findsNothing);
    await tester.pump(const Duration(seconds: 13));
    expect(allow, findsNothing);
    expect(count, 1);
    await tester.pumpWidget(const SizedBox());
    reload.complete(detailResponse(task, []));
    await tester.pump(const Duration(seconds: 2));
  });
}
